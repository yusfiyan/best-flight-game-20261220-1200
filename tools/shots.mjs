// Take the four entry screenshots from real renders of the game in
// headless Chrome: serve game/, open each ?shot= staging URL at
// exactly 1280x480, and capture JPEGs that fit the 256 KiB gate cap.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const CHROME = process.env.CHROME ?? `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`;
const SERVE_PORT = 8903;
const CDP_PORT = 9335;
const MAX_BYTES = 262144;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, label, timeoutMs = 20000) {
  const start = Date.now();
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch { /* keep polling */ }
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await sleep(150);
  }
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve: res, reject: rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg.result);
      }
    });
    ws.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            pending.set(id, { resolve: res, reject: rej });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close() { ws.close(); },
      });
    });
    ws.addEventListener('error', reject);
  });
}

async function main() {
  const shots = JSON.parse(readFileSync(join(root, 'shots.json'), 'utf8'));
  mkdirSync(join(root, 'screenshots'), { recursive: true });
  const server = spawn('node', ['serve.ts', '--port', String(SERVE_PORT)], { cwd: root, stdio: 'ignore' });
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1280,480', 'about:blank',
  ], { stdio: 'ignore' });
  try {
    await waitFor(async () => (await fetch(`http://127.0.0.1:${SERVE_PORT}/index.html`)).ok, 'game server');
    await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      return r.ok ? r.json() : null;
    }, 'chrome cdp');
    const target = await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' });
      return r.ok ? r.json() : null;
    }, 'chrome target');
    const cdp = await connectCdp(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 480, deviceScaleFactor: 1, mobile: false });
    for (const shot of shots) {
      const url = `http://127.0.0.1:${SERVE_PORT}/index.html${shot.query}`;
      await cdp.send('Page.navigate', { url });
      await waitFor(async () => {
        const r = await cdp.send('Runtime.evaluate', { expression: 'window.__islandPostReady === true', returnByValue: true });
        return r.result.value === true;
      }, `ready ${shot.name}`);
      await sleep(700);
      let quality = 84;
      let data = null;
      for (;;) {
        const cap = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, captureBeyondViewport: false });
        data = Buffer.from(cap.data, 'base64');
        if (data.length <= MAX_BYTES || quality <= 30) break;
        quality -= 12;
      }
      writeFileSync(join(root, 'screenshots', shot.name), data);
      console.log(`${shot.name}: ${data.length} bytes at jpeg quality ${quality}`);
    }
    cdp.close();
  } finally {
    chrome.kill();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
