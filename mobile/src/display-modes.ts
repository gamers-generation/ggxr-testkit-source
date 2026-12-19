// SPDX-License-Identifier: GPL-3.0-only
// JS side of the native DisplayModes plugin (android/app/src/main/java/com/gamersgeneration/ggxr/DisplayModesPlugin.kt).
// Outside the APK (vite preview in a desktop browser) a stub answers, so the launcher still renders.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface NativeMode {
  modeId: number;
  width: number;
  height: number;
  refreshRate: number;
  /** Android 12+: rates the panel can switch to without a full mode change (seamless). */
  alternativeRefreshRates?: number[];
  /** Android 14+: HDR types this mode supports. */
  hdrTypes?: string[];
}

/** EDID identity from Display.getDeviceProductInfo() (Android 12+). Absent for most built-in panels. */
export interface ProductInfo {
  name?: string;
  /** Three-letter PnP maker id from the EDID, e.g. "SAM". */
  manufacturerPnpId?: string;
  productId?: string;
  modelYear?: number;
  manufactureYear?: number;
  manufactureWeek?: number;
  connection: 'built-in' | 'direct' | 'through another device' | 'unknown';
}

/** HDR luminance the display reports, cd/m2 (any may be missing). */
export interface HdrLuminance { maxLuminance?: number; maxAverageLuminance?: number; minLuminance?: number }

export interface NativeDisplay {
  displayId: number;
  name: string;
  /** True for the display this activity is drawn on. */
  isActivityDisplay: boolean;
  isDefault: boolean;
  /** Listed by DisplayManager.DISPLAY_CATEGORY_PRESENTATION: a candidate for a Presentation (second-screen) window. */
  isPresentation: boolean;
  /** Raw Display.getFlags(): FLAG_PRESENTATION 8, FLAG_PRIVATE 4, FLAG_SECURE 2, FLAG_SUPPORTS_PROTECTED_BUFFERS 1. */
  flags: number;
  state: 'on' | 'off' | 'doze' | 'unknown';
  current: NativeMode;
  modes: NativeMode[];
  hdrTypes: string[];
  hdr?: HdrLuminance;
  wideColorGamut: boolean;
  densityDpi?: number;
  product?: ProductInfo;
}

export interface ModesInfo {
  /** The display the activity is on. */
  display: NativeDisplay;
  /** window.attributes.preferredDisplayModeId right now (0 = no preference, the system picks). */
  preferredModeId: number;
  /** The value it had when the app started, which revertMode() restores. */
  originalPreferredModeId: number;
  sdkInt: number;
}

export interface SetModeResult { requestedModeId: number; current: NativeMode; preferredModeId: number }

export interface DisplayModesPlugin {
  getModes(): Promise<ModesInfo>;
  /** Sets window.attributes.preferredDisplayModeId. Only affects this app's window, and only while it is in front. */
  setMode(o: { modeId: number }): Promise<SetModeResult>;
  /** Puts back the preferred mode the window had when the app started (normally 0 = no preference). */
  revertMode(): Promise<SetModeResult>;
  listDisplays(): Promise<{ displays: NativeDisplay[] }>;
  addListener(ev: 'displaysChanged', cb: (d: { displays: NativeDisplay[] }) => void): Promise<PluginListenerHandle>;
}

const web: DisplayModesPlugin = {
  async getModes() {
    const d = webDisplay();
    return { display: d, preferredModeId: 0, originalPreferredModeId: 0, sdkInt: 0 };
  },
  async setMode({ modeId }) { return { requestedModeId: modeId, current: webDisplay().current, preferredModeId: 0 }; },
  async revertMode() { return { requestedModeId: 0, current: webDisplay().current, preferredModeId: 0 }; },
  async listDisplays() { return { displays: [webDisplay()] }; },
  async addListener() { return { remove: async () => undefined }; },
};

function webDisplay(): NativeDisplay {
  const dpr = window.devicePixelRatio || 1;
  const mode: NativeMode = { modeId: 0, width: Math.round(screen.width * dpr), height: Math.round(screen.height * dpr), refreshRate: 0 };
  return { displayId: 0, name: 'Browser', isActivityDisplay: true, isDefault: true, isPresentation: false, flags: 0, state: 'unknown', current: mode, modes: [mode], hdrTypes: [], wideColorGamut: false };
}

export const isNative = (): boolean => Capacitor.isNativePlatform();
export const DisplayModes: DisplayModesPlugin = isNative() ? registerPlugin<DisplayModesPlugin>('DisplayModes') : web;

export const modeLabel = (m: NativeMode): string => `${m.width}×${m.height} @ ${m.refreshRate.toFixed(m.refreshRate % 1 ? 2 : 0)} Hz`;

/** Modes sorted for a picker: biggest resolution first, then highest refresh rate; duplicates (same size + rate) dropped. */
export function sortModes(modes: readonly NativeMode[]): NativeMode[] {
  const seen = new Set<string>();
  return [...modes]
    .sort((a, b) => b.width * b.height - a.width * a.height || b.refreshRate - a.refreshRate || a.modeId - b.modeId)
    .filter((m) => { const k = `${m.width}x${m.height}@${m.refreshRate.toFixed(2)}`; if (seen.has(k)) return false; seen.add(k); return true; });
}
