// SPDX-License-Identifier: GPL-3.0-only
// App update check (P4.5 T3). Pure logic plus a controller; the main process injects the http client, settings and electron bits.
// Nothing here makes a request unless the setting is on at that moment.
import type { Flavor } from '../../core/types';
import type { UpdateState } from '../shared';
import type { ResolvedDist } from './config';
import { DistError, type JsonClient } from './errors';

export type UpdateMode = 'disabled' | 'zip' | 'nsis';

/**
 * disabled: the local-media build never checks (it is not on GitHub).
 * nsis: the installed Windows build (electron-updater). zip: everything else (portable exe, zip, win-unpacked, Linux, dev): notify only.
 */
export function pickUpdateMode(o: { flavor: Flavor; platform: string; packaged: boolean; portableFlag: boolean; portableExe: boolean }): UpdateMode {
  if (o.flavor === 'local') return 'disabled';
  if (!o.packaged || o.portableFlag || o.portableExe) return 'zip';
  return o.platform === 'win32' ? 'nsis' : 'zip';
}

// ---- semver ----
export interface Semver { major: number; minor: number; patch: number; pre: string | null }
export function parseSemver(v: string): Semver | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ?? null } : null;
}
/** True when `latest` is a stable release newer than `current`. Prereleases are never offered. */
export function isNewerRelease(latest: string, current: string): boolean {
  const l = parseSemver(latest);
  const c = parseSemver(current);
  if (!l || !c || l.pre !== null) return false;
  for (const k of ['major', 'minor', 'patch'] as const) if (l[k] !== c[k]) return l[k] > c[k];
  return c.pre !== null; // same numbers: the stable release is newer than a prerelease of it
}

