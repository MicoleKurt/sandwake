/**
 * The ground at a saved spot, built while the loading screen is up (docs/specs/loading.md L10,
 * L11): which tiles (world/terrainTiles.js), how the terrain keeps them (world/terrain.js) and
 * how the loading screen counts and waits for them (core/preload.js).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { QUALITY_PRESETS } from '../src/core/quality.js';
import { selectTiles, pinnedTiles, overlaps, PIN_LIMIT, PIN_RADIUS } from '../src/world/terrainTiles.js';
import { vistaPose } from '../src/ui/menus.js';

// The terrain system with tiny tiles and no GPU: only the streaming logic is real.
const built = [];
vi.mock('../src/world/terrain.worker.js', () => ({
  tileVertexCount: () => 4,
  detailSize: () => 2,
  buildTileIndices: () => new Uint16Array(6),
  tileTransfer: () => [],
  buildTileData: (x0, z0, size) => {
    built.push(`${x0},${z0},${size}`);
    return { buffers: tiny(), minY: 0, maxY: 1 };
  },
}));
vi.mock('../src/world/textures.js', async (original) => ({ ...(await original()), getTerrainTextures: () => new Proxy({}, { get: () => ({ anisotropy: 0 }) }) }));
vi.mock('../src/world/terrainShadow.js', async (original) => ({ ...(await original()), createTerrainShadow: () => ({ uniforms: {}, state: {}, update() {}, setQuality() {}, dispose() {} }) }));
vi.mock('../src/world/sandMaterial.js', () => ({
  createSandMaterial: () => ({
    createTileMaterial: () => new THREE.MeshBasicMaterial(),
    releaseTileMaterial: (m) => m.dispose(),
    castDir: { value: new THREE.Vector3(0, 1, 0) },
    uniforms: { uDew: { value: 0 } },
    update() {},
    setQuality() {},
    dispose() {},
  }),
}));

const tiny = () => ({ pos: new Float32Array(12), nor: new Float32Array(12), surf: new Uint8Array(16), misc: new Uint8Array(16), look: new Uint8Array(16), look2: new Uint8Array(16), detail: new Uint16Array(16), index: new Uint16Array(6) });
const DT = 0.05;

/** The title camera's place (ui/menus.js), and where it stands above its ground. */
function vista() {
  const eye = { x: 0, y: 0, z: 0 };
  vistaPose({ x: 180, y: 0, z: -260 }, 0, 0.008, () => 0, eye, { x: 0, y: 0, z: 0 });
  return eye;
}
const select = (eye, q) => {
  const out = [];
  selectTiles(eye, q, (key, level, x0, z0, size, d) => out.push({ key, level, x0, z0, size, d }));
  return out;
};
const SPOTS = [[31, 3829], [-4083, 382], [2600, -2900], [5200, 5100], [300, -200], [-900, 1200]];

describe('which tiles are built for a saved spot', () => {
  it('every tile near the spot, and all that lies on a wide tile covering it', () => {
    for (const name of Object.keys(PIN_LIMIT)) {
      const q = QUALITY_PRESETS[name];
      const present = select(vista(), q);
      for (const [x, z] of SPOTS) {
        const whole = select({ x, z }, q);
        const pins = pinnedTiles({ x, z }, present, q, Infinity);
        const keys = new Set(pins.map((t) => t.key));
        for (const t of whole) if (t.d <= PIN_RADIUS) expect(keys.has(t.key)).toBe(true);
        const wanted = new Set(whole.map((t) => t.key));
        for (const c of present) {
          if (wanted.has(c.key) || Math.hypot(Math.max(c.x0 - x, 0, x - c.x0 - c.size), Math.max(c.z0 - z, 0, z - c.z0 - c.size)) > PIN_RADIUS) continue;
          for (const t of whole) if (overlaps(c, t)) expect(keys.has(t.key)).toBe(true);
        }
      }
    }
  });

  it('stays inside the limit of each preset, which is below what the full view builds, nearest first', () => {
    for (const name of Object.keys(PIN_LIMIT)) {
      const q = QUALITY_PRESETS[name];
      const present = select(vista(), q);
      for (const [x, z] of SPOTS) {
        const pins = pinnedTiles({ x, z }, present, q, PIN_LIMIT[name]);
        expect(pins.length).toBeGreaterThan(50);
        expect(pins.length).toBeLessThanOrEqual(PIN_LIMIT[name]);
        expect(PIN_LIMIT[name]).toBeLessThan(select({ x, z }, q).length);
        for (let i = 1; i < pins.length; i++) expect(pins[i].d).toBeGreaterThanOrEqual(pins[i - 1].d);
        expect(pins[0].d).toBe(0);
      }
    }
  });
});

