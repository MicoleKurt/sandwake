/**
 * Shared helpers for the brand tools: launch the locally installed Chrome (or Edge) the same
 * way tools/shots.mjs does, and render an SVG or an HTML snippet to a PNG of an exact size.
 * No new dependency: playwright-core is already a dev dependency.
 */
import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';

export async function launchBrowser() {
  // Grayscale text antialiasing: LCD subpixel colour fringes would be baked into the PNGs.
  const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--disable-lcd-text'];
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel, headless: true, args });
    } catch {
      /* try the next installed browser */
    }
  }
  throw new Error('Neither Chrome nor Edge could be launched to render the brand files.');
}

/**
 * Render HTML into a page of width x height CSS pixels and return the PNG bytes.
 * @param {import('playwright-core').Browser} browser
 * @param {string} body  HTML placed in <body>
 * @param {{width:number,height:number,scale?:number,transparent?:boolean,background?:string}} o
 */
export async function renderHtml(browser, body, { width, height, scale = 1, transparent = false, background = '#0e0a07' }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  try {
    const bg = transparent ? 'transparent' : background;
    await page.setContent(
      `<!doctype html><html><head><style>html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:${bg}}svg{display:block}</style></head><body>${body}</body></html>`,
    );
    await page.evaluate(() => document.fonts.ready);
    return await page.screenshot({ omitBackground: transparent, clip: { x: 0, y: 0, width, height } });
  } finally {
    await page.close();
  }
}

/** Render an SVG file so it fills width x height exactly. */
export async function renderSvgFile(browser, file, opts) {
  let svg = await readFile(file, 'utf8');
  svg = svg.replace(/<svg\b([^>]*?)\swidth="[^"]*"/, '<svg$1').replace(/<svg\b([^>]*?)\sheight="[^"]*"/, '<svg$1');
  svg = svg.replace('<svg', `<svg width="${opts.width}" height="${opts.height}"`);
  return renderHtml(browser, svg, opts);
}

/** Width and height from a PNG header (IHDR). */
export function pngSize(buf) {
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}
