/**
 * Renders public/brand/social-card.png (1280x640), the picture link previews show: the README's
 * in-game cover with the logo over it. Run it after docs/screenshots/hero.png changes:
 *
 *   node tools/brand/card.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './render.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const hero = (await readFile(path.join(root, 'docs/screenshots/hero.png'))).toString('base64');
const mark = (await readFile(path.join(root, 'public/brand/wordmark.svg'), 'utf8')).replace(/^<\?xml[^>]*>/, '');
const html = `<!doctype html><style>
*{margin:0;box-sizing:border-box}body{width:1280px;height:640px;overflow:hidden;position:relative;background:#120c07}
img{position:absolute;left:0;top:0;width:1280px;height:640px}
.v{position:absolute;inset:0;background:linear-gradient(48deg,rgba(14,9,5,.9) 4%,rgba(14,9,5,.55) 26%,rgba(14,9,5,0) 48%)}
.w{position:absolute;left:52px;bottom:78px}.w svg{display:block;width:500px;height:auto}
p{position:absolute;left:56px;bottom:36px;font:400 23px "Segoe UI",Helvetica,Arial,sans-serif;letter-spacing:.06em;color:#eadcc4}
</style><img src="data:image/png;base64,${hero}"><div class="v"></div><div class="w">${mark}</div><p>Call the Waker. Ride the Vael Erg.</p>`;
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });
  await writeFile(path.join(root, 'public/brand/social-card.png'), await page.screenshot());
} finally {
  await browser.close();
}
