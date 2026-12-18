'use strict';
/*
 * Whether Shark draws with the graphics card. Without it (hardware acceleration turned off in
 * Settings, or a GPU Chromium can't use) the processor composites every frame, and big animated,
 * blurred surfaces make the whole window stutter. The pages then switch to a lighter look
 * (data-render="software" in appearance.js).
 *
 * Until the GPU process reports in, Chromium answers "software" for everything, so with
 * acceleration on Shark assumes the GPU works and only switches when a report says otherwise
 * (for example after the GPU process crashed for good and Chromium fell back to software).
 */
const { app } = require('electron');

let acceleratedAtLaunch = true; // the setting only takes effect after a restart
let gpuWorks = true;

function compositingOnGpu() {
  try {
    const status = String(app.getGPUFeatureStatus()?.gpu_compositing || '');
    // 'enabled', 'enabled_on', 'enabled_force'... vs 'disabled_software', 'unavailable_software'...
    return !status || status.startsWith('enabled');
  } catch {
    return true;
  }
}

function init(accelerated) {
  acceleratedAtLaunch = Boolean(accelerated);
  if (!acceleratedAtLaunch) return;
  app.on('gpu-info-update', () => {
    const works = compositingOnGpu();
    if (works === gpuWorks) return;
    gpuWorks = works;
    const settings = require('./settings');
    require('./bus').toAll('settings:changed', settings.getPublic(), 'appearance.render');
  });
}

function softwareRendering() {
  return !acceleratedAtLaunch || !gpuWorks;
}

module.exports = { init, softwareRendering };
