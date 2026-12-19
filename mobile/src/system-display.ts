// SPDX-License-Identifier: GPL-3.0-only
// JS side of the native SystemDisplay plugin (android/.../SystemDisplayPlugin.kt): pairing with this phone's own
// Wireless debugging, the shell-user display helper, and its allowlisted operations (helper/HelperOps.kt).
// Outside the APK a stub reports "not available", so the panel still renders in a desktop browser preview.
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isNative } from './display-modes';
import type { HelperReply } from './sysdisplay';

export interface SystemCaps {
  sdkInt: number;
  release: string;
  /** Android 11+ */
  wirelessDebuggingSupported: boolean;
  /** null = this Android version does not let apps read it */
  developerOptions: boolean | null;
  wirelessDebuggingOn: boolean | null;
  /** The app has an adb key (it paired at least once on this install). */
  hasKey: boolean;
  helperRunning: boolean;
  helper?: { uid: number; sdk: number; protocol: number };
  connectPort: number;
}

export interface HelperState { running: boolean; connectPort: number; helper?: { uid: number; sdk: number }; reason?: string }

export interface SystemDisplayPlugin {
  capabilities(): Promise<SystemCaps>;
  /** Port of this phone's own Wireless debugging service, found with mDNS (null when not found in time). */
  discover(o: { what: 'pairing' | 'connect'; timeoutMs?: number }): Promise<{ port: number | null }>;
  pair(o: { code: string; port?: number }): Promise<{ paired: boolean }>;
  start(o?: { port?: number }): Promise<HelperState>;
  run(o: { op: string; args?: Record<string, string> }): Promise<HelperReply>;
  stop(): Promise<HelperState>;
  forgetKey(): Promise<{ hasKey: boolean }>;
  addListener(ev: 'helperState', cb: (s: HelperState) => void): Promise<PluginListenerHandle>;
}

const na = (): never => { throw new Error('System display settings need the Android app (browser preview).'); };
const web: SystemDisplayPlugin = {
  async capabilities() {
    return { sdkInt: 0, release: '', wirelessDebuggingSupported: false, developerOptions: null, wirelessDebuggingOn: null, hasKey: false, helperRunning: false, connectPort: 0 };
  },
  async discover() { return { port: null }; },
  async pair() { return na(); },
  async start() { return na(); },
  async run() { return na(); },
  async stop() { return { running: false, connectPort: 0 }; },
  async forgetKey() { return { hasKey: false }; },
  async addListener() { return { remove: async () => undefined }; },
};

export const SystemDisplay: SystemDisplayPlugin = isNative() ? registerPlugin<SystemDisplayPlugin>('SystemDisplay') : web;
