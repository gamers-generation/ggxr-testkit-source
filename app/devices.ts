// SPDX-License-Identifier: GPL-3.0-only
// Local device history (userData/devices.json). Pure merge logic; the file I/O wrapper is in main.
import type { DisplayIdentity } from '../core/types';

export interface DeviceRecord {
  identity: DisplayIdentity;
  firstSeen: string;
  lastSeen: string;
}
export interface DeviceStore {
  version: 1;
  devices: Record<string, DeviceRecord>;
}

export const emptyStore = (): DeviceStore => ({ version: 1, devices: {} });

export function deviceKey(id: DisplayIdentity): string | null {
  if (!id.productCode) return null;
  return `${id.productCode}|${id.serialMasked ?? ''}`;
}

/** Returns a new store with the identity inserted/refreshed. Only the (masked) identity is stored. */
export function upsertDevice(store: DeviceStore, id: DisplayIdentity, nowIso: string): DeviceStore {
  const key = deviceKey(id);
  if (!key) return store;
  const prev = store.devices[key];
  return {
    version: 1,
    devices: { ...store.devices, [key]: { identity: id, firstSeen: prev?.firstSeen ?? nowIso, lastSeen: nowIso } },
  };
}

export function parseStore(text: string): DeviceStore {
  try {
    const o = JSON.parse(text) as Partial<DeviceStore>;
    if (o && o.version === 1 && o.devices && typeof o.devices === 'object') return { version: 1, devices: o.devices };
  } catch { /* fall through */ }
  return emptyStore();
}
