#!/usr/bin/env node
/*
 * Links from other apps: opens web pages and a download in a running Shark the way the system does it
 * when Shark is the default browser, and checks that each one really arrives. On macOS that is an
 * open-url event (sent with `open`), elsewhere a second start of Shark with the address.
 *
 *   node scripts/links.mjs [path to the app executable]
 *   SHARK_APP=. node scripts/links.mjs node_modules/electron/dist/Electron.app/Contents/MacOS/Electron    (from source)
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const isMac = process.platform === 'darwin';
const exe = path.resolve(process.argv[2] || (process.platform === 'win32' ? path.join(ROOT, 'dist/win-unpacked/shark.exe')
  : isMac ? path.join(ROOT, 'dist', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Shark.app/Contents/MacOS/Shark')
    : path.join(ROOT, 'dist/linux-unpacked/shark')));
const bundle = exe.replace(/\/Contents\/MacOS\/.*$/, ''); // macOS: the .app
const PORT = 9338;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

const targets = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
async function until(pred, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const value = await pred();
      if (value) return value;
    } catch { /* not up yet */ }
    await sleep(200);
  }
  return null;
}

async function evaluate(target, expression) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const answer = new Promise((resolve) => { ws.onmessage = (m) => resolve(JSON.parse(m.data)); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  const res = await answer;
  ws.close();
  if (res.error || res.result.exceptionDetails) throw new Error(JSON.stringify(res.error || res.result.exceptionDetails));
  return res.result.result.value;
}

async function main() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url.startsWith('/file')) {
      res.setHeader('content-type', 'application/octet-stream');
      res.setHeader('content-disposition', 'attachment; filename="shark-link-test.bin"');
      res.end(Buffer.alloc(2048, 7));
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><title>${req.url}</title><p>${req.url}</p>${req.url === '/frames' ? '<iframe src="/inner"></iframe>' : ''}`);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const base = `http://localhost:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shark-links-'));
  const saved = path.join(profile, 'saved');
  fs.mkdirSync(saved);
  const source = process.env.SHARK_APP ? [path.resolve(process.env.SHARK_APP)] : [];
  const start = (...args) => spawn(exe, [...source, `--user-data-dir=${profile}`, ...args], { detached: process.platform !== 'win32', stdio: 'ignore' });
  const fromOS = (url) => {
    if (isMac) execFileSync('open', ['-a', bundle, url]);
    else start(url);
  };
  const ui = async () => (await targets()).find((t) => t.type === 'page' && t.url.startsWith('shark://browser'));
  const opened = (url, ms = 8000) => until(async () => (await targets()).some((t) => t.url === url), ms);

  // macOS starts the app first and then hands it the link, so start it the same way.
  const flags = [`--remote-debugging-port=${PORT}`, '--disable-backgrounding-occluded-windows'];
  const child = isMac ? null : start(...flags, `${base}/start`);
  if (isMac) execFileSync('open', ['-n', '-a', bundle, `${base}/start`, '--args', ...source, `--user-data-dir=${profile}`, ...flags]);
  const state = async () => evaluate(await ui(), `(() => ({ tabs: [...document.querySelectorAll('#app .tab:not(.closing) .tab-title')].map((e) => e.textContent), active: document.querySelector('.tab.active .tab-title')?.textContent }))()`);
  try {
    check(await opened(`${base}/start`, 45e3), 'a link that starts Shark opens');
    await sleep(2500);
    await evaluate(await ui(), `shark.invoke('settings:set', 'downloads.directory', ${JSON.stringify(saved)})`);

    fromOS(`${base}/first`);
    check(await opened(`${base}/first`), 'a link from another app opens');
    fromOS(`${base}/frames`);
    check(await opened(`${base}/frames`), 'the next one opens too');
    await sleep(1000);
    fromOS(`${base}/third`);
    check(await opened(`${base}/third`), 'and one after a page with frames');

    fromOS(`${base}/file`);
    const file = path.join(saved, 'shark-link-test.bin');
    check(await until(() => fs.existsSync(file) && fs.statSync(file).size === 2048, 8000), 'a link to a file downloads it');
    await sleep(800);
    const after = await state();
    check(after.tabs.length === 4 && after.active === '/third', `the download leaves no empty tab (${JSON.stringify(after)})`);
    check(hits.filter((h) => h === '/file').length === 1, 'the file is asked for once');

    if (isMac) {
      // The last window is closed, but Shark keeps running: the file opens a window with a new tab in it.
      evaluate(await ui(), `shark.invoke('win:close')`).catch(() => {});
      check(await until(async () => !(await ui()), 8000), 'the window closes');
      fromOS(`${base}/file`);
      check(await until(() => fs.existsSync(path.join(saved, 'shark-link-test (1).bin')), 12e3), 'a link to a file downloads it with no window open');
      check(await until(async () => (await state()).tabs.length === 1, 5000), 'and leaves a window with one tab');
      check(await until(async () => (await targets()).some((t) => t.url.startsWith('shark://newtab')), 5000), 'which shows the new tab page');
      fromOS(`${base}/last`);
      check(await opened(`${base}/last`), 'the next link opens in it');
    }
  } catch (err) {
    check(false, err.message);
  } finally {
    if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }); } catch { /* gone */ } }
    else if (isMac) { try { execFileSync('pkill', ['-9', '-f', profile]); } catch { /* gone */ } } // only this test uses the profile
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
    server.close();
    await sleep(800);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll checks passed');
  process.exit(failures.length ? 1 : 0);
}

main();
