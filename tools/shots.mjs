// Capture the four entry screenshots from live renders of the game
// in headless Chrome. Each ?shot= staging URL is opened at exactly
// 1280x480 and saved as a JPEG that fits the 256 KiB dossier cap.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME_BIN = process.env.CHROME ?? `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`;
const HTTP_PORT = 8903;
const DEBUG_PORT = 9335;
const BYTE_CAP = 262144;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pollUntil(probe, label, deadlineMs = 20000) {
  const started = Date.now();
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch {
      // Not up yet; keep polling until the deadline.
    }
    if (Date.now() - started > deadlineMs) throw new Error(`gave up waiting for ${label}`);
    await pause(150);
  }
}

// Minimal Chrome DevTools Protocol client over the page WebSocket.
class CdpSession {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.waiting = new Map();
    socket.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.waiting.has(msg.id)) {
        const { resolve, reject } = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  static async connect(wsUrl) {
    const socket = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    return new CdpSession(socket);
  }

  call(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const reply = await this.call('Runtime.evaluate', { expression, returnByValue: true });
    return reply.result.value;
  }

  close() {
    this.socket.close();
  }
}

async function launchBrowser() {
  const server = spawn('node', ['serve.ts', '--port', String(HTTP_PORT)], { cwd: ROOT, stdio: 'ignore' });
  const chrome = spawn(CHROME_BIN, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--hide-scrollbars',
    `--remote-debugging-port=${DEBUG_PORT}`,
    '--window-size=1280,480',
    'about:blank',
  ], { stdio: 'ignore' });
  await pollUntil(async () => (await fetch(`http://127.0.0.1:${HTTP_PORT}/index.html`)).ok, 'game server');
  await pollUntil(async () => {
    const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
    return res.ok ? res.json() : null;
  }, 'chrome debug port');
  const target = await pollUntil(async () => {
    const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`, { method: 'PUT' });
    return res.ok ? res.json() : null;
  }, 'chrome target');
  const session = await CdpSession.connect(target.webSocketDebuggerUrl);
  await session.call('Page.enable');
  await session.call('Runtime.enable');
  await session.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 480, deviceScaleFactor: 1, mobile: false });
  return { server, chrome, session };
}

// Capture one frame, stepping JPEG quality down until it fits.
async function captureFitted(session, filePath) {
  for (let quality = 84; ; quality -= 12) {
    const shot = await session.call('Page.captureScreenshot', { format: 'jpeg', quality, captureBeyondViewport: false });
    const bytes = Buffer.from(shot.data, 'base64');
    if (bytes.length <= BYTE_CAP || quality <= 30) {
      writeFileSync(filePath, bytes);
      return { bytes: bytes.length, quality };
    }
  }
}

async function main() {
  const shots = JSON.parse(readFileSync(join(ROOT, 'shots.json'), 'utf8'));
  mkdirSync(join(ROOT, 'screenshots'), { recursive: true });
  const { server, chrome, session } = await launchBrowser();
  try {
    for (const shot of shots) {
      await session.call('Page.navigate', { url: `http://127.0.0.1:${HTTP_PORT}/index.html${shot.query}` });
      await pollUntil(async () => (await session.evaluate('window.__islandPostReady === true')) === true, `ready ${shot.name}`);
      await pause(700);
      const result = await captureFitted(session, join(ROOT, 'screenshots', shot.name));
      console.log(`${shot.name}: ${result.bytes} bytes at jpeg quality ${result.quality}`);
    }
    session.close();
  } finally {
    chrome.kill();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
