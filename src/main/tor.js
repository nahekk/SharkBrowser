'use strict';
/*
 * Manages a bundled Tor client for "Private window with Tor".
 * Tor runs as a child process with a SOCKS port; the Tor session proxies
 * everything through it (DNS included, since Chromium resolves hosts remotely
 * over SOCKS5).
 */
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { app } = require('electron');
const settings = require('./settings');

const EXE = process.platform === 'win32' ? 'tor.exe' : 'tor';

class TorManager extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.socksPort = 0;
    this.controlPort = 0;
    this.state = 'stopped'; // stopped | starting | ready | error
    this.progress = 0;
    this.summary = '';
    this.error = '';
    this.dataDir = path.join(app.getPath('userData'), 'tor');
  }

  status() {
    return { state: this.state, progress: this.progress, summary: this.summary, error: this.error, binary: Boolean(this.findBinary()) };
  }

  setState(patch) {
    Object.assign(this, patch);
    this.emit('status', this.status());
  }

  findBinary() {
    const candidates = [];
    const custom = settings.get('tor.binaryPath');
    if (custom) candidates.push(custom);
    if (app.isPackaged) candidates.push(path.join(process.resourcesPath, 'tor'));
    // Development: scripts/fetch-tor.js puts each platform in vendor/tor/<os>-<arch>.
    const osName = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform] || process.platform;
    candidates.push(path.join(app.getAppPath(), 'vendor', 'tor', `${osName}-${process.arch}`));
    for (const c of candidates) {
      const found = locate(c);
      if (found) return found;
    }
    // Fall back to a system-wide Tor on PATH.
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      const p = path.join(dir, EXE);
      if (dir && isFile(p)) return p;
    }
    return null;
  }

  async preparePorts() {
    if (!this.socksPort) this.socksPort = await freePort();
    if (!this.controlPort) this.controlPort = await freePort();
    return this.socksPort;
  }

  async start() {
    if (this.proc || this.state === 'starting') return;
    await this.preparePorts();
    const bin = this.findBinary();
    if (!bin) {
      this.setState({ state: 'error', error: 'TOR_NOT_FOUND', progress: 0 });
      return;
    }
    fs.mkdirSync(this.dataDir, { recursive: true });
    const args = [
      '--SocksPort', `127.0.0.1:${this.socksPort} IsolateDestAddr`,
      '--ControlPort', `127.0.0.1:${this.controlPort}`,
      '--CookieAuthentication', '1',
      '--DataDirectory', this.dataDir,
      '--ClientOnly', '1',
      '--AvoidDiskWrites', '1',
      '--Log', 'notice stdout',
      // Tor quits by itself if Shark crashes or is killed.
      '--__OwningControllerProcess', String(process.pid),
    ];
    const dataFolder = path.join(path.dirname(bin), '..', 'data');
    if (isFile(path.join(dataFolder, 'geoip'))) args.push('--GeoIPFile', path.join(dataFolder, 'geoip'));
    if (isFile(path.join(dataFolder, 'geoip6'))) args.push('--GeoIPv6File', path.join(dataFolder, 'geoip6'));

    this.setState({ state: 'starting', progress: 0, summary: '', error: '' });
    let proc;
    try {
      // The Linux expert bundle ships its own libevent/openssl next to the binary.
      const env = process.platform === 'linux'
        ? { ...process.env, LD_LIBRARY_PATH: [path.dirname(bin), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') }
        : process.env;
      proc = spawn(bin, args, { cwd: path.dirname(bin), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      this.setState({ state: 'error', error: err.message });
      return;
    }
    this.proc = proc;
    let buffer = '';
    proc.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        this.onLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
      }
    });
    proc.stderr.on('data', (chunk) => console.warn('[tor]', chunk.toString().trim()));
    proc.on('error', (err) => this.setState({ state: 'error', error: err.message }));
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (this.state !== 'stopped') this.setState({ state: code === 0 ? 'stopped' : 'error', error: code === 0 ? '' : `Tor exited (${code})` });
    });
  }

  onLine(raw) {
    const line = raw.trim(); // Windows builds end lines with \r\n
    const m = /Bootstrapped (\d+)%[^:]*: (.*)$/.exec(line);
    if (m) {
      const progress = Number(m[1]);
      this.setState({ progress, summary: m[2].trim(), state: progress >= 100 ? 'ready' : 'starting' });
    } else if (/\[err\]/.test(line)) {
      console.warn('[tor]', line);
    }
  }

  stop() {
    if (this.proc) {
      const proc = this.proc;
      this.proc = null;
      try { proc.kill(); } catch { /* already gone */ }
    }
    this.setState({ state: 'stopped', progress: 0, summary: '' });
  }

  /** Asks Tor for fresh circuits (new exit IP for new connections). */
  async newIdentity() {
    if (this.state !== 'ready') return false;
    const cookie = fs.readFileSync(path.join(this.dataDir, 'control_auth_cookie')).toString('hex');
    return new Promise((resolve) => {
      const socket = net.connect(this.controlPort, '127.0.0.1');
      let reply = '';
      socket.setTimeout(5000, () => { socket.destroy(); resolve(false); });
      socket.on('connect', () => socket.write(`AUTHENTICATE ${cookie}\r\nSIGNAL NEWNYM\r\nQUIT\r\n`));
      socket.on('data', (d) => { reply += d.toString(); });
      socket.on('close', () => resolve(/250 OK[\s\S]*250 OK/.test(reply)));
      socket.on('error', () => resolve(false));
    });
  }
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function locate(target) {
  try {
    const st = fs.statSync(target);
    if (st.isFile()) return target;
    if (!st.isDirectory()) return null;
  } catch {
    return null;
  }
  // Search a couple of levels deep (expert bundle layout: tor/tor.exe).
  const queue = [[target, 0]];
  while (queue.length) {
    const [dir, depth] = queue.shift();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && e.name === EXE) return full;
      if (e.isDirectory() && depth < 3) queue.push([full, depth + 1]);
    }
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

module.exports = new TorManager();
