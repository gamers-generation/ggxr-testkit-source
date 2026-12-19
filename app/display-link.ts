// SPDX-License-Identifier: GPL-3.0-only
// What each display actually receives, from Windows QueryDisplayConfig + DisplayConfigGetDeviceInfo (PowerShell + Add-Type
// P/Invoke, no native npm module). Read only. Main process only. No network.
import { runPowerShell, lastJsonLine } from './powershell';
import { colourEncodingLabel, outputLabel, rationalHz, scanLineLabel, sdrWhiteNits } from './display-link-format';
import type { LinkReading } from './shared';

const CSHARP = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class GgxrLink {
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint flags, out uint np, out uint nm);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint flags, ref uint np, byte[] paths, ref uint nm, byte[] modes, IntPtr topo);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(byte[] pkt);
  const uint QDC_ONLY_ACTIVE_PATHS = 2;
  const int PATH = 72, MODE = 64;

  static string Esc(string s) {
    StringBuilder sb = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '\\' || c == '"') sb.Append('\\').Append(c);
      else if (c < 32 || c > 126) sb.Append("\\u").Append(((int)c).ToString("x4"));
      else sb.Append(c);
    }
    return sb.Append('"').ToString();
  }
  static uint U(byte[] b, int o) { return BitConverter.ToUInt32(b, o); }
  static string Wide(byte[] b, int o, int bytes) { string s = Encoding.Unicode.GetString(b, o, bytes); int z = s.IndexOf((char)0); return z >= 0 ? s.Substring(0, z) : s; }
  static byte[] Pkt(int type, int size, byte[] path, int adapterOff, int idOff) {
    byte[] b = new byte[size];
    BitConverter.GetBytes(type).CopyTo(b, 0); BitConverter.GetBytes(size).CopyTo(b, 4);
    Array.Copy(path, adapterOff, b, 8, 8); Array.Copy(path, idOff, b, 16, 4);
    return b;
  }

  public static string Read() {
    uint np = 0, nm = 0; byte[] paths = null, modes = null; int rc = 122;
    for (int tries = 0; tries < 4 && rc == 122; tries++) {
      rc = GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, out np, out nm);
      if (rc != 0) return "{\"error\":\"GetDisplayConfigBufferSizes " + rc + "\",\"paths\":[]}";
      paths = new byte[Math.Max(1, (int)np) * PATH]; modes = new byte[Math.Max(1, (int)nm) * MODE];
      rc = QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, ref np, paths, ref nm, modes, IntPtr.Zero);
    }
    if (rc != 0) return "{\"error\":\"QueryDisplayConfig " + rc + "\",\"paths\":[]}";
    StringBuilder sb = new StringBuilder("{\"paths\":[");
    for (int i = 0; i < np; i++) {
      byte[] p = new byte[PATH]; Array.Copy(paths, i * PATH, p, 0, PATH);
      byte[] src = Pkt(1, 84, p, 0, 8);
      string gdi = DisplayConfigGetDeviceInfo(src) == 0 ? Wide(src, 20, 64) : "";
      byte[] tgt = Pkt(2, 420, p, 20, 28);
      string name = DisplayConfigGetDeviceInfo(tgt) == 0 ? Wide(tgt, 36, 128) : "";
      int tech = BitConverter.ToInt32(p, 36);
      byte[] ac = Pkt(9, 32, p, 20, 28);
      bool acOk = DisplayConfigGetDeviceInfo(ac) == 0;
      byte[] sw = Pkt(11, 24, p, 20, 28);
      bool swOk = DisplayConfigGetDeviceInfo(sw) == 0;
      // target mode (video signal info): found by adapter + target id, not by index
      long pix = 0; uint hN = 0, hD = 0, vN = 0, vD = 0, aw = 0, ah = 0, tw = 0, th = 0, sl = 0; bool haveMode = false;
      for (int m = 0; m < nm; m++) {
        int o = m * MODE;
        if (U(modes, o) != 2 || U(modes, o + 4) != U(p, 28)) continue;
        bool same = true; for (int k = 0; k < 8; k++) if (modes[o + 8 + k] != p[20 + k]) same = false;
        if (!same) continue;
        pix = BitConverter.ToInt64(modes, o + 16); hN = U(modes, o + 24); hD = U(modes, o + 28); vN = U(modes, o + 32); vD = U(modes, o + 36);
        aw = U(modes, o + 40); ah = U(modes, o + 44); tw = U(modes, o + 48); th = U(modes, o + 52); sl = U(modes, o + 60); haveMode = true; break;
      }
      if (i > 0) sb.Append(',');
      sb.Append("{\"gdi\":").Append(Esc(gdi)).Append(",\"name\":").Append(Esc(name)).Append(",\"tech\":").Append(tech);
      sb.Append(",\"pathHzN\":").Append(U(p, 48)).Append(",\"pathHzD\":").Append(U(p, 52)).Append(",\"pathScan\":").Append(U(p, 56));
      sb.Append(",\"haveMode\":").Append(haveMode ? "true" : "false");
      sb.Append(",\"pixelRate\":").Append(pix).Append(",\"vN\":").Append(vN).Append(",\"vD\":").Append(vD).Append(",\"hN\":").Append(hN).Append(",\"hD\":").Append(hD);
      sb.Append(",\"aw\":").Append(aw).Append(",\"ah\":").Append(ah).Append(",\"tw\":").Append(tw).Append(",\"th\":").Append(th).Append(",\"scan\":").Append(sl);
      sb.Append(",\"acOk\":").Append(acOk ? "true" : "false");
      if (acOk) sb.Append(",\"acBits\":").Append(U(ac, 20)).Append(",\"acEnc\":").Append(U(ac, 24)).Append(",\"bpc\":").Append(U(ac, 28));
      sb.Append(",\"swOk\":").Append(swOk ? "true" : "false");
      if (swOk) sb.Append(",\"sdrRaw\":").Append(U(sw, 20));
      sb.Append('}');
    }
    return sb.Append("]}").ToString();
  }
}
`;

const SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CSHARP}
'@
[Console]::Out.WriteLine([GgxrLink]::Read())
`;

