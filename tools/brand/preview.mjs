/**
 * Brand review sheet: renders the logo files at large and small sizes on the dark ground
 * into shots/brand/ for a visual check. Not part of the build.
 *   node tools/brand/preview.mjs
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, renderHtml } from './render.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const brand = path.join(root, 'public', 'brand');
const out = path.join(root, 'shots', 'brand');
await mkdir(out, { recursive: true });
const svg = async (f) => (await readFile(path.join(brand, f), 'utf8')).replace(/\swidth="[^"]*"\sheight="[^"]*"/, '');
const img = (s, w, h) => s.replace('<svg', `<svg width="${w}" height="${h}"`);

const browser = await launchBrowser();
try {
  const mark = await svg('logo-mark.svg');
  const word = await svg('wordmark.svg');
  const logo = await svg('logo.svg').catch(() => null);
  const sheet = `<div style="display:flex;flex-wrap:wrap;gap:40px;align-items:flex-end;padding:40px">
    ${img(mark, 480, 480)}
    <div style="display:flex;flex-direction:column;gap:24px;align-items:flex-start">${[96, 48, 32, 20].map((s) => img(mark, s, s)).join('')}</div>
  </div>`;
  await writeFile(path.join(out, 'mark-sheet.png'), await renderHtml(browser, sheet, { width: 1000, height: 600 }));
  const wsheet = `<div style="padding:40px;display:flex;flex-direction:column;gap:30px">${img(word, 830 * 1.4, 124 * 1.4)}${img(word, 415, 62)}${img(word, 200, 30)}${img(word, 100, 15)}</div>`;
  await writeFile(path.join(out, 'wordmark-sheet.png'), await renderHtml(browser, wsheet, { width: 1300, height: 520 }));
  if (logo) {
    const lsheet = `<div style="padding:40px;display:flex;gap:60px;align-items:center">${img(logo, 880, 330)}<div style="display:flex;flex-direction:column;gap:20px">${img(logo, 240, 90)}${img(logo, 120, 45)}</div></div>`;
    await writeFile(path.join(out, 'logo-sheet.png'), await renderHtml(browser, lsheet, { width: 1400, height: 420 }));
  }
  const card = await svg('social-card.svg').catch(() => null);
  if (card) {
    const t = `<div style="padding:30px;display:flex;gap:30px;align-items:flex-start;background:#26282b">${img(card, 600, 300)}<div style="display:flex;flex-direction:column;gap:20px">${img(card, 320, 160)}${img(card, 160, 80)}</div></div>`;
    await writeFile(path.join(out, 'social-card-thumbs.png'), await renderHtml(browser, t, { width: 1040, height: 360 }));
  }
  for (const f of ['favicon.svg', 'icon.svg']) {
    const s = await svg(f).catch(() => null);
    if (!s) continue;
    const row = `<div style="padding:30px;display:flex;gap:30px;align-items:flex-end;background:#3a3a3a">${[256, 64, 32, 16].map((n) => img(s, n, n)).join('')}</div><div style="padding:30px;display:flex;gap:30px;align-items:flex-end;background:#f1f1f1">${[64, 32, 16].map((n) => img(s, n, n)).join('')}</div>`;
    await writeFile(path.join(out, f.replace('.svg', '-sheet.png')), await renderHtml(browser, row, { width: 560, height: 470 }));
  }
} finally {
  await browser.close();
}
console.log('brand previews in shots/brand/');
