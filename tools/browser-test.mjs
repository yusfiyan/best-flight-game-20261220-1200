// Browser check: load the game in headless Chrome, fail on any
// console error or uncaught exception, and fast-forward the whole
// autopilot mission inside the page to confirm the browser build
// flies it too.

import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const CHROME = process.env.CHROME ?? `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`;
const SERVE_PORT = 8904;
const CDP_PORT = 9336;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, label, timeoutMs = 30000) {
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

function connectCdp(wsUrl, onEvent) {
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
      } else if (msg.method) {
        onEvent(msg);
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
  const errors = [];
  const server = spawn('node', ['serve.ts', '--port', String(SERVE_PORT)], { cwd: root, stdio: 'ignore' });
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1280,480', 'about:blank',
  ], { stdio: 'ignore' });
  try {
    await waitFor(async () => (await fetch(`http://127.0.0.1:${SERVE_PORT}/index.html`)).ok, 'game server');
    const target = await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' });
      return r.ok ? r.json() : null;
    }, 'chrome target');
    const cdp = await connectCdp(target.webSocketDebuggerUrl, (msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        errors.push(`exception: ${msg.params.exceptionDetails?.exception?.description ?? 'unknown'}`);
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
      }
      if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        errors.push(`log: ${msg.params.entry.text}`);
      }
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    for (const query of ['?shot=board&seed=1', '?shot=flight&seed=1', '?shot=stall&seed=1', '?shot=landing&seed=1', '?autopilot=1']) {
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${SERVE_PORT}/index.html${query}` });
      await waitFor(async () => {
        const r = await cdp.send('Runtime.evaluate', { expression: 'window.__islandPostReady === true', returnByValue: true });
        return r.result.value === true;
      }, `ready ${query}`);
      await sleep(500);
    }
    const mission = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
        const m = await import('./main.js');
        const s = m.createMission();
        s.autopilot = true;
        s.screen = null;
        s.phase = 'takeoff';
        const plan = m.buildAutopilotPlan();
        let n = 0;
        while (s.phase !== 'results' && n < 60000) { m.stepMission(s, m.autopilotStep(s, plan), 1 / 60); n += 1; }
        return { phase: s.phase, crashed: s.crashed, total: s.scoreBreakdown ? s.scoreBreakdown.total : 0, fuel: Math.round(s.flight.fuel * 10) / 10, grade: s.landing ? s.landing.grade : 0, reloaded: s.reloaded };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    console.log('in-browser mission:', JSON.stringify(mission.result.value));
    console.log(`console errors: ${errors.length}`);
    for (const e of errors) console.log(`  ${e}`);
    cdp.close();
    const ok = errors.length === 0 && mission.result.value && mission.result.value.phase === 'results' && !mission.result.value.crashed;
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