// ---- notes: plain text only ----
/** GitHub release notes are Markdown: drop the common markup so the panel shows readable text. Tags stay literal. */
export function stripMarkdown(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}\s+/, '')                       // headings
    .replace(/^(\s*)[*+]\s+/, '$1- ')                       // bullets -> "- "
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')               // links and images -> their text
    .replace(/(\*\*|__)(.+?)\1/g, '$2')                      // bold
    .replace(/(^|[\s(])([*_])(\S(?:.*?\S)?)\2(?=[\s).,:;!?]|$)/g, '$1$3') // italics
    .replace(/`([^`]*)`/g, '$1');                            // inline code
}

/** First lines of release notes as plain text. Tags stay literal; the panel shows this with textContent. */
export function plainNotes(body: unknown, maxLines = 8): string[] {
  if (typeof body !== 'string') return [];
  const lines = body.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').split('\n').map((l) => stripMarkdown(l.trimEnd()));
  while (lines.length && lines[0].trim() === '') lines.shift();
  const out = lines.slice(0, maxLines).map((l) => (l.length > 240 ? `${l.slice(0, 237)}...` : l));
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return out;
}

/** electron-updater hands over HTML release notes: reduce them to text (no markup is ever rendered). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\s*(br|\/p|\/li|\/h[1-6]|\/div)\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n');
}

// ---- release page link ----
/** Only an https://github.com/<owner>/<appRepo>/releases... page, or (QA) the exact loopback dist-base origin. */
export function isSafeReleaseUrl(url: string, cfg: Pick<ResolvedDist, 'base' | 'owner' | 'appRepo'>): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password) return false;
  if (cfg.base) return u.origin === cfg.base;
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'github.com' || u.port !== '' || !cfg.owner) return false;
  const prefix = `/${cfg.owner}/${cfg.appRepo}/releases`.toLowerCase();
  const p = u.pathname.toLowerCase();
  return p === prefix || p.startsWith(`${prefix}/`);
}

// ---- 24 h throttle ----
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export function dueForAutoCheck(last: number | undefined, now: number): boolean {
  return last === undefined || !Number.isFinite(last) || now - last >= CHECK_INTERVAL_MS || last > now;
}

// ---- GitHub "latest release" ----
export interface LatestRelease { version: string; name: string; notes: string[]; url?: string }
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Returns the release when it is a newer stable one, 'current' when it is not, throws DistError on a bad reply. */
export async function fetchLatest(http: JsonClient, cfg: ResolvedDist, current: string): Promise<LatestRelease | 'current'> {
  const raw = await http.getJson(`${cfg.apiBase}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.appRepo)}/releases/latest`);
  if (!isRec(raw) || typeof raw.tag_name !== 'string') throw new DistError("GitHub's release reply is not valid", 'invalid');
  if (raw.draft === true || raw.prerelease === true) return 'current';
  const version = raw.tag_name.replace(/^v/i, '');
  if (!isNewerRelease(version, current)) return 'current';
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : `Version ${version}`;
  // The reply's own page link is used only when it passes the check; otherwise the page is built from the config.
  const built = `${cfg.base ?? 'https://github.com'}/${cfg.owner}/${cfg.appRepo}/releases/tag/${encodeURIComponent(raw.tag_name)}`;
  const url = [typeof raw.html_url === 'string' ? raw.html_url : '', built].find((u) => u !== '' && isSafeReleaseUrl(u, cfg));
  return { version, name, notes: plainNotes(raw.body), ...(url ? { url } : {}) };
}

// ---- controller ----
export interface NsisDriver {
  check(): Promise<{ version: string; name: string; notes: string } | null>;
  download(onProgress: (p: { percent: number; bytesPerSec: number }) => void): Promise<void>;
  quitAndInstall(): void;
}

export interface UpdateDeps {
  flavor: Flavor;
  mode: UpdateMode;
  version: string;
  cfg: ResolvedDist;
  http: JsonClient;
  settings: { enabled(): boolean; noticeSeen(): boolean; setEnabled(on: boolean): void; last(): number | undefined; markChecked(ts: number): void };
  now?: () => number;
  openExternal(url: string): void;
  /** Installed Windows build only. Created lazily so other builds never load electron-updater. */
  nsis?: () => Promise<NsisDriver>;
  emit(s: UpdateState): void;
}

export class UpdateController {
  private status: UpdateState['status'] = 'idle';
  private info: UpdateState['info'];
  private pageUrl: string | undefined;
  private progress: UpdateState['progress'];
  private error: string | undefined;
  private lastChecked: number | undefined;
  private driver: NsisDriver | null = null;
  constructor(private d: UpdateDeps) {}

  private now(): number { return (this.d.now ?? Date.now)(); }

  state(): UpdateState {
    return {
      mode: this.d.mode, flavor: this.d.flavor, version: this.d.version,
      enabled: this.d.mode !== 'disabled' && this.d.settings.enabled(),
      noticeSeen: this.d.settings.noticeSeen(),
      configured: this.d.cfg.configured,
      status: this.status,
      ...(this.info ? { info: this.info } : {}),
      ...(this.progress ? { progress: this.progress } : {}),
      ...(this.error ? { error: this.error } : {}),
      ...(this.lastChecked !== undefined ? { lastChecked: this.lastChecked } : {}),
    };
  }
  private push(): UpdateState { const s = this.state(); this.d.emit(s); return s; }

  setEnabled(on: boolean): UpdateState {
    if (this.d.mode === 'disabled') return this.state();
    this.d.settings.setEnabled(on);
    if (!on) { this.status = 'idle'; this.info = undefined; this.progress = undefined; this.error = undefined; this.pageUrl = undefined; }
    return this.push();
  }

  /** The 24 h start-up check. */
  async autoCheck(): Promise<UpdateState> {
    if (!this.canAsk() || !dueForAutoCheck(this.d.settings.last(), this.now())) return this.state();
    return this.check();
  }

  private canAsk(): boolean { return this.d.mode !== 'disabled' && this.d.settings.enabled() && this.d.cfg.configured; }

  async check(): Promise<UpdateState> {
    if (!this.canAsk()) return this.state();
    if (this.status === 'checking' || this.status === 'downloading') return this.state();
    this.status = 'checking'; this.error = undefined;
    this.push();
    const t = this.now();
    const before = this.d.settings.last();
    this.d.settings.markChecked(t);
    this.lastChecked = t;
    try {
      if (this.d.mode === 'nsis' && this.d.nsis) {
        this.driver ??= await this.d.nsis();
        const r = await this.driver.check();
        if (r) {
          this.info = { version: r.version, name: r.name, notes: plainNotes(htmlToText(r.notes)), canOpenPage: false };
          this.pageUrl = undefined;
          this.status = 'available';
        } else { this.info = undefined; this.status = 'current'; }
      } else {
        const r = await fetchLatest(this.d.http, this.d.cfg, this.d.version);
        if (r === 'current') { this.info = undefined; this.status = 'current'; this.pageUrl = undefined; }
        else {
          this.info = { version: r.version, name: r.name, notes: r.notes, canOpenPage: !!r.url };
          this.pageUrl = r.url;
          this.status = 'available';
        }
      }
    } catch (e) {
      this.status = 'error';
      this.error = e instanceof DistError && e.status === 404 ? 'No release has been published yet' : e instanceof Error ? e.message : String(e);
    }
    // Only "up to date" uses up the day: a found version or a failed check (offline) is looked at again at the next start.
    if (this.status !== 'current') this.d.settings.markChecked(before !== undefined && dueForAutoCheck(before, t) ? before : 0);
    return this.push();
  }

  async download(): Promise<UpdateState> {
    if (this.d.mode !== 'nsis' || !this.driver || this.status !== 'available' || !this.d.settings.enabled()) return this.state();
    this.status = 'downloading'; this.progress = { percent: 0, bytesPerSec: 0 }; this.error = undefined;
    this.push();
    try {
      await this.driver.download((p) => { this.progress = p; this.push(); });
      this.status = 'ready';
    } catch (e) {
      this.status = 'error';
      this.error = e instanceof Error ? e.message : String(e);
    }
    this.progress = undefined;
    return this.push();
  }

  install(): void {
    if (this.d.mode === 'nsis' && this.driver && this.status === 'ready') this.driver.quitAndInstall();
  }

  /** Opens the release page found by the last check. The address is checked again here; the renderer never supplies one. */
  openPage(): boolean {
    const u = this.pageUrl;
    if (!u || !isSafeReleaseUrl(u, this.d.cfg)) return false;
    this.d.openExternal(u);
    return true;
  }
}
