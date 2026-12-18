#!/usr/bin/env node
/*
 * Smoke test for a packaged Shark: starts it with a throwaway profile, waits for
 * the browser window and the new tab page, checks a few basics and saves
 * screenshots. Exits with 1 when something is wrong.
 *
 *   node scripts/smoke.mjs                       # the build for this machine in dist/
 *   node scripts/smoke.mjs <path to the app executable> [--out folder] [--wait-widevine] [-- extra args]
 *
 * Linux CI runs it under xvfb-run. The profile is deleted afterwards; your own
 * profile is never touched.
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const own = split === -1 ? argv : argv.slice(0, split);
const extra = split === -1 ? [] : argv.slice(split + 1);
const option = (name) => {
  const i = own.indexOf(name);
  return i === -1 ? null : own.splice(i, 2)[1];
};
const flag = (name) => {
  const i = own.indexOf(name);
  return i !== -1 && own.splice(i, 1).length > 0;
};
const out = path.resolve(option('--out') || path.join(ROOT, 'dist', 'smoke'));
const port = Number(option('--port') || 9333);
const waitWidevine = flag('--wait-widevine');
const exe = path.resolve(own[0] || defaultExecutable());

function defaultExecutable() {
  const dist = path.join(ROOT, 'dist');
  if (process.platform === 'win32') return path.join(dist, 'win-unpacked', 'shark.exe');
  if (process.platform === 'darwin') return path.join(dist, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Shark.app', 'Contents', 'MacOS', 'Shark');
  return path.join(dist, 'linux-unpacked', 'shark');
}

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

async function targets() {
  return (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
}

async function waitFor(pred, what, ms = 60e3) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const value = await pred();
      if (value) return value;
    } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 1;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (message) => {
    const msg = JSON.parse(message.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  };
  // A hidden or occluded window may never produce a frame: don't wait for it forever.
  const shot = async (file) => {
    const { data } = await Promise.race([
      send('Page.captureScreenshot', { format: 'png' }),
      sleep(10e3).then(() => { throw new Error(`no frame for ${file} (window hidden?)`); }),
    ]);
    fs.writeFileSync(path.join(out, file), Buffer.from(data, 'base64'));
  };
  await send('Runtime.enable');
  return { evaluate, shot, errors, close: () => ws.close() };
}

/** A picture of the whole screen, with the native window controls the page screenshots leave out. */
function screen(file) {
  const target = path.join(out, file);
  try {
    if (process.platform === 'darwin') execFileSync('screencapture', ['-x', target]);
    else if (process.platform === 'linux') execFileSync('import', ['-window', 'root', target]);
    else return;
    console.log(`     screen: ${path.relative(process.cwd(), target)}`);
  } catch (err) {
    console.log(`     (no screen capture: ${err.message.split('\n')[0]})`);
  }
}

function stop(child) {
  if (child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }); } catch { /* gone */ }
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