describe('the terrain keeps them', () => {
  /** @type {any[]} */
  let workers;
  const RealWorker = globalThis.Worker;
  beforeEach(() => {
    workers = [];
    built.length = 0;
    globalThis.Worker = /** @type {any} */ (
      class {
        constructor() {
          this.jobs = [];
          this.dead = false;
          workers.push(this);
        }
        postMessage(m) {
          this.jobs.push(m);
          sent.push(`${m.x0},${m.z0},${m.size}`);
        }
        terminate() {
          this.dead = true;
        }
      }
    );
    sent.length = 0;
  });
  afterEach(() => {
    globalThis.Worker = RealWorker;
    vi.restoreAllMocks();
  });
  /** Every tile asked of a worker, in order. */
  const sent = [];
  const name = (t) => `${t.x0},${t.z0},${t.size}`;

  async function make(preset = 'low') {
    const { createTerrainSystem } = await import('../src/world/terrain.js');
    const handlers = {};
    const v = vista();
    const ctx = {
      scene: new THREE.Scene(),
      camera: { position: new THREE.Vector3(v.x, v.y, v.z) },
      renderer: { capabilities: { getMaxAnisotropy: () => 1 } },
      quality: { name: preset, ...QUALITY_PRESETS[preset] },
      events: {
        on: (n, f) => {
          (handlers[n] ??= []).push(f);
          return () => {};
        },
      },
      world: { sunDir: new THREE.Vector3(0, 1, 0), wind: {}, time: { t: 0.4 } },
      state: { mode: 'title', player: { position: new THREE.Vector3() } },
    };
    ctx.camera.position.y = (await import('../src/world/heightfield.js')).heightAt(v.x, v.z) + 10; // no height lift: `select` above has none
    ctx.handlers = handlers;
    const terrain = createTerrainSystem(ctx);
    const group = ctx.scene.getObjectByName('terrain');
    const answer = () => {
      for (const w of workers) for (const m of w.jobs.splice(0)) w.onmessage({ data: { id: m.id, buffers: tiny(), minY: 0, maxY: 1 } });
    };
    const frame = (answering = true) => {
      terrain.update(DT, 0);
      if (answering) answer();
    };
    const until = (f, max = 2000) => {
      let i = 0;
      while (!f() && i++ < max) frame();
      expect(f()).toBe(true);
      for (let k = 0; k < 8; k++) frame();
    };
    const shown = () => group.children.filter((m) => m.visible).map((m) => `${m.position.x},${m.position.z},${m.geometry.boundingBox.max.x}`);
    const jump = (x, z) => {
      for (const f of handlers['game:start']) f({});
      ctx.camera.position.set(x, 0, z);
    };
    return { ctx, terrain, group, frame, until, shown, jump };
  }
  const SPOT = { x: 31, z: 3829 };

  it('after the title view, hidden, without touching it', async () => {
    const { ctx, terrain, group, frame, until, shown } = await make();
    const title = select(ctx.camera.position, ctx.quality).map(name).sort();
    expect(terrain.pin(SPOT)).toBe(true);
    until(() => terrain.stats.ready);
    expect(sent.slice(0, title.length).sort()).toEqual(title); // the title's tiles first
    until(() => terrain.stats.pinned > 0 && terrain.stats.pinnedReady === terrain.stats.pinned);
    expect(terrain.stats).toMatchObject({ ready: true, pending: 0, tiles: title.length });
    expect(terrain.stats.pinned).toBeLessThanOrEqual(PIN_LIMIT.low);
    expect(shown().sort()).toEqual(title);
    expect(new Set(sent).size).toBe(sent.length); // nothing built twice, so nothing was evicted
    // The camera of the title moves on: the saved ground stays.
    const n = group.children.length;
    ctx.camera.position.x += 20;
    for (let i = 0; i < 20; i++) frame();
    expect(terrain.stats.pinnedReady).toBe(terrain.stats.pinned);
    expect(group.children.length).toBeLessThanOrEqual(n + 30);
    expect(group.children.filter((m) => m.userData.ahead).every((m) => !m.visible)).toBe(true);
    terrain.dispose();
  });

  /** Points round the camera with no visible tile over them, out to 2.5 km. */
  function bare(group, cam) {
    const seen = group.children.filter((m) => m.visible).map((m) => ({ x0: m.position.x, z0: m.position.z, size: m.geometry.boundingBox.max.x }));
    let n = 0;
    for (let r = 20; r < 2500; r *= 1.35) {
      for (let k = 0; k < 40; k++) {
        const x = cam.x + r * Math.cos((k / 40) * 2 * Math.PI + r);
        const z = cam.z + r * Math.sin((k / 40) * 2 * Math.PI + r);
        if (!seen.some((t) => x >= t.x0 && x <= t.x0 + t.size && z >= t.z0 && z <= t.z0 + t.size)) n++;
      }
    }
    return n;
  }

  describe.each([['no save', null], ['First Camp', { x: 0, z: 0 }], ['300 m off', { x: 300, z: -200 }], ['far', SPOT]])('no hole in the ground of the title: %s', (_, spot) => {
    it.each(['medium', 'high'])('as the camera goes round (%s)', async (preset) => {
      const { heightAt } = await import('../src/world/heightfield.js');
      const { ctx, terrain, group, frame, until } = await make(preset);
      if (spot) terrain.pin(spot);
      until(() => terrain.stats.ready && terrain.stats.pinnedReady === terrain.stats.pinned);
      const eye = ctx.camera.position;
      const look = { x: 0, y: 0, z: 0 };
      let holes = 0;
      let swaps = 0;
      for (let t = 0, last = ''; t < 120; t += DT) {
        vistaPose({ x: 180, y: heightAt(180, -260), z: -260 }, t, 0.008, heightAt, eye, look);
        frame();
        const now = group.children.map((m) => (m.visible ? m.id : '')).join();
        if (now === last) continue;
        last = now;
        swaps++;
        if (bare(group, eye)) holes++;
      }
      expect(swaps).toBeGreaterThan(3); // the view did change its tiles
      expect(holes).toBe(0);
      terrain.dispose();
    }, 60000);

    it('as the quality changes', async () => {
      const { ctx, terrain, group, frame, until } = await make('high');
      if (spot) terrain.pin(spot);
      until(() => terrain.stats.ready && terrain.stats.pinnedReady === terrain.stats.pinned);
      for (const q of ['medium', 'low', 'high', 'low', 'medium', 'high']) {
        Object.assign(ctx.quality, { name: q, ...QUALITY_PRESETS[q] });
        for (const h of ctx.handlers['quality:change']) h({});
        for (let i = 0; i < 40; i++) {
          frame(i % 4 === 3); // slow workers: every hole would last
          expect(bare(group, ctx.camera.position)).toBe(0);
        }
        until(() => terrain.stats.ready);
      }
      terrain.dispose();
    }, 60000);
  });

  it('a tile of the saved spot leaves the screen as soon as the view\'s own tiles are in', async () => {
    const { ctx, terrain, group, until, frame } = await make('high');
    terrain.pin({ x: 0, z: 0 });
    until(() => terrain.stats.ready && terrain.stats.pinnedReady === terrain.stats.pinned);
    Object.assign(ctx.quality, { name: 'low', ...QUALITY_PRESETS.low });
    for (const h of ctx.handlers['quality:change']) h({});
    frame(false);
    expect(group.children.some((m) => m.visible && m.userData.ahead)).toBe(true); // held
    until(() => terrain.stats.ready);
    expect(group.children.some((m) => m.visible && m.userData.ahead)).toBe(false);
    terrain.dispose();
  });

  it.each(['low', 'high'])('Continue finds the near ground in the first view (%s)', async (preset) => {
    const { ctx, terrain, frame, until, shown, jump } = await make(preset);
    terrain.pin(SPOT);
    until(() => terrain.stats.pinned > 0 && terrain.stats.pinnedReady === terrain.stats.pinned);
    const before = sent.length;
    const near = select(SPOT, ctx.quality).filter((t) => t.d < 800).map(name);
    jump(SPOT.x, SPOT.z);
    frame(false); // not one answer from a worker yet
    const now = new Set(shown());
    for (const t of near) expect(now.has(t)).toBe(true);
    until(() => terrain.stats.ready);
    expect(sent.slice(before).some((t) => near.includes(t))).toBe(false);
    expect(terrain.stats.pinned).toBe(0);
    expect(shown().sort()).toEqual(select(SPOT, ctx.quality).map(name).sort());
    terrain.dispose();
  });

  it('a new game frees them', async () => {
    const { terrain, group, until, frame, jump } = await make();
    until(() => terrain.stats.ready);
    const plain = group.children.length;
    terrain.pin(SPOT);
    until(() => terrain.stats.pinned > 0 && terrain.stats.pinnedReady === terrain.stats.pinned);
    expect(group.children.length).toBeGreaterThan(plain + 100);
    jump(0, 0);
    frame(false);
    expect(terrain.stats.pinned).toBe(0);
    expect(group.children.some((m) => m.userData.ahead)).toBe(false);
    expect(group.children.length).toBeLessThanOrEqual(plain);
    terrain.dispose();
  });

  it('silent workers are retired and the main thread builds their tiles', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { terrain, frame } = await make();
    for (let i = 0; i < 5; i++) frame(false);
    const owed = [...sent];
    now += 4000;
    expect(terrain.retireSilent(5000)).toBe(0);
    workers[0].onmessage({ data: { id: workers[0].jobs.shift().id, buffers: tiny(), minY: 0, maxY: 1 } });
    now += 2000;
    expect(terrain.retireSilent(5000)).toBe(workers.length - 1); // the first one has answered
    now += 5000;
    expect(terrain.retireSilent(5000)).toBe(1);
    expect(workers.every((w) => w.dead)).toBe(true);
    for (let i = 0; i < 400 && !terrain.stats.ready; i++) frame(false);
    expect(terrain.stats.ready).toBe(true);
    for (const t of owed.slice(1)) expect(built).toContain(t);
    expect(terrain.retireSilent(0)).toBe(0);
    expect(terrain.pin(SPOT)).toBe(false); // nobody left to build it in the background
    terrain.dispose();
  });
});

