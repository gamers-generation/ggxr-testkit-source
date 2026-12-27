// SPDX-License-Identifier: GPL-3.0-only
// IPC for the "My media" section of the Media popover. Panel only; the renderer never names a path, only an item id.
import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { limitText, OWN_EXTENSIONS, WINDOWS_LIMITS, type AddResult, type MyMediaState } from '../core/media/mymedia';
import type { MediaState } from './media-state';
import { addToMyMedia, deleteFromMyMedia } from './my-media';
import { CH } from './shared';

export interface MyMediaIpcDeps {
  media: MediaState;
  panel(): BrowserWindow | null;
  fromPanel(e: IpcMainEvent | IpcMainInvokeEvent): boolean;
}

export function registerMyMediaIpc({ media, panel, fromPanel }: MyMediaIpcDeps): void {
  let copying: AbortController | null = null;

  const state = async (): Promise<MyMediaState> => {
    await media.ready();
    const m = media.myMedia();
    return {
      dir: m?.dir ?? null, usedBytes: m?.usedBytes ?? 0, limits: WINDOWS_LIMITS,
      entries: (m?.entries ?? []).map((e) => ({ id: e.item.id, title: e.item.title, kind: e.item.kind, bytes: e.bytes, probe: media.probeOf(e.path) })),
    };
  };
  const empty = (): AddResult => ({ added: [], errors: [], cancelled: true });

  ipcMain.handle(CH.myMediaState, (e) => (fromPanel(e) ? state() : null));
  ipcMain.handle(CH.myMediaRescan, (e) => {
    if (!fromPanel(e)) return null;
    media.rescanMyMedia();
    return state();
  });
  ipcMain.handle(CH.myMediaAdd, async (e): Promise<AddResult> => {
    const win = panel();
    const dir = media.myMedia()?.dir;
    if (!fromPanel(e) || !win || !dir || copying) return empty();
    const job = (copying = new AbortController());
    try {
      const r = await dialog.showOpenDialog(win, {
        title: `Add files to My media. ${limitText(WINDOWS_LIMITS)}`,
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Video and music', extensions: Object.keys(OWN_EXTENSIONS).map((x) => x.slice(1)) }],
      });
      if (r.canceled) return empty();
      const out = await addToMyMedia(dir, r.filePaths, {
        signal: job.signal,
        onProgress: (p) => { if (!win.isDestroyed()) win.webContents.send(CH.myMediaProgress, p); },
      });
      media.scanOwn();
      return out;
    } catch (err) {
      return { added: [], errors: [String((err as Error).message)], cancelled: false };
    } finally { copying = null; }
  });
  ipcMain.on(CH.myMediaCancel, (e) => { if (fromPanel(e)) copying?.abort(); });
  ipcMain.on(CH.myMediaOpenFolder, (e) => {
    const dir = media.myMedia()?.dir;
    if (fromPanel(e) && dir) void shell.openPath(dir);
  });
  ipcMain.handle(CH.myMediaRemove, async (e, id: unknown): Promise<boolean> => {
    const win = panel();
    const m = media.myMedia();
    if (!fromPanel(e) || !win || !m || typeof id !== 'string') return false;
    const hit = m.entries.find((x) => x.item.id === id);
    if (!hit) return false;
    const r = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Delete "${hit.item.title}" from My media?`,
      detail: `The file is deleted from the disk:\n${hit.path}`,
    });
    if (r.response !== 0) return false;
    const ok = deleteFromMyMedia(m.dir, hit.path);
    media.scanOwn();
    return ok;
  });
}
