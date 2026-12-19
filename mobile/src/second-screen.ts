// SPDX-License-Identifier: GPL-3.0-only
// JS side of the native SecondScreen plugin (android/.../SecondScreenPlugin.kt): a Presentation window on an external
// display (USB-C / DP alt-mode glasses, a monitor) holding a second WebView that loads output.html. The phone's WebView
// stays the control panel. Outside the APK a stub answers "no external display", so tests run on this screen.
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { NativeDisplay, NativeMode, SetModeResult } from './display-modes';
import { isNative } from './display-modes';

export interface OutputStatus {
  /** A Presentation is up on an external display. */
  showing: boolean;
  /** Id of the display the Presentation is on (null when not showing). */
  displayId: number | null;
  /** That display, with its current mode and mode list (null when not showing). */
  display: NativeDisplay | null;
  /** Displays Android lists as presentation targets (external displays), whether or not one is in use. */
  candidates: NativeDisplay[];
  /** Why the state changed: 'shown', 'hidden', 'added', 'removed', 'changed', 'dismissed', 'status'. */
  reason: string;
}

export interface SecondScreenPlugin {
  status(): Promise<OutputStatus>;
  /** Put the output on an external display (the first presentation display when no id is given). */
  show(o?: { displayId?: number }): Promise<OutputStatus>;
  hide(): Promise<OutputStatus>;
  /** Hand one JSON message (output-protocol ToOutput) to the output page. */
  send(o: { json: string }): Promise<void>;
  /** Preferred display mode of the Presentation window (the glasses' own mode list). */
  setMode(o: { modeId: number }): Promise<SetModeResult>;
  revertMode(): Promise<SetModeResult>;
  addListener(ev: 'outputState', cb: (s: OutputStatus) => void): Promise<PluginListenerHandle>;
  /** One JSON message (output-protocol FromOutput) from the output page. */
  addListener(ev: 'outputMessage', cb: (m: { json: string }) => void): Promise<PluginListenerHandle>;
}

const none: OutputStatus = { showing: false, displayId: null, display: null, candidates: [], reason: 'status' };
const noMode: NativeMode = { modeId: 0, width: 0, height: 0, refreshRate: 0 };
const web: SecondScreenPlugin = {
  async status() { return none; },
  async show() { throw new Error('No external display (browser preview)'); },
  async hide() { return none; },
  async send() { /* nothing to send to */ },
  async setMode() { return { requestedModeId: 0, current: noMode, preferredModeId: 0 }; },
  async revertMode() { return { requestedModeId: 0, current: noMode, preferredModeId: 0 }; },
  async addListener() { return { remove: async () => undefined }; },
};

export const SecondScreen: SecondScreenPlugin = isNative() ? registerPlugin<SecondScreenPlugin>('SecondScreen') : web;

export const USE_OUTPUT_KEY = 'ggxr.android.useExternalDisplay.v1';
