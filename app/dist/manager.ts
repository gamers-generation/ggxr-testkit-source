// SPDX-License-Identifier: GPL-3.0-only
// Pack manager: the state behind the pack manager screen. No electron import; the main process injects everything.
// Nothing here touches the network unless `enabled()` is true at the moment of the call.
import fs from 'node:fs';
import path from 'node:path';
import type { Flavor, PackStatus } from '../../core/types';
import type { PackSource } from '../media-pack';
import type { ResolvedDist } from './config';
import { DistError, isAbort, type HttpClient } from './http';
import { copyPackFromFolder } from './folder-source';
import { readPackList, readPackMeta } from './finalize';
import { installPack } from './installer';
import { findPackRelease } from './releases';
import { verifyPack, type VerifyResult } from './verify';
import { freeBytesOf } from './location';
import { packTargetDir, type Progress } from './util';

export interface ActivePack { dir: string; source: PackSource; bytes: number }

export interface PackManagerDeps {
  flavor: Flavor;
  cfg: ResolvedDist;
  http: HttpClient;
  /** Downloads switch from the settings. */
  enabled: () => boolean;
  /** `<...>/media/packs` where installs go. */
  installRoot: () => string;
  /** The pack media discovery currently uses (null when none). */
  active: (pack: Flavor) => ActivePack | null;
  /** Re-run media discovery. */
  reload: () => void;
  emit: (s: PackStatus) => void;
  delay?: (ms: number) => Promise<void>;
  freeBytes?: (dir: string) => number | null;
}

export interface PackOpResult { ok: boolean; cancelled?: boolean; error?: string; pack?: Flavor }

interface Slot {
  busy: 'download' | 'verify' | 'copy' | null;
  progress?: Progress;
  error?: string;
  available: PackStatus['available'];
  abort?: AbortController;
}

const newer = (a: string, b: string): boolean => a.localeCompare(b, undefined, { numeric: true }) > 0;

export class PackManager {
  private slots = new Map<Flavor, Slot>();
  constructor(private d: PackManagerDeps) {
    for (const p of this.packs()) this.slots.set(p, { busy: null, available: null });
  }

  /** The packs this build can use: a public build only ever knows the public pack. */
  packs(): Flavor[] { return this.d.flavor === 'public' ? ['public'] : ['local', 'public']; }

  private slot(pack: Flavor): Slot {
    const s = this.slots.get(pack);
    if (!s) throw new DistError(`The ${pack} pack is not available in this build`, 'blocked');
    return s;
  }
  private target(pack: Flavor): string { return packTargetDir(this.d.installRoot(), pack); }
  private anyBusy(): boolean { return [...this.slots.values()].some((s) => s.busy !== null); }

  status(pack: Flavor): PackStatus {
    const s = this.slot(pack);
    const act = this.d.active(pack);
    let installed: PackStatus['installed'] = null;
    let managed = false;
    if (act) {
      const meta = readPackMeta(act.dir);
      managed = !!meta && path.resolve(act.dir).toLowerCase() === path.resolve(this.target(pack)).toLowerCase();
      installed = {
        version: (managed ? meta?.version : undefined) ?? readPackList(act.dir)?.version ?? 'unknown',
        dir: act.dir,
        source: managed && meta ? meta.source : 'bundled',
        bytes: act.bytes,
      };
    }
    let state: PackStatus['state'] = 'none';
    if (s.busy === 'verify') state = 'verifying';
    else if (s.busy) state = 'downloading';
    else if (s.error) state = 'error';
    else if (installed) state = managed && s.available && newer(s.available.version, installed.version) ? 'update' : 'installed';
    return {
      pack, installed, available: s.available, state,
      ...(s.busy && s.progress ? { progress: s.progress } : {}),
      ...(s.error ? { error: s.error } : {}),
    };
  }

  all(): PackStatus[] { return this.packs().map((p) => this.status(p)); }

  private push(pack: Flavor): void { this.d.emit(this.status(pack)); }

  private guardNetwork(): string | null {
    if (!this.d.enabled()) return 'Downloads are off. Turn them on first';
    if (!this.d.cfg.configured) return 'This build has no download source set';
    return null;
  }

  /** List the newest releases. The only call that talks to the network apart from install. */
  async check(): Promise<PackStatus[]> {
    if (this.guardNetwork() !== null) return this.all();
    for (const pack of this.packs()) {
      const s = this.slot(pack);
      if (s.busy) continue;
      try {
        const rel = await findPackRelease(this.d.http, this.d.cfg, pack, this.d.flavor);
        s.available = rel ? { version: rel.version, totalBytes: rel.totalBytes, tag: rel.tag } : null;
        delete s.error;
      } catch (e) {
        s.available = null;
        if (pack === 'local' && !(e instanceof DistError && e.kind === 'network')) { delete s.error; continue; }
        s.error = e instanceof DistError ? e.message : `Could not check for packs: ${(e as Error).message}`;
      }
    }
    return this.all();
  }

