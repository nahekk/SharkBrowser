#!/usr/bin/env node
'use strict';
/*
 * Makes the Widevine VMP signatures for the macOS builds, on any computer.
 *
 * The signature covers only Electron's framework binary, which packaging doesn't change, so it is
 * made once per Electron version and CI reuses it: no castLabs account in GitHub is needed.
 *
 *   python -m pip install --upgrade castlabs-evs
 *   python -m castlabs_evs.account reauth
 *   npm run vmp:mac                   # then run the two "gh secret set" commands it prints
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist', 'vmp-mac');
const FRAMEWORK = 'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A';
const ELECTRON = path.dirname(require.resolve('electron/package.json'));
const { version } = require('electron/package.json');

function run(cmd, args) {
  const res = spawnSync(cmd, args, { stdio: 'inherit' });
  if (res.error || res.status !== 0) throw new Error(`${path.basename(cmd)} failed: ${res.error?.message || `exit code ${res.status}`}`);
}

function unzip(zip, dir, entries) {
  if (process.platform === 'linux') run('unzip', ['-q', '-o', zip, ...entries, '-d', dir]);
  // The full path on Windows: Git's GNU tar can't read zip files.
  else run(process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', zip, '-C', dir, ...entries]);
}

async function main() {
  const { downloadArtifact } = await import('@electron/get');
  const python = process.env.SHARK_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const done = [];
  for (const arch of ['arm64', 'x64']) {
    console.log(`Electron ${version} for macOS ${arch}`);
    const zip = await downloadArtifact({
      version,
      artifactName: 'electron',
      platform: 'darwin',
      arch,
      mirrorOptions: { mirror: 'https://github.com/castlabs/electron-releases/releases/download/' },
      checksums: require(path.join(ELECTRON, 'checksums.json')),
    });
    const dir = path.join(OUT, arch);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    unzip(zip, dir, ['Electron.app/Contents/Info.plist', `${FRAMEWORK}/Electron Framework`]);
    fs.mkdirSync(path.join(dir, FRAMEWORK, 'Resources'), { recursive: true });
    for (const action of ['sign-pkg', 'verify-pkg']) run(python, ['-m', 'castlabs_evs.vmp', '--no-ask', action, dir]);
    const file = path.join(OUT, `${arch}.txt`);
    fs.writeFileSync(file, fs.readFileSync(path.join(dir, FRAMEWORK, 'Resources', 'Electron Framework.sig')).toString('base64'));
    fs.rmSync(dir, { recursive: true, force: true });
    done.push([`SHARK_VMP_MAC_${arch.toUpperCase()}`, path.relative(ROOT, file).replace(/\\/g, '/')]);
  }
  console.log('\nSigned. Hand the signatures to the release workflow:');
  for (const [name, file] of done) console.log(`  gh secret set ${name} --body "$(cat ${file})"`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