interface RawPath {
  gdi: string; name: string; tech: number;
  pathHzN: number; pathHzD: number; pathScan: number;
  haveMode: boolean; pixelRate: number; vN: number; vD: number; hN: number; hD: number;
  aw: number; ah: number; tw: number; th: number; scan: number;
  acOk: boolean; acBits?: number; acEnc?: number; bpc?: number;
  swOk: boolean; sdrRaw?: number;
}

/** Pure: one raw path -> reading (exported for tests). */
export function readingOf(r: RawPath): LinkReading | null {
  const hz = (r.haveMode ? rationalHz(r.vN, r.vD) : null) ?? rationalHz(r.pathHzN, r.pathHzD);
  if (hz === null || !(r.aw > 0) || !(r.ah > 0)) return null;
  const bits = r.acOk ? (r.acBits ?? 0) : 0;
  const nits = r.swOk ? sdrWhiteNits(r.sdrRaw ?? 0) : null;
  const total = r.haveMode && r.tw > 0 && r.th > 0;
  return {
    output: outputLabel(r.tech),
    targetName: r.name,
    width: r.aw, height: r.ah, hz,
    scanLine: scanLineLabel(r.haveMode ? r.scan : r.pathScan),
    bitsPerColor: r.acOk ? (r.bpc ?? 0) : 0,
    hdr: (bits & 2) !== 0,
    hdrSupported: (bits & 1) !== 0,
    ...(r.acOk ? { colorEncoding: colourEncodingLabel(r.acEnc ?? 0) } : {}),
    ...(nits !== null ? { sdrWhiteNits: nits } : {}),
    ...(total ? { totalWidth: r.tw, totalHeight: r.th } : {}),
    ...(r.haveMode && r.pixelRate > 0 ? { pixelClockMHz: Math.round(r.pixelRate / 1000) / 1000 } : {}),
  };
}

/** Every active path, keyed by its source GDI name (\\.\DISPLAYn). Throws on PowerShell failure. */
export async function readLinks(): Promise<Map<string, LinkReading>> {
  const out = await runPowerShell(SCRIPT, 25000);
  const json = lastJsonLine(out) as { error?: string; paths: RawPath[] };
  if (json.error) throw new Error(json.error);
  const map = new Map<string, LinkReading>();
  for (const p of json.paths) {
    const r = readingOf(p);
    if (r && p.gdi && !map.has(p.gdi.toUpperCase())) map.set(p.gdi.toUpperCase(), r);
  }
  return map;
}
