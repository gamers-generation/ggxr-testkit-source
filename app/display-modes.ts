// SPDX-License-Identifier: GPL-3.0-only
// Windows display modes through PowerShell + Add-Type P/Invoke (no native npm module): list, current, apply, revert.
// Main process only. Nothing here writes the registry: apply uses ChangeDisplaySettingsEx flags 0 (dynamic), so a restart
// always brings the old mode back. No network.
import { runPowerShell, lastJsonLine } from './powershell';
import { describeChangeCode, isGdiName, type GdiDevice, type RawMode } from './display-modes-logic';
import type { DisplayMode } from './shared';

const CSHARP = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class GgxrMode {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public ushort dmSpecVersion; public ushort dmDriverVersion; public ushort dmSize; public ushort dmDriverExtra;
    public uint dmFields;
    public int dmPositionX; public int dmPositionY;
    public uint dmDisplayOrientation; public uint dmDisplayFixedOutput;
    public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public ushort dmLogPixels;
    public uint dmBitsPerPel; public uint dmPelsWidth; public uint dmPelsHeight; public uint dmDisplayFlags; public uint dmDisplayFrequency;
    public uint dmICMMethod; public uint dmICMIntent; public uint dmMediaType; public uint dmDitherType;
    public uint dmReserved1; public uint dmReserved2; public uint dmPanningWidth; public uint dmPanningHeight;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DISPLAY_DEVICE {
    public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
    public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevices(string dev, uint i, ref DISPLAY_DEVICE dd, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsEx(string dev, int mode, ref DEVMODE dm, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsExW")] static extern int ChangeEx(string dev, ref DEVMODE dm, IntPtr hwnd, uint flags, IntPtr lp);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsExW")] static extern int ChangeExNull(string dev, IntPtr dm, IntPtr hwnd, uint flags, IntPtr lp);

  const int ENUM_CURRENT_SETTINGS = -1;
  const uint DM_POSITION = 0x20, DM_DISPLAYORIENTATION = 0x80, DM_BITSPERPEL = 0x40000, DM_PELSWIDTH = 0x80000, DM_PELSHEIGHT = 0x100000, DM_DISPLAYFREQUENCY = 0x400000;
  const uint CDS_TEST = 0x2;
  const uint DM_INTERLACED = 2;

  static DEVMODE Blank() { DEVMODE dm = new DEVMODE(); dm.dmSize = (ushort)Marshal.SizeOf(typeof(DEVMODE)); return dm; }
  static string Esc(string s) {
    StringBuilder sb = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '\\' || c == '"') sb.Append('\\').Append(c);
      else if (c < 32 || c > 126) sb.Append("\\u").Append(((int)c).ToString("x4"));
      else sb.Append(c);
    }
    return sb.Append('"').ToString();
  }
  static string Cur(string dev) {
    DEVMODE dm = Blank();
    if (!EnumDisplaySettingsEx(dev, ENUM_CURRENT_SETTINGS, ref dm, 0)) return "null";
    return "{\"w\":" + dm.dmPelsWidth + ",\"h\":" + dm.dmPelsHeight + ",\"hz\":" + dm.dmDisplayFrequency + ",\"bpp\":" + dm.dmBitsPerPel + "}";
  }

  public static string List() {
    StringBuilder sb = new StringBuilder("{\"devices\":[");
    bool firstDev = true;
    for (uint i = 0; ; i++) {
      DISPLAY_DEVICE dd = new DISPLAY_DEVICE(); dd.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
      if (!EnumDisplayDevices(null, i, ref dd, 0)) break;
      if ((dd.StateFlags & 1) == 0 || (dd.StateFlags & 8) != 0) continue; // attached to desktop, not a mirroring driver
      DEVMODE cur = Blank();
      if (!EnumDisplaySettingsEx(dd.DeviceName, ENUM_CURRENT_SETTINGS, ref cur, 0)) continue;
      if (!firstDev) sb.Append(','); firstDev = false;
      sb.Append("{\"name\":").Append(Esc(dd.DeviceName)).Append(",\"primary\":").Append((dd.StateFlags & 4) != 0 ? "true" : "false");
      sb.Append(",\"x\":").Append(cur.dmPositionX).Append(",\"y\":").Append(cur.dmPositionY);
      sb.Append(",\"w\":").Append(cur.dmPelsWidth).Append(",\"h\":").Append(cur.dmPelsHeight).Append(",\"hz\":").Append(cur.dmDisplayFrequency).Append(",\"bpp\":").Append(cur.dmBitsPerPel);
      sb.Append(",\"orient\":").Append(cur.dmDisplayOrientation).Append(",\"modes\":[");
      bool first = true;
      for (int m = 0; ; m++) {
        DEVMODE dm = Blank();
        if (!EnumDisplaySettingsEx(dd.DeviceName, m, ref dm, 0)) break;
        if (!first) sb.Append(','); first = false;
        sb.Append('[').Append(dm.dmPelsWidth).Append(',').Append(dm.dmPelsHeight).Append(',').Append(dm.dmDisplayFrequency).Append(',').Append(dm.dmBitsPerPel).Append(',').Append(dm.dmDisplayFlags).Append(']');
      }
      sb.Append("]}");
    }
    return sb.Append("]}").ToString();
  }

  public static string Apply(string dev, uint w, uint h, uint hz, uint bpp) {
    DEVMODE cur = Blank();
    if (!EnumDisplaySettingsEx(dev, ENUM_CURRENT_SETTINGS, ref cur, 0)) return "{\"ok\":false,\"stage\":\"current\",\"code\":-100,\"now\":null}";
    DEVMODE want = Blank(); bool found = false;
    for (int m = 0; ; m++) {
      DEVMODE dm = Blank();
      if (!EnumDisplaySettingsEx(dev, m, ref dm, 0)) break;
      if (dm.dmPelsWidth == w && dm.dmPelsHeight == h && dm.dmDisplayFrequency == hz && dm.dmBitsPerPel == bpp && (dm.dmDisplayFlags & DM_INTERLACED) == 0) { want = dm; found = true; break; }
    }
    if (!found) return "{\"ok\":false,\"stage\":\"find\",\"code\":-2,\"now\":" + Cur(dev) + "}";
    want.dmPositionX = cur.dmPositionX; want.dmPositionY = cur.dmPositionY; want.dmDisplayOrientation = cur.dmDisplayOrientation;
    want.dmFields |= DM_POSITION | DM_DISPLAYORIENTATION | DM_PELSWIDTH | DM_PELSHEIGHT | DM_BITSPERPEL | DM_DISPLAYFREQUENCY;
    int rc = ChangeEx(dev, ref want, IntPtr.Zero, CDS_TEST, IntPtr.Zero);
    if (rc != 0) return "{\"ok\":false,\"stage\":\"test\",\"code\":" + rc + ",\"now\":" + Cur(dev) + "}";
    rc = ChangeEx(dev, ref want, IntPtr.Zero, 0, IntPtr.Zero); // dynamic: no CDS_UPDATEREGISTRY
    return "{\"ok\":" + (rc == 0 ? "true" : "false") + ",\"stage\":\"apply\",\"code\":" + rc + ",\"now\":" + Cur(dev) + "}";
  }

  public static string Revert(string dev) {
    int rc = ChangeExNull(dev, IntPtr.Zero, IntPtr.Zero, 0, IntPtr.Zero); // registry (saved) mode of this device
    return "{\"ok\":" + (rc == 0 ? "true" : "false") + ",\"stage\":\"revert\",\"code\":" + rc + ",\"now\":" + Cur(dev) + "}";
  }
}
`;

const wrap = (call: string): string => `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CSHARP}
'@
[Console]::Out.WriteLine(${call})
`;

export interface DriverResult { ok: boolean; stage: string; code: number; text: string; now: DisplayMode | null }

interface RawResult { ok: boolean; stage: string; code: number; now: { w: number; h: number; hz: number; bpp: number } | null }

function toResult(r: RawResult): DriverResult {
  const text = r.stage === 'find' ? 'That mode is not in the display\'s list.' : r.stage === 'current' ? 'Windows could not read the display\'s current mode.' : describeChangeCode(r.code);
  return { ok: r.ok, stage: r.stage, code: r.code, text, now: r.now };
}

/** Every attached display device with its current mode and its raw mode list. Throws on PowerShell failure. */
export async function readDevices(): Promise<GdiDevice[]> {
  const out = await runPowerShell(wrap('[GgxrMode]::List()'), 25000);
  const json = lastJsonLine(out) as { devices: { name: string; primary: boolean; x: number; y: number; w: number; h: number; hz: number; bpp: number; orient: number; modes: number[][] }[] };
  return json.devices.map((d) => ({
    name: d.name, primary: d.primary, x: d.x, y: d.y, w: d.w, h: d.h, hz: d.hz, bpp: d.bpp, orient: d.orient,
    modes: d.modes.map((m): RawMode => ({ w: m[0], h: m[1], hz: m[2], bpp: m[3], flags: m[4] })),
  }));
}

const posInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 100000;

/** Switch to a mode (CDS_TEST first, then dynamic). The caller has already checked the mode is in the display's list. */
export async function applyMode(device: string, mode: DisplayMode): Promise<DriverResult> {
  if (!isGdiName(device) || !posInt(mode.w) || !posInt(mode.h) || !posInt(mode.hz) || !posInt(mode.bpp)) throw new Error('bad mode request');
  const out = await runPowerShell(wrap(`[GgxrMode]::Apply('${device}', ${mode.w}, ${mode.h}, ${mode.hz}, ${mode.bpp})`), 25000);
  return toResult(lastJsonLine(out) as RawResult);
}

/** Restore the device's saved (registry) mode; the caller compares `now` with the mode it expects. */
export async function revertDevice(device: string): Promise<DriverResult> {
  if (!isGdiName(device)) throw new Error('bad device');
  const out = await runPowerShell(wrap(`[GgxrMode]::Revert('${device}')`), 25000);
  return toResult(lastJsonLine(out) as RawResult);
}
