/**
 * Motion probe (v2-motion): drives the player system at a FIXED time step in one page load and
 * records the bones every step, so frames are consecutive and repeatable under any machine
 * load (the screenshot views are not). Optional contact sheets of chosen frames.
 *
 *   node tools/motion-probe.mjs <scenarios.json>     (from the repository root)
 *   node tools/motion-probe-report.mjs <name> [t0] [t1]
 *
 * A scenario: { name, x, z, quality?, hz? (60), yaw0? (camera yaw), slope? ("up" | "down": along
 * the gradient), flat? (true: heightAt, normalAt and the pavement are made flat, for clean
 * numbers; do not take sheets with it), surface? ("rock", "sand": overrides surfaceAt), stick?
 * (0..1 scales the move input), stickRamp? ([[t, len], ...], piecewise linear), keepStamina?,
 * events: [[t, "d" | "u", code]] or [t, "js", source] (run in the page with `ctx`, for a jump), frames?: [t...], cam? ("side" | "back" | "game"), end }.
 * Keys move him against the camera on screen: with cam "side" (from his right) forward is KeyD.
 * Writes shots/probe/m-<name>.json (rows of bone positions) and m-<name>.png (sheet).
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const root = process.cwd();
const here = path.join(root, 'shots', 'probe');
fs.mkdirSync(here, { recursive: true });
const imp = (p) => import(pathToFileURL(path.join(root, 'node_modules', p)).href);
const { createServer } = await imp('vite/dist/node/index.js');
const { chromium } = await imp('playwright-core/index.mjs');
const scenarios = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } });
await server.listen();
const port = server.httpServer.address().port;
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'] });
const msgs = [];
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !m.text().startsWith('Failed to load resource')) msgs.push(`[${m.type()}] ${m.text().slice(0, 240)}`); });
  page.on('pageerror', (e) => msgs.push(`[exception] ${e.message}`));
  await page.goto(`http://127.0.0.1:${port}/?debug=1`, { waitUntil: 'load', timeout: 180000 });
  await page.waitForFunction(() => !!window.__sandwake, null, { timeout: 180000 });
  await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });
  await page.mouse.click(800, 450);
  await page.waitForTimeout(600);
  const sheet = await browser.newPage();
  for (const sc of scenarios) {
    await page.evaluate((sc) => {
      const ctx = window.__sandwake;
      ctx.settings.set('quality', sc.quality || 'high');
      for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'Space', 'KeyC']) window.dispatchEvent(new KeyboardEvent('keyup', { code: c }));
      ctx.input.walk = false; ctx.debug.calm?.(); ctx.debug.ui?.clear?.();
      if (ctx.state.mode === 'title') ctx.state.mode = 'foot';
      const pl = ctx.systems.player; pl.__o = pl.__o || pl.update; pl.update = pl.__o;
      const cam = ctx.systems.camera; cam.__o = cam.__o || cam.update; cam.update = cam.__o;
      const W = ctx.world; W.__h = W.__h || W.heightAt; W.__n = W.__n || W.normalAt; W.__s = W.__s || W.surfaceAt; W.surfaceAt = sc.surface ? () => sc.surface : W.__s; W.heightAt = W.__h; W.normalAt = W.__n; const SC = ctx.systems.scatter; if (SC) { SC.__g = SC.__g || SC.groundAt; SC.groundAt = SC.__g; } if (sc.flat) { if (SC) SC.groundAt = () => undefined; const H = W.__h.call(W, sc.x, sc.z); W.heightAt = () => H; W.normalAt = (x, z, o) => { o = o || { x: 0, y: 1, z: 0 }; o.x = 0; o.y = 1; o.z = 0; return o; }; } ctx.debug.teleport(sc.x, sc.z);
      ctx.debug.setTime(sc.time ?? 0.66);
      ctx.state.player.velocity.set(0, 0, 0); ctx.state.player.onGround = true; ctx.state.player.stamina = 100;
      // Travel direction: flat = -Z; slope = along the gradient.
      let dx = 0, dz = -1; if (sc.yaw0 !== undefined) { dx = -Math.sin(sc.yaw0); dz = -Math.cos(sc.yaw0); }
      if (sc.slope) {
        const h = ctx.world.heightAt.bind(ctx.world);
        let gx = (h(sc.x + 3, sc.z) - h(sc.x - 3, sc.z)) / 6, gz = (h(sc.x, sc.z + 3) - h(sc.x, sc.z - 3)) / 6;
        const gl = Math.hypot(gx, gz) || 1; gx /= gl; gz /= gl;
        const s = sc.slope === 'up' ? 1 : -1; dx = gx * s; dz = gz * s;
        window.__grade = gl;
      }
      const yaw = Math.atan2(-dx, -dz);
      cam.yaw = yaw; cam.pitch = 0.1; ctx.state.player.yaw = yaw;
      window.__dir = { dx, dz };
    }, sc);
    await page.waitForTimeout(2500);
    await page.waitForFunction(() => { const t = window.__sandwake.systems.world.terrain; const f = t.farShadow?.state; return t.stats?.ready !== false && !(f?.near?.busy || f?.far?.busy); }, null, { timeout: 20000, polling: 100 }).catch(() => {});
    await page.evaluate((sc) => {
      const ctx = window.__sandwake;
      const rider = ctx.systems.player.rider;
      const g = rider.group; const B = {};
      g.traverse((o) => { if (o.isBone) B[o.name] = o; });
      const V = B.pelvis.position.clone();
      const pt = (bone, x, y, z) => { V.set(x, y, z).applyMatrix4(bone.matrixWorld); return [+V.x.toFixed(4), +V.y.toFixed(4), +V.z.toFixed(4)]; };
      const pl = ctx.systems.player; const cam = ctx.systems.camera;
      const D = window.__dir; const S = ctx.world.sunDir;
      // side vector (right of travel): travel (dx,dz) -> right = (-dz, dx)
      let sx = -D.dz, sz = D.dx;
      if (sc.cam !== 'game') cam.update = (dt, t) => {
        cam.__o.call(cam, dt, t);
        const p = ctx.state.player.position; const c = ctx.camera; let cx, cz, hgt = 1.1, look = 0.95, fov = 42;
        if (sc.cam === 'side') { cx = p.x + sx * 4.6; cz = p.z + sz * 4.6; }
        else if (sc.cam === 'back') { cx = p.x - D.dx * 5.5; cz = p.z - D.dz * 5.5; hgt = 1.9; look = 1; fov = 45; }
        else { cx = p.x - D.dx * 5 + sx * 3.4; cz = p.z - D.dz * 5 + sz * 3.4; hgt = 1.9; look = 1; fov = 45; }
        c.position.set(cx, Math.max(p.y + hgt, ctx.world.heightAt(cx, cz) + 0.4), cz); c.lookAt(p.x, p.y + look, p.z); c.fov = fov; c.updateProjectionMatrix();
      };
      pl.update = () => {}; window.__fixed = false;
      let T = 0; const dt = 1 / (sc.hz || 60); const rec = []; window.__rec = rec;
      window.__adv = (until) => {
        while (T < until - 1e-9) {
          let k = sc.stick ?? 1;
          if (sc.stickRamp) { const R = sc.stickRamp; let i = 0; while (i < R.length - 2 && T > R[i + 1][0]) i++; const u = Math.min(1, Math.max(0, (T - R[i][0]) / (R[i + 1][0] - R[i][0]))); k = R[i][1] + (R[i + 1][1] - R[i][1]) * u; }
          const mx0 = ctx.input.move.x, my0 = ctx.input.move.y; ctx.input.move.x *= k; ctx.input.move.y *= k;
          if (sc.keepStamina) ctx.state.player.stamina = 100;
          pl.__o.call(pl, dt, performance.now() / 1000);
          ctx.input.move.x = mx0; ctx.input.move.y = my0;
          T += dt;
          if (false) { const v = ctx.state.player.velocity; const l = Math.hypot(v.x, v.z); if (l > 0.5) { D.dx = v.x / l; D.dz = v.z / l; sx = -D.dz; sz = D.dx; if (S && S.x * sx + S.z * sz < 0) { sx = -sx; sz = -sz; } } window.__fixed = true; }
          g.updateMatrixWorld(true);
          const p = ctx.state.player; const F = rider.gait.feet.feet;
          const GP = rider.gait.params; const row = { r: +(GP.r ?? 0).toFixed(3), Phi: +rider.gait.feet.Phi.toFixed(4), K1: +GP.K1.toFixed(3), st: +GP.step.toFixed(3), be: +GP.beta.toFixed(3), vg: +GP.vg.toFixed(2), T: +T.toFixed(4), x: p.position.x, y: p.position.y, z: p.position.z, yaw: p.yaw, vx: p.velocity.x, vz: p.velocity.z, lean: rider.gait.lean, og: p.onGround, ps: rider.stats.pose, pt: rider.stats.total,
            pel: pt(B.pelvis, 0, 0, 0), head: pt(B.head, 0, 0.1, 0), chest: pt(B.chest, 0, 0.13, 0), wL: pt(B.wristL, 0, 0, 0), wR: pt(B.wristR, 0, 0, 0), elL: pt(B.elbowL, 0, 0, 0), elR: pt(B.elbowR, 0, 0, 0), shL: pt(B.shoulderL, 0, 0, 0), shR: pt(B.shoulderR, 0, 0, 0), f: {} };
          for (const s of [-1, 1]) {
            const a = s > 0 ? B.ankleR : B.ankleL, k = s > 0 ? B.kneeR : B.kneeL, h = s > 0 ? B.hipR : B.hipL;
            const heel = pt(a, 0, -0.08, 0.075), ball = pt(a, 0, -0.08, -0.14), toe = pt(a, 0, -0.08, -0.21);
            row.f[s] = { pl: !!F[s].planted, md: F[s].mode, ly: +(F[s].ly - p.position.y).toFixed(4), g0: +(F[s].gy0 - p.position.y).toFixed(4), g1: +(F[s].gy1 - p.position.y).toFixed(4), ty: +F[s].ay.toFixed(4), tx: +F[s].ax.toFixed(4), tz: +F[s].az.toFixed(4), sp: +F[s].sp.toFixed(3), w: +F[s].w.toFixed(3), pi: +F[s].pitch.toFixed(3), heel, ball, toe, an: pt(a, 0, 0, 0), kn: pt(k, 0, 0, 0), hip: pt(h, 0, 0, 0), gh: +ctx.world.heightAt(heel[0], heel[2]).toFixed(4), gb: +ctx.world.heightAt(ball[0], ball[2]).toFixed(4) };
          }
          rec.push(row);
        }
        return T;
      };
    }, sc);
    // Merge frame times and key events.
    const marks = [...(sc.events || []).map((e) => ({ T: e[0], ev: e })), ...(sc.frames || []).map((T, i) => ({ T, shot: i })), { T: sc.end ?? 0, stop: true }].sort((a, b) => a.T - b.T || (a.ev ? -1 : 1));
    const shots = [];
    for (const m of marks) {
      await page.evaluate((T) => window.__adv(T), m.T);
      if (m.ev && m.ev[1] === 'js') await page.evaluate((src) => new Function('ctx', src)(window.__sandwake), m.ev[2]);
      else if (m.ev) {
        await page.evaluate((e) => window.dispatchEvent(new KeyboardEvent(e[1] === 'd' ? 'keydown' : 'keyup', { code: e[2] })), m.ev);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      } else if (m.shot !== undefined) {
        await page.evaluate(() => window.__sandwake.debug.ui?.clear?.());
        await page.waitForTimeout(sc.cam === 'game' ? 700 : 250);
        const clip = sc.clip || (sc.cam === 'side' ? { x: 500, y: 190, width: 600, height: 560 } : sc.cam === 'game' ? { x: 400, y: 100, width: 800, height: 750 } : { x: 600, y: 200, width: 400, height: 520 });
        const buf = await page.screenshot({ clip, timeout: 180000 });
        shots.push({ T: m.T, b64: buf.toString('base64'), clip });
      }
    }
    const out = await page.evaluate(() => { const ctx = window.__sandwake; for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft']) window.dispatchEvent(new KeyboardEvent('keyup', { code: c })); return { rec: window.__rec, clamp: ctx.debug.motionClamp || null, surface: ctx.state.player.surface, grade: window.__grade || 0, dir: window.__dir, quality: ctx.settings.get('quality') }; });
    fs.writeFileSync(path.join(here, `m-${sc.name}.json`), JSON.stringify(out));
    console.log(`${sc.name}: ${out.rec.length} steps, surface ${out.surface}, grade ${out.grade.toFixed(3)}, clamp ${JSON.stringify(out.clamp)}`);
    if (shots.length) {
      const cols = sc.cols || 4; const cell = 400; const k = cell / shots[0].clip.width; const ch = Math.round(shots[0].clip.height * k);
      await sheet.setViewportSize({ width: cols * cell, height: Math.ceil(shots.length / cols) * ch });
      await sheet.setContent(`<body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(${cols},${cell}px)">` + shots.map((s) => `<div style="position:relative;width:${cell}px;height:${ch}px"><img style="width:${cell}px" src="data:image/png;base64,${s.b64}"><span style="position:absolute;left:4px;top:2px;color:#fff;font:14px monospace;background:#0008">${sc.name} T=${s.T}</span></div>`).join('') + '</body>');
      await sheet.waitForTimeout(300);
      await sheet.screenshot({ path: path.join(here, `m-${sc.name}.png`), timeout: 180000 });
    }
  }
} finally {
  await browser.close();
  await server.close();
}
console.log('page messages:', msgs.length);
for (const m of [...new Set(msgs)].slice(0, 20)) console.log(m);
