/**
 * Face lab: renders the Caller's head alone (tools/face-lab/) to ./shots/<name>.png in seconds.
 *   node tools/face-lab.mjs <name> [mode=clay] [views=front,r34,prof] [hair=1] [level=0] [w=560] ...
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as createHttp } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVE = process.argv[2] === '--serve'; // stays up: GET http://127.0.0.1:5599/<name>?<args>
const [name, ...args] = process.argv.slice(2);
await mkdir(path.join(root, 'shots'), { recursive: true });
const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false } });
await server.listen();
let browser;
for (const channel of ['chrome', 'msedge']) {
  browser = await chromium.launch({ channel, headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', ...(process.argv.includes('--rtx') ? ['--force_high_performance_gpu'] : [])] }).catch(() => null);
  if (browser) break;
}

async function shoot(file, query) {
  const log = [];
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    page.on('console', (m) => !m.text().includes('vite') && !m.text().includes('404') && log.push(`[${m.type()}] ${m.text()}`.slice(0, 1500)));
    page.on('pageerror', (e) => log.push(`[exception] ${e.message}`));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tools/face-lab/index.html?${query}`, { timeout: 180000 });
    await page.waitForFunction(() => window.__done, null, { timeout: 240000 });
    const url = await page.evaluate(() => document.querySelector('body > canvas').toDataURL('image/png'));
    await writeFile(path.join(root, 'shots', `${file}.png`), Buffer.from(url.split(',')[1], 'base64'));
  } catch (e) {
    log.push(String(e));
  } finally {
    await page.close();
  }
  return log.join('\n');
}

if (SERVE) {
  createHttp(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.length < 3 || u.pathname.includes('.')) return res.end('ok\n');
    res.end(`${await shoot(u.pathname.slice(1), u.search.slice(1))}\n`);
  }).listen(Number(process.env.LAB_PORT ?? 5599), '127.0.0.1');
} else {
  console.log(await shoot(name, args.join('&')));
  await browser.close();
  await server.close();
}
