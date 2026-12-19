// SPDX-License-Identifier: GPL-3.0-only
// Helpers for the panel's saveImage IPC: PNG validation and a safe default file name. Pure (no electron).

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

/** Decode base64 (a data URL prefix is tolerated) and check it is PNG bytes: signature, then an IHDR chunk first, then IEND last. */
export function decodePng(b64: unknown): Buffer | null {
  if (typeof b64 !== 'string' || b64.length === 0 || b64.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 64) return null;
  const raw = b64.replace(/^data:image\/png;base64,/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return null;
  const buf = Buffer.from(raw, 'base64');
  if (buf.length < 8 + 25 + 12) return null;
  for (let i = 0; i < 8; i++) if (buf[i] !== PNG_SIG[i]) return null;
  if (buf.toString('latin1', 12, 16) !== 'IHDR' || buf.readUInt32BE(8) !== 13) return null;
  if (buf.toString('latin1', buf.length - 8, buf.length - 4) !== 'IEND') return null;
  return buf;
}

/** File name without folders or characters Windows rejects; no extension; never empty. */
export function safeImageName(name: unknown): string {
  const base = typeof name === 'string' ? name : '';
  const cleaned = base.replace(/\.png$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/g, '').trim().slice(0, 100);
  return cleaned || 'GGXR image';
}