describe('the loading screen counts and waits for them', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The preloader over a terrain whose tiles this test hands out. */
  async function load({ spot = { x: 100, z: 200, yaw: Math.PI / 2 }, pins = true } = {}) {
    const { createPreloader, SAVED_CAP, SAVED_STALL } = await import('../src/core/preload.js');
    const { createProgress } = await import('../src/ui/loading/progress.js');
    const { STAGES } = await import('../src/ui/loading/stages.js');
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const classes = new Set();
    const el = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } };
    vi.stubGlobal('document', { getElementById: (id) => (id === 'title' ? el : null), createElement: () => ({ remove() {} }), head: { appendChild() {} } });
    vi.stubGlobal('window', { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} });
    const progress = createProgress(STAGES, { now: () => now });
    const soft = {};
    const notes = {};
    const report = {
      sync: progress.sync,
      async: progress.async,
      enter: progress.enter,
      isDone: progress.isDone,
      finish(id, s = false, why = '') {
        if (s && !progress.isDone(id)) soft[id] = why;
        progress.finish(id, s);
      },
      note: (k, v) => (notes[k] = v),
      complete: () => progress.complete(),
      failed: () => false,
    };
    for (const s of STAGES) progress.sync(s.id, 1, 1);
    const stats = { tiles: 200, pending: 200, ready: false, pinned: 0, pinnedReady: 0 };
    const pin = vi.fn(() => pins);
    const draw = vi.fn();
    const systems = { world: { terrain: { stats, pin } }, save: { spot: () => spot }, map: { progress: 1 }, post: { update: draw } };
    const renderer = { compileAsync: () => Promise.resolve(), getRenderTarget: () => null, setRenderTarget() {}, initTexture() {}, info: { memory: { geometries: 0, textures: 0 }, programs: [] } };
    const tap = { stats: (m) => ({ created: 1, messages: 1, final: m === 'headBake', failed: 0 }), restore() {} };
    const pre = createPreloader({ renderer, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), systems, state: { mode: 'title' } }, report, { tap });
    const step = async (n, dt = 0.05) => {
      for (let i = 0; i < n && !progress.completed; i++) {
        now += dt * 1000;
        if (pre.state.warmed) classes.add('ready'); // menus marks the title once it runs
        pre.frame(dt, now / 1000);
        await Promise.resolve();
      }
    };
    const titleIn = () => Object.assign(stats, { pending: 0, ready: true });
    return { pre, stats, pin, draw, progress, soft, notes, step, titleIn, time: () => now / 1000, SAVED_CAP, SAVED_STALL };
  }

  it('without a save nothing is pinned, and the bar moves with the title tiles alone', async () => {
    const g = await load({ spot: null });
    await g.step(2);
    g.stats.pending = 100;
    await g.step(1);
    expect(g.progress.fraction('terrain')).toBeCloseTo(0.2 + 0.8 * 0.5);
    g.titleIn();
    await g.step(1);
    expect(g.progress.isDone('terrain')).toBe(true);
    await g.step(400);
    expect(g.progress.completed).toBe(true);
    expect(g.pin).not.toHaveBeenCalled();
    expect(g.notes.saved).toBe(undefined);
    expect(g.soft).toEqual({});
  });

  it('with one, names the camera place, builds beside the other phases and counts real tiles', async () => {
    const g = await load();
    await g.step(1);
    const eye = g.pin.mock.calls[0][0];
    expect(eye.x).toBeCloseTo(100 + 5.36);
    expect(eye.z).toBeCloseTo(200);
    g.titleIn();
    Object.assign(g.stats, { pinned: 160, pinnedReady: 0 });
    await g.step(60);
    expect(g.pre.state.phase).not.toBe('pump'); // the compile does not wait for them
    expect(g.progress.fraction('terrain')).toBeCloseTo(0.2 + 0.8 * 0.6);
    g.stats.pinnedReady = 80;
    await g.step(1);
    expect(g.progress.fraction('terrain')).toBeCloseTo(0.2 + 0.8 * 0.8);
    await g.step(100);
    expect(g.progress.completed).toBe(false);
    expect(g.progress.label()).toBe('Shaping the dunes');
    expect(g.progress.percent()).toBeLessThan(100);
    g.stats.pinnedReady = 160;
    await g.step(20);
    expect(g.progress.completed).toBe(true);
    expect(g.soft).toEqual({});
    expect(g.notes.saved).toMatchObject({ ready: 160, tiles: 160 });
    expect(g.pin).toHaveBeenCalledTimes(1);
  });

  it('adds no time when they are in before the rest', async () => {
    const plain = await load({ spot: null });
    plain.titleIn();
    const t0 = plain.time();
    await plain.step(600);
    const a = plain.time() - t0;
    vi.restoreAllMocks();
    const g = await load();
    g.titleIn();
    Object.assign(g.stats, { pinned: 160, pinnedReady: 160 });
    const t1 = g.time();
    await g.step(600);
    expect(g.progress.completed).toBe(true);
    expect(g.time() - t1).toBeCloseTo(a, 5);
    expect(g.notes.saved.waitedMs).toBe(0);
  });

  it('gives up after the cap while tiles trickle, sooner when none arrives, and draws rarely meanwhile', async () => {
    for (const trickle of [true, false]) {
      const g = await load();
      g.titleIn();
      Object.assign(g.stats, { pinned: 160, pinnedReady: 1 });
      while (g.progress.label() !== 'Shaping the dunes' || g.pre.state.phase !== 'settle') await g.step(1);
      const from = g.time();
      const drawn = g.draw.mock.calls.length;
      while (!g.progress.completed && g.time() - from < 60) {
        if (trickle) g.stats.pinnedReady = 1 + Math.floor(g.time() - from);
        await g.step(1);
      }
      const took = g.time() - from;
      const limit = trickle ? g.SAVED_CAP : g.SAVED_STALL;
      expect(took).toBeGreaterThan(limit - 0.2);
      expect(took).toBeLessThan(limit + 1);
      expect(g.draw.mock.calls.length - drawn).toBeLessThan(limit * 2 + 12);
      expect(g.soft.terrain).toMatch(/saved spot/);
      expect(Object.keys(g.soft)).toEqual(['terrain']);
      vi.restoreAllMocks();
    }
  });

  it('does not wait when the terrain cannot build in the background', async () => {
    const g = await load({ pins: false });
    g.titleIn();
    await g.step(600);
    expect(g.progress.completed).toBe(true);
    expect(g.notes.saved).toBe(undefined);
  });
});
