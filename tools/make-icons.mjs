#!/usr/bin/env node
/**
 * Genera le icone della PWA da un unico disegno SVG, renderizzandolo con Chromium.
 *
 *   node tools/make-icons.mjs
 *
 * Scrive in app/public/icons/: icon.svg, icon-192.png, icon-512.png,
 * icon-maskable-512.png, apple-touch-icon.png, favicon-32.png.
 * Il disegno sta dentro la "zona sicura" (80% centrale) richiesta dalle icone maschera di Android.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..', 'app');
const outDir = path.join(appDir, 'public', 'icons');
const require = createRequire(path.join(appDir, 'package.json'));
const { chromium } = require('playwright-core');

const BG = '#000000';
const ACCENT = '#FF6600';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" fill="${BG}"/>
  <g fill="none" stroke="${ACCENT}" stroke-width="28" stroke-linecap="round" stroke-linejoin="round">
    <rect x="106" y="106" width="300" height="300" rx="88"/>
    <path d="M190 190L322 322M322 190L190 322"/>
  </g>
</svg>
`;

const TARGETS = [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['icon-maskable-512.png', 512],
  ['apple-touch-icon.png', 180],
  ['favicon-32.png', 32],
];

await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'icon.svg'), SVG);

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome',
  args: ['--no-sandbox'],
});
try {
  const page = await browser.newPage();
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`;
  for (const [name, size] of TARGETS) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<body style="margin:0;background:${BG}"><img src="${dataUrl}" width="${size}" height="${size}" style="display:block"></body>`);
    await page.waitForFunction(() => document.images[0]?.complete);
    await page.screenshot({ path: path.join(outDir, name), clip: { x: 0, y: 0, width: size, height: size } });
    process.stdout.write(`${name}\n`);
  }
} finally {
  await browser.close();
}
