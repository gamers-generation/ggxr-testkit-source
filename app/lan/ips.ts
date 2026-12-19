// SPDX-License-Identifier: GPL-3.0-only
// LAN addresses to show the user: IPv4, not loopback / link-local, and not obviously virtual adapters.
import os from 'node:os';

const VIRTUAL = /vethernet|virtualbox|vmware|vbox|docker|wsl|hyper-v|loopback|bluetooth|npcap|tap-|tailscale|zerotier|vpn|host-only|pseudo|teredo|isatap/i;

export interface NetIf { address: string; family: string | number; internal: boolean }

export function pickLanIps(ifaces: Record<string, readonly NetIf[] | undefined>): string[] {
  const all: { name: string; ip: string }[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list ?? []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4)) continue;
      if (a.address.startsWith('169.254.') || a.address === '0.0.0.0') continue;
      all.push({ name, ip: a.address });
    }
  }
  const real = all.filter((x) => !VIRTUAL.test(x.name));
  const use = real.length > 0 ? real : all;
  const rank = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return [...new Set(use.sort((a, b) => rank(a.ip) - rank(b.ip)).map((x) => x.ip))];
}

export function lanIps(): string[] { return pickLanIps(os.networkInterfaces() as Record<string, NetIf[]>); }
