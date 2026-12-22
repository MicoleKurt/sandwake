/**
 * Builds the raster brand files from the hand-written SVGs in public/brand/ and copies the
 * favicon to public/favicon.svg. Uses the locally installed Chrome or Edge through
 * playwright-core (already a dev dependency), like tools/shots.mjs. The PNGs are committed.
 *
 *   node tools/brand/build.mjs
 *
 * The link-preview card is made from an in-game picture instead: node tools/brand/card.mjs
 */
import { copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, renderSvgFile, pngSize } from './render.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const brand = path.join(root, 'public', 'brand');

/** [output png, source svg, size (square) or {width,height}, transparent background] */
export const RASTERS = [
  ['favicon-16.png', 'favicon.svg', 16, true],
  ['favicon-32.png', 'favicon.svg', 32, true],
  ['icon-192.png', 'icon-any.svg', 192, true],
  ['icon-512.png', 'icon-any.svg', 512, true],
  ['apple-touch-icon.png', 'icon.svg', 180, false],
  ['icon-maskable-512.png', 'icon.svg', 512, false],
];

const browser = await launchBrowser();
try {
  for (const [out, src, size, transparent] of RASTERS) {
    const { width, height } = typeof size === 'number' ? { width: size, height: size } : size;
    const png = await renderSvgFile(browser, path.join(brand, src), { width, height, transparent });
    const got = pngSize(png);
    if (!got || got.width !== width || got.height !== height) throw new Error(`${out}: rendered ${JSON.stringify(got)}, wanted ${width}x${height}`);
    await writeFile(path.join(brand, out), png);
    console.log(`public/brand/${out}  ${width}x${height}  ${(png.length / 1024).toFixed(1)} kB`);
  }
} finally {
  await browser.close();
}
await copyFile(path.join(brand, 'favicon.svg'), path.join(root, 'public', 'favicon.svg'));
console.log('public/favicon.svg  copied from public/brand/favicon.svg');