async function main() {
  if (!fs.existsSync(exe)) throw new Error(`No app at ${exe}: build it first (npm run dist:${{ win32: 'win', darwin: 'mac' }[process.platform] || 'linux'})`);
  fs.mkdirSync(out, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shark-smoke-'));
  console.log(`Starting ${exe}`);
  const child = spawn(exe, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, ...extra], {
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (d) => log.push(d.toString()));
  child.stderr.on('data', (d) => log.push(d.toString()));
  child.on('exit', (code, signal) => log.push(`\n[exited: ${code ?? signal}]\n`));

  try {
    const uiTarget = await waitFor(async () => (await targets()).find((t) => t.type === 'page' && t.url.startsWith('shark://browser')), 'the browser window');
    const ui = await connect(uiTarget);
    await waitFor(() => ui.evaluate(`document.readyState === 'complete' && !!document.querySelector('#app .tab')`), 'the first tab');
    const info = await ui.evaluate(`shark.invoke('app:info')`);
    console.log(`     Shark ${info.version}, Electron ${info.electron}, Chromium ${info.chrome}, ${info.platform}`);
    check(info.version === pkg.version, `version is ${pkg.version} (got ${info.version})`);
    check(info.packaged, 'runs as a packaged app');
    check(info.widevine?.state !== 'unsupported', `castLabs Electron with Widevine support (widevine: ${info.widevine?.state})`);
    console.log(`     sandbox: ${info.sandbox ? 'on' : 'OFF (--no-sandbox)'}`);

    const ui1 = await ui.evaluate(`(() => {
      const app = document.getElementById('app');
      const style = getComputedStyle(app);
      const strip = document.querySelector('#tabstrip, .tabstrip, #tabs')?.getBoundingClientRect();
      return { classes: app.className, render: document.documentElement.dataset.render,
        traffic: style.getPropertyValue('--traffic-w').trim(), caption: style.getPropertyValue('--caption-w').trim(),
        strip: strip && { left: Math.round(strip.left), top: Math.round(strip.top), width: Math.round(strip.width), height: Math.round(strip.height) },
        size: [innerWidth, innerHeight], dpr: devicePixelRatio };
    })()`);
    console.log(`     window: ${ui1.size.join('x')} @${ui1.dpr}x, render: ${ui1.render}, traffic-w: ${ui1.traffic || '-'}, caption-w: ${ui1.caption || '-'}, tab strip: ${JSON.stringify(ui1.strip)}`);
    check(ui1.classes.includes(`platform-${process.platform}`), `UI knows the platform (platform-${process.platform})`);

    const ntpTarget = await waitFor(async () => (await targets()).find((t) => t.url.startsWith('shark://newtab')), 'the new tab page', 30e3).catch(() => null);
    check(Boolean(ntpTarget), 'new tab page loaded');
    if (ntpTarget) {
      const ntp = await connect(ntpTarget);
      // A new tab starts on an empty document (about:blank, also "complete") before shark://newtab commits.
      const ok = await waitFor(() => ntp.evaluate(`location.protocol === 'shark:' && document.readyState === 'complete' && typeof shark === 'object' && document.body.children.length > 0`), 'new tab page ready', 20e3).catch(() => false);
      check(ok, 'new tab page has content and its API');
      await sleep(1500);
      await ntp.shot('newtab.png').catch((err) => console.log(`     (${err.message})`));
      check(ntp.errors.length === 0, `no errors on the new tab page${ntp.errors.length ? `: ${ntp.errors.join(' | ')}` : ''}`);
      ntp.close();
    }

    if (waitWidevine) {
      const state = await waitFor(async () => {
        const w = (await ui.evaluate(`shark.invoke('app:info')`)).widevine?.state;
        return w === 'ready' || w === 'failed' ? w : null;
      }, 'the Widevine CDM download', 120e3).catch(() => 'still pending');
      check(state === 'ready', `Widevine CDM installed (${state})`);
    }

    await sleep(500);
    const render = await ui.evaluate(`document.documentElement.dataset.render`);
    console.log(`     drawing: ${render === 'software' ? 'software (light look)' : 'GPU'}`);
    if (process.env.SMOKE_EXPECT_GPU) check(render === 'gpu', 'draws with the GPU');
    await ui.shot('browser.png').catch((err) => console.log(`     (${err.message})`));
    screen('screen.png');
    check(ui.errors.length === 0, `no errors in the browser UI${ui.errors.length ? `: ${ui.errors.join(' | ')}` : ''}`);
    ui.close();
  } catch (err) {
    check(false, err.message);
  } finally {
    stop(child);
    await sleep(800);
    fs.writeFileSync(path.join(out, 'app.log'), log.join(''));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }

  console.log(failures.length ? `\n${failures.length} check(s) failed. App log: ${path.join(out, 'app.log')}` : `\nAll checks passed. Screenshots: ${out}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
