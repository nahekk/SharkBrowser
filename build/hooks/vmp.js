'use strict';
/*
 * castLabs VMP (Verified Media Path) signing of the packaged app. Widevine
 * license servers that require VMP (Netflix, Disney+, Prime Video, ...) only
 * serve signed browsers; without it Widevine still works with servers that
 * don't check (test servers, many smaller services).
 *
 * Needs the castLabs EVS tool and a (free) EVS account:
 *   python -m pip install --upgrade castlabs-evs
 *   python -m castlabs_evs.account reauth      (interactive; tokens expire monthly)
 *
 * A macOS signature only depends on Electron's own framework binary, so it can be made
 * once per Electron version on any computer (npm run vmp:mac) and handed to CI:
 *   SHARK_VMP_MAC_ARM64, SHARK_VMP_MAC_X64   signature, base64
 * Then no EVS account is needed for the build, only castlabs-evs to verify the result.
 *
 * Order matters: the signature covers the final executable, so nothing may
 * change it afterwards.
 *  - macOS: before code signing (afterPack).
 *  - Windows: afterSign. electron-builder writes the icon and version info into
 *    the .exe after afterPack (and code signs it, when configured), and runs
 *    afterSign on every Windows build, signed or not. Only with
 *    signAndEditExecutable: false does it skip both, and then afterPack is last.
 *
 * SHARK_VMP=skip      build without a VMP signature
 * SHARK_VMP=require   fail the build if signing fails (default for `npm run release`)
 * SHARK_PYTHON        python executable to use
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Arch } = require('electron-builder');

const tag = '[vmp]';

function pythons() {
  if (process.env.SHARK_PYTHON) return [process.env.SHARK_PYTHON];
  return process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
}

/** Runs `python -m castlabs_evs.vmp ...`. Returns true/false, or null if no python was found. */
function evs(args) {
  const interactive = Boolean(process.stdin.isTTY) && !process.env.CI;
  for (const py of pythons()) {
    const res = spawnSync(py, ['-m', 'castlabs_evs.vmp', ...(interactive ? [] : ['--no-ask']), ...args], { stdio: 'inherit' });
    if (res.error?.code === 'ENOENT') continue;
    return res.status === 0;
  }
  return null;
}

/** Whether electron-builder still edits (and runs afterSign for) the Windows executable after afterPack. */
function windowsEditsExe(context) {
  const win = context.packager.platformSpecificBuildOptions || {};
  return win.signAndEditExecutable !== false;
}

function mode() {
  const value = (process.env.SHARK_VMP || '').toLowerCase();
  if (['skip', 'require', 'warn'].includes(value)) return value;
  return process.env.npm_lifecycle_event === 'release' ? 'require' : 'warn';
}

/** Puts a ready-made macOS signature next to the framework it belongs to. Returns false if there is none. */
function placeMacSignature(context) {
  const name = `SHARK_VMP_MAC_${Arch[context.arch].toUpperCase()}`;
  const value = (process.env[name] || '').trim();
  if (!value) return false;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const resources = path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Resources');
  fs.writeFileSync(path.join(resources, 'Electron Framework.sig'), Buffer.from(value, 'base64'));
  console.log(`${tag} using the signature from ${name}`);
  return true;
}

async function sign(context, phase) {
  const platform = context.electronPlatformName;
  if (platform !== 'win32' && platform !== 'darwin') return; // no VMP for Widevine on Linux
  if (platform === 'darwin' && phase !== 'afterPack') return;
  if (platform === 'win32' && (phase === 'afterSign') !== windowsEditsExe(context)) return;

  const how = mode();
  if (how === 'skip') {
    console.warn(`${tag} skipped (SHARK_VMP=skip): Widevine will be refused by servers that require VMP`);
    return;
  }
  const dir = context.appOutDir;
  console.log(`${tag} signing ${dir}`);
  const ready = platform === 'darwin' && placeMacSignature(context);
  const signed = ready || evs(['sign-pkg', dir]);
  const verified = signed ? evs(['verify-pkg', dir]) : false;
  if (signed && verified) {
    console.log(`${tag} signed and verified`);
    return;
  }
  let why = 'castlabs_evs failed: is it installed (python -m pip install castlabs-evs) and are you signed in (python -m castlabs_evs.account reauth)?';
  if (signed === null || verified === null) why = 'python was not found (set SHARK_PYTHON)';
  else if (ready) why = 'castlabs_evs is missing, or the ready-made signature is for another Electron version (make new ones: npm run vmp:mac)';
  if (how === 'require') throw new Error(`${tag} VMP signing failed: ${why}`);
  console.warn(`${tag} NOT signed: ${why}\n${tag} The build works, but Widevine services that require VMP (Netflix, Disney+, ...) will refuse it.`);
}

module.exports = { sign };
