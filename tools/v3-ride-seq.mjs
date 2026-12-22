/**
 * Films and measures the ride on a held clock (v3 rider), one run per camera: cruise, left turn,
 * right turn and surge, or (`--take=breach`) a breach and its landing. Every frame it records the gap between each boot
 * sole and the drawn pad, the sole's slide over it, and the body's channels.
 *
 *   node tools/v3-ride-seq.mjs [--cam=beside,behind,game] [--prefix=before-] [--fps=60] [--take=bends|left|breach]
 *
 * Writes shots/seq/<prefix><take>-<cam>.png and shots/seq/<prefix><take>-<cam>.json.
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';

const arg = (n, d) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split('=')[1];
const cams = arg('cam', 'beside,behind,game').split(',');
const prefix = arg('prefix', '');
const fps = +arg('fps', 60);
const root = process.cwd();
const out = path.join(root, 'shots', 'seq');
fs.mkdirSync(out, { recursive: true });

/** [time, 'd'|'u', key] and the instants looked at. */
const TAKES = {
  bends: {
    keys: [[2, 'd', 'KeyA'], [5, 'u', 'KeyA'], [5, 'd', 'KeyD'], [8, 'u', 'KeyD'], [9, 'd', 'ShiftLeft'], [12, 'u', 'ShiftLeft']],
    at: [0.5, 1, 1.5, 2, 3, 3.5, 4.8, 5.4, 6, 7, 7.8, 9.2, 9.6, 10.4, 11.8, 12.4],
  },
  left: { keys: [[2, 'd', 'KeyA'], [3, 'u', 'KeyA']], at: [2, 2.2, 2.3, 2.4, 2.6, 3] },
  // On its own: the Waker does not breach near rock, and the bends end near some.
  breach: { keys: [[1, 'd', 'Space'], [1.1, 'u', 'Space']], at: [0.9, 1.8, 2.6, 3.2, 4, 5, 6, 7, 8, 8.4, 8.6, 8.8, 9, 9.3, 9.8, 10.5] },
};
const take = arg('take', 'bends');
const { keys: KEYS, at: AT } = TAKES[take];