  private begin(pack: Flavor, kind: 'download' | 'verify' | 'copy'): AbortController {
    const s = this.slot(pack);
    const ac = new AbortController();
    s.busy = kind;
    s.abort = ac;
    delete s.error;
    delete s.progress;
    this.push(pack);
    return ac;
  }
  private end(pack: Flavor, error?: string): void {
    const s = this.slot(pack);
    s.busy = null;
    delete s.abort;
    delete s.progress;
    if (error) s.error = error; else delete s.error;
    this.push(pack);
  }
  private onProgress(pack: Flavor): (p: Progress) => void {
    return (p) => { this.slot(pack).progress = p; this.push(pack); };
  }

  async install(pack: Flavor): Promise<PackOpResult> {
    if (this.d.flavor === 'public' && pack !== 'public') return { ok: false, error: 'A public build only uses the public pack', pack };
    const g = this.guardNetwork();
    if (g) return { ok: false, error: g, pack };
    if (this.anyBusy()) return { ok: false, error: 'Wait for the other pack to finish', pack };
    const ac = this.begin(pack, 'download');
    try {
      const rel = await findPackRelease(this.d.http, this.d.cfg, pack, this.d.flavor, ac.signal);
      if (!rel) throw new DistError(pack === 'public' ? 'No public pack has been published yet' : 'No local-media pack is published online. Use Copy from folder', 'invalid');
      this.slot(pack).available = { version: rel.version, totalBytes: rel.totalBytes, tag: rel.tag };
      await installPack({
        http: this.d.http, release: rel, buildFlavor: this.d.flavor, targetDir: this.target(pack), signal: ac.signal,
        onProgress: this.onProgress(pack),
        freeBytes: this.d.freeBytes ?? freeBytesOf,
        ...(this.d.delay ? { delay: this.d.delay } : {}),
      });
      this.d.reload();
      this.end(pack);
      return { ok: true, pack };
    } catch (e) {
      if (isAbort(e) || ac.signal.aborted) { this.end(pack); return { ok: false, cancelled: true, pack }; }
      const msg = e instanceof Error ? e.message : String(e);
      this.end(pack, msg);
      return { ok: false, error: msg, pack };
    }
  }

  cancel(pack: Flavor): void {
    const s = this.slots.get(pack);
    s?.abort?.abort();
  }

  /** Remove a pack the app installed (download or folder copy). Never a bundled pack and never the user's own folder. */
  remove(pack: Flavor): PackOpResult {
    const s = this.slot(pack);
    if (s.busy) return { ok: false, error: 'Wait for this pack to finish', pack };
    const dir = this.target(pack);
    const meta = readPackMeta(dir);
    if (!meta || meta.pack !== pack || path.basename(dir).toLowerCase() !== pack) {
      return { ok: false, error: 'Only packs this app downloaded or copied can be removed here', pack };
    }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {
      return { ok: false, error: `Could not remove the pack (${(e as NodeJS.ErrnoException).code ?? 'error'}). Close the test window and try again`, pack };
    }
    delete s.error;
    this.d.reload();
    this.push(pack);
    return { ok: true, pack };
  }

  async verify(pack: Flavor): Promise<PackOpResult & { result?: VerifyResult }> {
    const s = this.slot(pack);
    if (s.busy) return { ok: false, error: 'Wait for the other pack to finish', pack };
    const act = this.d.active(pack);
    if (!act) return { ok: false, error: 'There is no pack to verify', pack };
    const ac = this.begin(pack, 'verify');
    try {
      const result = await verifyPack(act.dir, { signal: ac.signal, onProgress: this.onProgress(pack) });
      this.end(pack);
      if (result.error) return { ok: false, error: result.error, pack, result };
      return { ok: result.ok, pack, result };
    } catch (e) {
      if (isAbort(e) || ac.signal.aborted) { this.end(pack); return { ok: false, cancelled: true, pack }; }
      const msg = e instanceof Error ? e.message : String(e);
      this.end(pack, msg);
      return { ok: false, error: msg, pack };
    }
  }

  /** Local-media source: copy a pack from a local or network folder. Allowed with downloads off (no network involved). */
  async copyFromFolder(dir: string): Promise<PackOpResult> {
    if (this.anyBusy()) return { ok: false, error: 'Wait for the other pack to finish' };
    const ac = new AbortController();
    let which: Flavor | null = null;
    try {
      const r = await copyPackFromFolder({
        srcDir: dir, installRoot: this.d.installRoot(), buildFlavor: this.d.flavor, signal: ac.signal,
        onPack: (pack) => {
          which = pack;
          const s = this.slots.get(pack);
          if (!s) throw new DistError(`The ${pack} pack is not available in this build`, 'blocked');
          s.busy = 'copy'; s.abort = ac; delete s.error; delete s.progress;
          this.push(pack);
        },
        onProgress: (p) => { if (which) this.onProgress(which)(p); },
      });
      this.d.reload();
      this.end(r.pack);
      return { ok: true, pack: r.pack };
    } catch (e) {
      const cancelled = isAbort(e) || ac.signal.aborted;
      if (which) this.end(which, cancelled ? undefined : e instanceof Error ? e.message : String(e));
      if (cancelled) return { ok: false, cancelled: true, ...(which ? { pack: which } : {}) };
      return { ok: false, error: e instanceof Error ? e.message : String(e), ...(which ? { pack: which } : {}) };
    }
  }
}
