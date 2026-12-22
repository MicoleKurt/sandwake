/**
 * Title-screen captures after the loader hands over, to check the brand lockup on the title.
 *   node tools/brand/shoot-title.mjs   writes shots/loading/title-<view>.png
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const outDir = path.join(root, 'shots', 'loading');
const VIEWS = [
  { name: 'desktop', width: 1600, height: 900 },
  { name: 'phone', width: 390, height: 844, scale: 2, touch: true },
  { name: 'small', width: 360, height: 640, scale: 2, touch: true },
];

async function launch() {
  const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'];
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel, headless: true, args });
    } catch {
      /* next */
    }
  }
  throw new Error('Neither Chrome nor Edge could be launched.');
}

await mkdir(outDir, { recursive: true });
const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
await server.listen();
const url = server.resolvedUrls.local[0];
const browser = await launch();
try {
  for (const v of VIEWS) {
    const ctx = await browser.newContext({
      viewport: { width: v.width, height: v.height },
      deviceScaleFactor: v.scale ?? 1,
      hasTouch: !!v.touch,
      isMobile: !!v.touch && v.width < 768,
    });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#title.ready', { timeout: 300000 });
    await page.waitForFunction(() => window.__sandwakeLoad?.state === 'done', null, { timeout: 120000 }).catch(() => {});
    await page.waitForTimeout(2500);
    const info = await page.evaluate(() => ({
      logos: [...document.querySelectorAll('#title .brand svg')].map((s) => ({ cls: s.getAttribute('class'), shown: getComputedStyle(s).display !== 'none', w: s.getBoundingClientRect().width })),
    }));
    console.log(v.name, JSON.stringify(info));
    await page.screenshot({ path: path.join(outDir, `title-${v.name}.png`) });
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}
