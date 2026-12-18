#!/usr/bin/env node
/*
 * Renders assets/logo.svg into the PNG icons electron-builder needs.
 * electron-builder turns build/icon.png into .ico / .icns on its own.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');

const root = path.resolve(__dirname, '..');
const svg = fs.readFileSync(path.join(root, 'assets', 'logo.svg'), 'utf8');

function render(size, outFile) {
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: size } });
  const png = resvg.render().asPng();
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, png);
  console.log(`  ${path.relative(root, outFile)} (${size}x${size})`);
}

console.log('Rendering Shark icons:');
render(1024, path.join(root, 'build', 'icon.png'));
for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
  render(size, path.join(root, 'build', 'icons', `${size}x${size}.png`));
}
render(256, path.join(root, 'src', 'renderer', 'assets', 'icon.png'));
fs.copyFileSync(path.join(root, 'assets', 'logo.svg'), path.join(root, 'src', 'renderer', 'assets', 'logo.svg'));
console.log('Done.');