const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--force_high_performance_gpu'] });
let bad = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) { bad++; console.log(`[error] ${m.text().slice(0, 300)}`); } });
  page.on('pageerror', (e) => { bad++; console.log(`[exception] ${e.message}`); });
  await page.addInitScript((step) => {
    const real = performance.now.bind(performance);
    const K = { held: false, t: 0, left: 0, step };
    window.__clock = K;
    performance.now = () => (K.held ? K.t : real());
    window.__hold = (on) => { K.t = real(); K.held = on; K.left = 0; };
    const tick = () => { if (K.held && K.left > 0) { K.left--; K.t += K.step; } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }, 1000 / fps);
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?debug=1`, { waitUntil: 'load', timeout: 240000 });
  await page.waitForFunction(() => !!window.__sandwake, null, { timeout: 240000 });
  await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });
  await page.evaluate(() => window.__sandwake.settings.set('quality', 'high'));
  await page.mouse.click(640, 360);
  await page.waitForTimeout(500);
  const sheet = await browser.newPage();
  const go = async (seconds) => {
    const n = Math.round(seconds * fps);
    if (n > 0) await page.evaluate((k) => { window.__clock.left = k; }, n);
    await page.waitForFunction(() => window.__clock.left === 0, null, { timeout: 400000, polling: 50 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  for (const cam of cams) {
    await page.evaluate(async (camName) => {
      window.__hold(false);
      const ctx = window.__sandwake;
      const { padPoint, BOOTS } = await import('/src/rideRig/footing.js');
      for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'Space', 'KeyE']) window.dispatchEvent(new KeyboardEvent('keyup', { code: c }));
      ctx.debug.calm?.();
      ctx.debug.ui?.clear?.();
      ctx.debug.teleport(-1350, -1800);
      ctx.debug.setTime(0.68);
      const S = ctx.systems;
      S.worm.remove();
      S.ride.machine.state.phase = 'foot';
      ctx.state.mode = 'foot';
      ctx.debug.mount();
      const s = S.worm.sim.state;
      s.vSet = 32;
      s.speed = 32;
      s.vigor = 100;
      S.camera.ride.zoom = 0;
      S.ride.machine.state.armed = true;
      const c0 = S.camera;
      c0.__o = c0.__o || c0.update;
      const V = ctx.camera.position.constructor;
      const a = new V();
      const n = new V();
      const p = new V();
      const inv = ctx.camera.matrixWorld.clone();
      window.__trace = [];
      const prev = {};
      c0.update = (dt, t) => {
        c0.__o.call(c0, dt, t);
        const w = ctx.state.worm;
        const f = w.saddleFwd;
        const l = Math.hypot(f.x, f.z) || 1;
        const fx = f.x / l;
        const fz = f.z / l;
        const q = ctx.state.player.position;
        if (window.__clock.held && w.present && window.__clock.t !== prev.t) {
          prev.t = window.__clock.t;
          const bones = S.player.rider.sockets;
          const root = S.player.rider.object3d ?? S.player.rider.group;
          const row = { v: w.speed, yr: w.yawRate, ph: w.phase };
          let pel = null;
          let chest = null;
          let head = null;
          root.traverse((o) => { if (o.isBone) { if (o.name === 'pelvis') pel = o; else if (o.name === 'chest') chest = o; else if (o.name === 'head') head = o; } });
          root.traverse((o) => {
            if (!o.isBone || !/^ankle[LR]$/.test(o.name)) return;
            const k = o.name[5];
            // The sole under the ankle, on the saddle's own axes.
            a.set(0, -0.08, 0).applyMatrix4(o.matrixWorld);
            const r = new V().crossVectors(f, w.saddleUp).normalize();
            p.subVectors(a, w.saddle);
            const x = p.dot(r);
            const z = -p.dot(f);
            padPoint(S.worm.sim.spine, x, z, p, n);
            row[`gap${k}`] = a.clone().sub(p).dot(n);
            row[`x${k}`] = x;
            row[`z${k}`] = z;
            const up = new V(0, 1, 0).transformDirection(o.matrixWorld);
            // The slide: how far the sole is from its own spot on the pad.
            const spot = BOOTS[k === 'L' ? -1 : 1];
            row[`slide${k}`] = a.distanceTo(padPoint(S.worm.sim.spine, spot.x, spot.z, p));
            row[`tilt${k}`] = Math.acos(Math.min(1, up.dot(n)));
          });
          const r = new V().crossVectors(f, w.saddleUp).normalize();
          for (const [name, o] of [['pel', pel], ['chest', chest], ['head', head]]) {
            if (!o) continue;
            o.getWorldPosition(a);
            padPoint(S.worm.sim.spine, 0, 0, p, n);
            a.sub(p);
            row[name] = [a.dot(r), a.dot(w.saddleUp), -a.dot(f)].map((x) => +x.toFixed(4));
            const up = new V(0, 1, 0).transformDirection(o.matrixWorld);
            row[`${name}Roll`] = +Math.atan2(up.dot(r), up.dot(w.saddleUp)).toFixed(4);
          }
          const fw = new V(0, 0, -1).transformDirection(root.matrixWorld);
          row.face = Math.acos(Math.max(-1, Math.min(1, fw.dot(f))));
          row.camY = ctx.camera.position.y;
          window.__trace.push(row);
        }
        if (camName !== 'game') {
          const [b, o, h] = camName === 'behind' ? [5.5, 1.4, 1.5] : [0.5, 5.5, 1.0];
          const x = q.x - fx * b - fz * o;
          const z = q.z - fz * b + fx * o;
          ctx.camera.position.set(x, Math.max(q.y + h, ctx.world.heightAt(x, z) + 0.5), z);
          ctx.camera.lookAt(q.x, q.y + 0.2, q.z);
          ctx.camera.fov = 34;
          ctx.camera.updateProjectionMatrix();
        }
        void inv;
      };
    }, cam);
    await page.waitForTimeout(2500);
    await page.evaluate(() => { window.__trace.length = 0; window.__hold(true); const s = window.__sandwake.systems.worm.sim.state; s.speed = 32; s.vigor = 100; });
    const marks = [...KEYS.map((k) => ({ t: k[0], k })), ...AT.map((t) => ({ t }))].sort((a, b) => a.t - b.t || (a.k ? 1 : -1));
    let now = 0;
    const shots = [];
    for (const m of marks) {
      await go(m.t - now);
      now = Math.max(now, m.t);
      // Pressed with the clock running: a press on a held frame is over before the Waker's next step.
      if (m.k) await page.evaluate((k) => { window.__sandwake.systems.worm.sim.state.vigor = 100; window.__clock.left += 2; window.dispatchEvent(new KeyboardEvent(k[1] === 'd' ? 'keydown' : 'keyup', { code: k[2] })); }, m.k);
      else {
        // The game's own view is cut to 320 x 180 px round him, at full size.
        const at = cam === 'game' ? await page.evaluate(() => { const c = window.__sandwake; const v = c.state.player.position.clone().project(c.camera); return [640 + 640 * v.x, 360 - 360 * v.y]; }) : null;
        const clip = at ? { x: Math.min(960, Math.max(0, at[0] - 160)), y: Math.min(540, Math.max(0, at[1] - 90)), width: 320, height: 180 } : undefined;
        const buf = await page.screenshot({ timeout: 180000, clip });
        const note = await page.evaluate(() => { const r = window.__trace.at(-1); return r ? `${r.ph} ${r.v.toFixed(0)}m/s gap L ${r.gapL?.toFixed(2)} R ${r.gapR?.toFixed(2)}` : ''; });
        shots.push({ t: m.t, b64: buf.toString('base64'), note });
      }
    }
    const trace = await page.evaluate(() => { window.__hold(false); return window.__trace; });
    fs.writeFileSync(path.join(out, `${prefix}${take}-${cam}.json`), JSON.stringify(trace));
    const g = trace.flatMap((r) => [r.gapL, r.gapR]).filter(Number.isFinite);
    console.log(`${cam}: ${trace.length} frames, sole gap ${Math.min(...g).toFixed(3)} .. ${Math.max(...g).toFixed(3)} m, slide off the boots' spots up to ${Math.max(...trace.map((r) => Math.max(r.slideL, r.slideR))).toFixed(3)} m, foot tilt off the pad up to ${Math.max(...trace.map((r) => Math.max(r.tiltL, r.tiltR))).toFixed(3)}, facing off the back up to ${Math.max(...trace.map((r) => r.face)).toFixed(2)} rad`);
    const cols = 6;
    const cw = 400;
    const crop = cam === 'game' ? 1 : 1.6;
    const ch = 225;
    await sheet.setViewportSize({ width: cols * cw, height: Math.ceil(shots.length / cols) * ch });
    await sheet.setContent(`<body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(${cols},${cw}px)">${shots.map((s) => `<div style="position:relative;width:${cw}px;height:${ch}px;overflow:hidden"><img style="width:${cw}px;transform:scale(${crop})" src="data:image/png;base64,${s.b64}"><span style="position:absolute;left:4px;top:2px;color:#fff;font:12px monospace;background:#000a">${s.t} ${s.note}</span></div>`).join('')}</body>`);
    await sheet.waitForTimeout(300);
    await sheet.screenshot({ path: path.join(out, `${prefix}${take}-${cam}.png`), timeout: 180000 });
  }
} finally {
  await browser.close();
  await server.close();
}
if (bad) process.exit(1);
