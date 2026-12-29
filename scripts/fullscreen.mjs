#!/usr/bin/env node
/*
 * Full screen test for a packaged Shark: puts an element of a web page into full screen and back,
 * several ways, and checks that the tabs and the address bar come back each time. Mostly for macOS,
 * where full screen is an animated change of space that finishes long after the page asked for it.
 *
 *   node scripts/fullscreen.mjs [path to the app executable] [--out folder]
 *   SHARK_APP=. node scripts/fullscreen.mjs node_modules/electron/dist/electron.exe    (from source)
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const outAt = argv.indexOf('--out');
const out = path.resolve(outAt === -1 ? path.join(ROOT, 'dist', 'fullscreen') : argv.splice(outAt, 2)[1]);
const exe = path.resolve(argv[0] || (process.platform === 'win32' ? path.join(ROOT, 'dist/win-unpacked/shark.exe')
  : process.platform === 'darwin' ? path.join(ROOT, 'dist', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Shark.app/Contents/MacOS/Shark')
    : path.join(ROOT, 'dist/linux-unpacked/shark')));
const PORT = 9337;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

const targets = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
async function waitFor(pred, what, ms = 45e3) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const value = await pred();
      if (value) return value;
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (message) => {
    const msg = JSON.parse(message.data);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression, userGesture = false) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

function screen(name) {
  const file = path.join(out, `${name}.png`);
  try {
    if (process.platform === 'darwin') execFileSync('screencapture', ['-x', file]);
    else if (process.platform === 'linux') execFileSync('import', ['-window', 'root', file]);
  } catch (err) {
    console.log(`     (no screen capture: ${err.message.split('\n')[0]})`);
  }
}

const PAGE = `<!doctype html><title>Full screen test</title><style>body{margin:0;background:#264;color:#fff;font:20px sans-serif}
#player{width:640px;height:360px;background:#a33;margin:40px;display:grid;place-items:center}</style><div id="player">player</div>
<script>window.log=[];document.addEventListener('fullscreenchange',()=>log.push([Math.round(performance.now()),!!document.fullscreenElement]))</script>`;

const STATE = `(() => { const r = document.getElementById('chrome-top').getBoundingClientRect(); const c = document.getElementById('content').getBoundingClientRect();
  return { cls: document.getElementById('app').className, top: [Math.round(r.top), Math.round(r.height)], content: [Math.round(c.top), Math.round(c.height)], win: [screenX, screenY, outerWidth, outerHeight, innerWidth, innerHeight], events: window.__ws.splice(0),
    onTop: Boolean(document.elementFromPoint(innerWidth / 2, r.top + r.height / 2)?.closest('#chrome-top')), held: Boolean(document.fullscreenElement) }; })()`;

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const server = http.createServer((_req, res) => res.setHeader('content-type', 'text/html').end(PAGE));
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const url = `http://localhost:${server.address().port}/`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shark-fs-'));
  const child = spawn(exe, [...(process.env.SHARK_APP ? [process.env.SHARK_APP] : []), `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, '--disable-backgrounding-occluded-windows', url], { detached: process.platform !== 'win32', stdio: 'ignore' });
  try {
    const ui = await connect(await waitFor(async () => (await targets()).find((t) => t.type === 'page' && t.url.startsWith('shark://browser')), 'the window'));
    const page = await connect(await waitFor(async () => (await targets()).find((t) => t.url.startsWith(url)), 'the test page'));
    await waitFor(() => page.evaluate('!!window.log && document.readyState === "complete"'), 'the page');
    await ui.evaluate(`window.__ws = []; shark.on('win:state', (s) => window.__ws.push([Math.round(performance.now()), s.fullscreen, s.maximized])); 0`);
    await sleep(2500);
    const before = await ui.evaluate(STATE);
    before.page = await page.evaluate('innerHeight');
    console.log('     before ', JSON.stringify(before));
    screen('0-before');

    const enter = () => page.evaluate(`document.getElementById('player').requestFullscreen().then(() => true, (e) => String(e))`, true);
    const exit = () => page.evaluate(`document.exitFullscreen().then(() => true, (e) => String(e))`, true);
    const settled = async (label) => {
      await sleep(3500);
      const s = await ui.evaluate(STATE);
      s.page = await page.evaluate('innerHeight');
      console.log(`     ${label}`, JSON.stringify(s));
      screen(label);
      return s;
    };
    const back = (s, what) => {
      check(!/\bfullscreen\b|html-fullscreen/.test(s.cls), `${what}: the window is back to normal`);
      check(s.top[0] === 0 && s.top[1] > 60, `${what}: tabs and address bar are visible (${s.top})`);
      check(s.onTop && !s.held, `${what}: the page doesn't cover them`);
      check(Math.abs(s.page - before.page) <= 1, `${what}: the page has its old height (${s.page} / ${before.page})`);
      check(Math.abs(s.content[0] - before.content[0]) <= 1, `${what}: the page starts below them (${s.content[0]})`);
      check(Math.abs(s.win[3] - before.win[3]) <= 2 && Math.abs(s.win[5] - before.win[5]) <= 2, `${what}: same window size (${s.win} / ${before.win})`);
    };

    console.log('     enter', await enter());
    const full = await settled('1-video');
    check(/html-fullscreen/.test(full.cls) && full.content[0] === 0, 'the video fills the window');
    console.log('     exit', await exit());
    back(await settled('2-after-exit'), 'exitFullscreen()');

    await enter();
    await settled('3-video');
    await ui.evaluate(`shark.invoke('win:fullscreen', false)`);
    back(await settled('4-after-window-exit'), 'leaving with the window button');
    check(await page.evaluate('!document.fullscreenElement'), 'leaving with the window button: the page knows');

    await enter();
    await sleep(250);
    await exit();
    back(await settled('5-after-quick'), 'exit during the animation');

    await enter();
    await settled('5-video');
    for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    back(await settled('5-after-escape'), 'Esc');

    await ui.evaluate(`shark.invoke('win:fullscreen', true)`);
    await settled('6-window-fullscreen');
    await enter();
    await settled('7-video-in-fullscreen-window');
    await exit();
    const still = await settled('8-after-video-in-fullscreen-window');
    // On Windows and Linux a full screen window hides them until the pointer reaches the top edge.
    if (process.platform === 'darwin') check(still.onTop && !still.held, 'video in a full screen window: the tabs and address bar are back on top');
    else check(still.top[0] < 0 && !still.held, 'video in a full screen window: the tabs and address bar are still tucked away');
    check(/\bfullscreen\b/.test(still.cls) && !/html-fullscreen/.test(still.cls), 'a window that was in full screen before the video stays in full screen');
    await ui.evaluate(`shark.invoke('win:fullscreen', false)`);
    back(await settled('9-after-window'), 'window full screen');
  } catch (err) {
    check(false, err.message);
    screen('error');
  } finally {
    if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }); } catch { /* gone */ } }
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
    server.close();
    await sleep(800);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll checks passed');
  process.exit(failures.length ? 1 : 0);
}

main();
