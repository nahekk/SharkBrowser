#!/usr/bin/env node
'use strict';
/*
 * Downloads the Tor "expert bundle" (only the tor daemon, not Tor Browser) into
 * vendor/tor/<os>-<arch>/ and verifies it against the SHA-256 list the Tor
 * Project publishes for each release.
 *
 *   npm run fetch-tor                                   # this machine
 *   npm run fetch-tor -- --platform darwin --arch arm64 # another target
 *   npm run fetch-tor -- --version 16.0.4 --force
 *
 * <os> uses electron-builder's names (win, mac, linux) so packaging can pick
 * the right folder with "vendor/tor/${os}-${arch}".
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

const TARGETS = {
  'win32-x64': 'windows-x86_64',
  'win32-ia32': 'windows-i686',
  'win32-arm64': 'windows-x86_64', // runs under emulation on Windows on Arm
  'darwin-x64': 'macos-x86_64',
  'darwin-arm64': 'macos-aarch64',
  'linux-x64': 'linux-x86_64',
  'linux-arm64': 'linux-aarch64',
};
const OS_NAMES = { win32: 'win', darwin: 'mac', linux: 'linux' };
const DIST = 'https://dist.torproject.org/torbrowser';
const ARCHIVE = 'https://archive.torproject.org/tor-package-archive/torbrowser';

function parseArgs(argv) {
  const out = { platform: process.platform, arch: process.arch, version: null, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') out.force = true;
    else if (a === '--platform') out.platform = argv[++i];
    else if (a === '--arch') out.arch = argv[++i];
    else if (a === '--version') out.version = argv[++i];
  }
  return out;
}

async function get(url, { json = false } = {}) {
  const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'shark-fetch-tor' } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return json ? res.json() : Buffer.from(await res.arrayBuffer());
}

async function firstOk(urls, opts) {
  let lastError;
  for (const url of urls) {
    try {
      return await get(url, opts);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const key = `${args.platform}-${args.arch}`;
  const target = TARGETS[key];
  if (!target) throw new Error(`No Tor expert bundle for ${key}. Supported: ${Object.keys(TARGETS).join(', ')}`);
  const outDir = path.join(ROOT, 'vendor', 'tor', `${OS_NAMES[args.platform]}-${args.arch}`);

  // Tor Browser's update channel names the version per download; macOS has one universal download.
  const channel = target.startsWith('macos-') ? 'macos' : target;
  const version = args.version || (await get(`https://aus1.torproject.org/torbrowser/update_3/release/download-${channel}.json`, { json: true })).version;
  if (!/^\d+(\.\d+)+[a-z0-9.]*$/i.test(version || '')) throw new Error(`Unexpected Tor version: ${version}`);

  const marker = path.join(outDir, 'VERSION');
  if (!args.force && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').split('\n')[0] === version) {
    console.log(`Tor ${version} for ${key} is already in ${path.relative(ROOT, outDir)} (use --force to download again).`);
    return;
  }

  const file = `tor-expert-bundle-${target}-${version}.tar.gz`;
  console.log(`Tor ${version} → ${file}`);

  const sums = (await firstOk([`${DIST}/${version}/sha256sums-signed-build.txt`, `${ARCHIVE}/${version}/sha256sums-signed-build.txt`])).toString('utf8');
  const line = sums.split('\n').find((l) => l.trim().endsWith(`  ${file}`) || l.trim().endsWith(` ${file}`));
  if (!line) throw new Error(`${file} is not listed in sha256sums-signed-build.txt`);
  const expected = line.trim().split(/\s+/)[0].toLowerCase();

  const archive = await firstOk([`${DIST}/${version}/${file}`, `${ARCHIVE}/${version}/${file}`]);
  const actual = crypto.createHash('sha256').update(archive).digest('hex');
  if (actual !== expected) throw new Error(`Checksum mismatch for ${file}\n  expected ${expected}\n  got      ${actual}`);
  console.log(`SHA-256 verified (${(archive.length / 1048576).toFixed(1)} MB)`);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  // Extract from inside the folder with a relative name: GNU tar reads "C:\..." as a remote host.
  const local = path.join(outDir, 'bundle.tar.gz');
  fs.writeFileSync(local, archive);
  try {
    execFileSync('tar', ['-xzf', 'bundle.tar.gz'], { cwd: outDir, stdio: 'inherit' });
  } finally {
    fs.rmSync(local, { force: true });
  }

  // Bridges are not supported yet: drop the pluggable transports to keep installers small.
  fs.rmSync(path.join(outDir, 'tor', 'pluggable_transports'), { recursive: true, force: true });
  fs.rmSync(path.join(outDir, 'debug'), { recursive: true, force: true });

  const exe = path.join(outDir, 'tor', args.platform === 'win32' ? 'tor.exe' : 'tor');
  if (!fs.existsSync(exe)) throw new Error(`The bundle did not contain ${path.relative(outDir, exe)}`);
  if (args.platform !== 'win32') fs.chmodSync(exe, 0o755);
  fs.writeFileSync(marker, `${version}\n${file}\nsha256 ${actual}\n`);
  console.log(`Tor ready: ${path.relative(ROOT, exe)}`);
}

main().catch((err) => {
  console.error(`fetch-tor failed: ${err.message}`);
  process.exit(1);
});
