// Browser check: open every staged scene plus the autopilot page
// in headless Chrome, fail on any console error or uncaught
// exception, then fast-forward the full autopilot mission inside
// the page to prove the browser build flies it end to end.

import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME_BIN = process.env.CHROME ?? `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`;
const HTTP_PORT = 8904;
const DEBUG_PORT = 9336;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pollUntil(probe, label, deadlineMs = 30000) {
  const started = Date.now();
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch {
      // Keep polling until the deadline.
    }
    if (Date.now() - started > deadlineMs) throw new Error(`gave up waiting for ${label}`);
    await pause(150);
  }
}

// CDP client that also forwards protocol events to a handler, so
// console errors and exceptions can be collected as they happen.
class CdpSession {
  constructor(socket, onEvent) {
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
      } else if (msg.method) {
        onEvent(msg);
      }
    });
  }

  static async connect(wsUrl, onEvent) {
    const socket = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    return new CdpSession(socket, onEvent);
  }

  call(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, awaitPromise = false) {
    const reply = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    return reply.result.value;
  }

  close() {
    this.socket.close();
  }
}

function collectError(errors, msg) {
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(`exception: ${msg.params.exceptionDetails?.exception?.description ?? 'unknown'}`);
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
  } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    errors.push(`log: ${msg.params.entry.text}`);
  }
}

const MISSION_EXPR = `(async () => {
  const m = await import('./main.js');
  const s = m.createMission();
  s.auto = true;
  s.screen = null;
  s.phase = 'roll-a';
  const plan = m.buildPlan();
  let n = 0;
  while (s.phase !== 'done' && n < 60000) { m.stepMission(s, m.autopilotCtl(s, plan), m.STEP_SEC); n += 1; }
  return {
    phase: s.phase,
    crashed: s.crashed,
    total: s.breakdown ? s.breakdown.total : 0,
    fuel: Math.round(s.plane.fuelLeft * 10) / 10,
    grade: s.arrival ? s.arrival.grade : 0,
    reloaded: s.reloaded,
  };
})()`;

async function main() {
  const errors = [];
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
  try {
    await pollUntil(async () => (await fetch(`http://127.0.0.1:${HTTP_PORT}/index.html`)).ok, 'game server');
    const target = await pollUntil(async () => {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`, { method: 'PUT' });
      return res.ok ? res.json() : null;
    }, 'chrome target');
    const session = await CdpSession.connect(target.webSocketDebuggerUrl, (msg) => collectError(errors, msg));
    await session.call('Page.enable');
    await session.call('Runtime.enable');
    await session.call('Log.enable');
    const pages = ['?shot=board&seed=1', '?shot=flight&seed=1', '?shot=stall&seed=1', '?shot=landing&seed=1', '?autopilot=1'];
    for (const query of pages) {
      await session.call('Page.navigate', { url: `http://127.0.0.1:${HTTP_PORT}/index.html${query}` });
      await pollUntil(async () => (await session.evaluate('window.__islandPostReady === true')) === true, `ready ${query}`);
      await pause(500);
    }
    const mission = await session.evaluate(MISSION_EXPR, true);
    console.log('in-browser mission:', JSON.stringify(mission));
    console.log(`console errors: ${errors.length}`);
    for (const line of errors) console.log(`  ${line}`);
    session.close();
    const ok = errors.length === 0 && mission && mission.phase === 'done' && !mission.crashed;
    console.log(ok ? 'BROWSER TEST PASS' : 'BROWSER TEST FAIL');
    process.exit(ok ? 0 : 1);
  } finally {
    chrome.kill();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
