// SPDX-License-Identifier: GPL-3.0-only
// QA only: a plain Chromium window (no preload, no Node) that opens the LAN pairing URL, like a phone browser would.
// Used by `npm run sync-check -- --client browser`. Args: <url> [--page client|remote] [--screenshot=<png>] [--screenshot-after=<ms>]
const { app, BrowserWindow, screen } = require('electron');
const fs = require('node:fs');

const argv = process.argv.slice(2).filter((a) => !a.startsWith('--inspect'));
const url = argv.find((a) => /^https?:/.test(a));
const get = (n, d) => { const a = argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const shot = get('screenshot');
const shotAfter = Number(get('screenshot-after', '3500'));
const size = (get('size', '1000x700')).split('x').map(Number);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// An occluded or background window must keep its frame loop (a phone in the hand is never occluded).
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

app.whenReady().then(async () => {
  // --display=<index>: open on that display (default: first non-primary, else primary), so the window is not hidden behind a fullscreen test window.
  const all = screen.getAllDisplays();
  const di = get('display');
  const d = di !== undefined ? all[Number(di)] ?? all[0] : all.find((x) => x.id !== screen.getPrimaryDisplay().id) ?? all[0];
  const win = new BrowserWindow({ x: d.bounds.x + 40, y: d.bounds.y + 40, width: size[0], height: size[1], show: true, backgroundColor: '#000', webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  win.webContents.on('console-message', (_e, _lvl, msg) => { if (argv.includes('--verbose') || /error|fail/i.test(msg)) console.log(`[browser] console: ${msg}`); });
  await win.loadURL(url);
  console.log(`[lan-auto] browser loaded ${win.webContents.getURL().replace(/pin=\d+/, 'pin=*')}`);
  if (shot) {
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(shot, img.toPNG());
      console.log(`[lan-auto] browser shot ${shot}`);
      app.exit(0);
    }, shotAfter);
  }
});
app.on('window-all-closed', () => app.exit(0));
