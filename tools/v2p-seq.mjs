/**
 * Frame sequences of the whole running game on a stepped clock (v2-play): the page's
 * `performance.now` only moves when this script lets it, 1/60 s a frame, so a fast move can be
 * looked at frame by frame under any machine load. Writes one contact sheet per scenario.
 *
 *   node tools/v2p-seq.mjs [name ...]
 *
 * A scenario: { name, x, z, time?, yaw?, setup (js, `ctx`), settle? s, keys?: [[t, 'd'|'u', code]],
 * at: [t...], cam?: 'game' | 'behind' | 'beside', cols?, report? (js, returns a value to print) }.
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';

const root = process.cwd();
const out = path.join(root, 'shots', 'seq');
fs.mkdirSync(out, { recursive: true });

const RIDE = "const S=ctx.systems;S.worm.remove();S.ride.machine.state.phase='foot';ctx.state.mode='foot';ctx.debug.mount();const s=S.worm.sim.state;s.vSet=8;s.speed=8;s.vigor=100;S.camera.ride.zoom=0;S.ride.machine.state.armed=true;";
const T = [0.1, 0.3, 0.45, 0.6, 0.8, 1.0, 1.2, 1.4, 1.55, 1.7, 2.0, 2.8];
const dis = (name, key, cam, extra = {}) => ({
  name, x: -1350, z: -1800, time: 0.68, setup: RIDE, settle: 3, cam, at: T, cols: 4,
  keys: [...(key ? [[0, 'd', key]] : []), [0, 'd', 'KeyE'], [0.1, 'u', 'KeyE'], ...(key ? [[0.5, 'u', key]] : [])],
  report: 'const p=ctx.state.player,c=ctx.camera;return {side:ctx.state.ride.dismount.side,mode:ctx.state.mode,cam:+c.position.distanceTo(p.position).toFixed(1)}',
  ...extra,
});
const SCENARIOS = [
  dis('dis-right-game', 'KeyD', 'game'),
  dis('dis-left-game', 'KeyA', 'game'),
  dis('dis-right-close', 'KeyD', 'behind'),
  dis('dis-left-close', 'KeyA', 'behind'),
  dis('dis-right-beside', 'KeyD', 'beside'),
  dis('dis-none-game', null, 'game'),
];

const names = process.argv.slice(2);
const list = names.length ? SCENARIOS.filter((s) => names.includes(s.name)) : SCENARIOS;
const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'] });
let bad = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !m.text().startsWith('Failed to load resource')) { if (m.type() === 'error') bad++; console.log(`[${m.type()}] ${m.text().slice(0, 300)}`); } });
  page.on('pageerror', (e) => { bad++; console.log(`[exception] ${e.message}`); });
  await page.addInitScript(() => {
    const real = performance.now.bind(performance);
    const K = { held: false, t: 0, left: 0, step: 1000 / 60 };
    window.__clock = K;
    performance.now = () => (K.held ? K.t : real());
    window.__hold = (on) => { K.t = real(); K.held = on; K.left = 0; };
    const tick = () => { if (K.held && K.left > 0) { K.left--; K.t += K.step; } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?debug=1`, { waitUntil: 'load', timeout: 240000 });
  await page.waitForFunction(() => !!window.__sandwake, null, { timeout: 240000 });
  await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });
  await page.evaluate(() => window.__sandwake.settings.set('quality', 'high'));
  await page.mouse.click(640, 360);
  await page.waitForTimeout(500);
  const sheet = await browser.newPage();
  const go = async (seconds) => {
    const n = Math.round(seconds * 60);
    if (n > 0) await page.evaluate((k) => { window.__clock.left = k; }, n);
    await page.waitForFunction(() => window.__clock.left === 0, null, { timeout: 240000, polling: 50 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  for (const sc of list) {
    await page.evaluate((s) => {
      window.__hold(false);
      const ctx = window.__sandwake;
      for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'Space', 'KeyE', 'KeyF']) window.dispatchEvent(new KeyboardEvent('keyup', { code: c }));
      ctx.debug.calm?.();
      ctx.debug.ui?.clear?.();
      ctx.debug.teleport(s.x, s.z);
      ctx.debug.setTime(s.time ?? 0.66);
      const cam = ctx.systems.camera;
      cam.__o = cam.__o || cam.update;
      cam.update = cam.__o;
      if (s.yaw !== undefined) cam.yaw = s.yaw;
      new Function('ctx', s.setup)(ctx);
      if (s.cam === 'behind' || s.cam === 'beside') {
        // A close camera that keeps its bearing to the Waker's heading.
        cam.update = (dt, t) => {
          cam.__o.call(cam, dt, t);
          const p = ctx.state.player.position;
          const w = ctx.state.worm;
          const f = w.saddleFwd;
          const l = Math.hypot(f.x, f.z) || 1;
          const fx = f.x / l;
          const fz = f.z / l;
          const sd = ctx.state.ride.dismount?.side ?? 1;
          const rx = -fz * sd;
          const rz = fx * sd;
          const c = ctx.camera;
          const [b, o, h] = s.cam === 'behind' ? [4.2, 1.6, 1.6] : [1, 5, 1.2];
          const x = p.x - fx * b + rx * o;
          const z = p.z - fz * b + rz * o;
          c.position.set(x, Math.max(p.y + h, ctx.world.heightAt(x, z) + 0.5), z);
          c.lookAt(p.x, p.y + 0.7, p.z);
          c.fov = 48;
          c.updateProjectionMatrix();
        };
      }
    }, sc);
    await page.waitForTimeout(3000);
    await page.waitForFunction(() => { const t = window.__sandwake.systems.world.terrain; const f = t.farShadow?.state; return t.stats?.ready !== false && !(f?.near?.busy || f?.far?.busy); }, null, { timeout: 30000, polling: 100 }).catch(() => {});
    await page.evaluate(() => window.__hold(true));
    await go(sc.settle ?? 0);
    const marks = [...(sc.keys ?? []).map((k) => ({ t: k[0], k })), ...sc.at.map((t) => ({ t, shot: true }))].sort((a, b) => a.t - b.t || (a.k ? -1 : 1));
    let now = 0;
    const shots = [];
    for (const m of marks) {
      await go(m.t - now);
      now = Math.max(now, m.t);
      if (m.k) await page.evaluate((k) => { window.dispatchEvent(new KeyboardEvent(k[1] === 'd' ? 'keydown' : 'keyup', { code: k[2] })); }, m.k);
      else {
        const buf = await page.screenshot({ timeout: 180000 });
        const note = sc.report ? await page.evaluate((src) => JSON.stringify(new Function('ctx', src)(window.__sandwake)), sc.report) : '';
        shots.push({ t: m.t, b64: buf.toString('base64'), note });
      }
    }
    await page.evaluate(() => window.__hold(false));
    const cols = sc.cols ?? 4;
    const cw = 480;
    const ch = 270;
    await sheet.setViewportSize({ width: cols * cw, height: Math.ceil(shots.length / cols) * ch });
    await sheet.setContent(`<body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(${cols},${cw}px)">${shots.map((s) => `<div style="position:relative;width:${cw}px;height:${ch}px"><img style="width:${cw}px" src="data:image/png;base64,${s.b64}"><span style="position:absolute;left:4px;top:2px;color:#fff;font:13px monospace;background:#000a">${s.t} ${s.note}</span></div>`).join('')}</body>`);
    await sheet.waitForTimeout(300);
    await sheet.screenshot({ path: path.join(out, `${sc.name}.png`), timeout: 180000 });
    console.log(`${sc.name}: ${shots.length} frames, ${shots.at(-1).note}`);
  }
} finally {
  await browser.close();
  await server.close();
}
if (bad) process.exit(1);
