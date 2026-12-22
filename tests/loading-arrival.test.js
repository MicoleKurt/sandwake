import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { arrivalEye, createArrival, createArrivalWait, drawnTiles, groundFault, pavementDrawn, CAP_S, FROZEN, HOLE_LATE_R, LINE_AFTER_S, PAVE_S, SILENT_MS, STALL_S } from '../src/core/arrival.js';
import { buildTileData } from '../src/world/terrain.worker.js';
import { heightAt } from '../src/world/heightfield.js';

const DT = 1 / 60;
const flat = () => 0;
/** A drawn tile with a constant height. */
const tile = (x, z, size, h = 0) => ({ x, z, size, heightAt: () => h });
const at = (o = {}) => ({ x: 0, z: 0, eyeX: 0, eyeY: 2, eyeZ: 5, heightAt: flat, split: 1.9, ...o });
/** Fine ground under the player, coarser rings outside: what the terrain wants to draw there. */
function goodGround() {
  const out = [];
  for (let x = -384; x < 384; x += 48) for (let z = -384; z < 384; z += 48) out.push(tile(x, z, 48));
  for (let x = -1920; x < 1920; x += 384) for (let z = -1920; z < 1920; z += 384) if (x < -384 || x >= 384 || z < -384 || z >= 384) out.push(tile(x, z, 384));
  return out;
}

describe('arrival: is the ground drawn', () => {
  it('accepts the real tiles and refuses missing ones', () => {
    expect(groundFault(goodGround(), at())).toBe(null);
    expect(groundFault([], at())).toBe('hole');
    expect(groundFault(goodGround().filter((t) => !(t.x === 0 && t.z === 0)), at())).toBe('hole'); // under the feet
    expect(groundFault(goodGround().filter((t) => t.x < 384), at())).toBe('hole'); // ahead, inside 1.5 km
  });

  it('refuses the wide tiles left over from the title view where they miss the true ground', () => {
    const wide = (h) => [tile(-6144, -6144, 12288, h)];
    expect(groundFault(wide(12), at())).toBe('eye'); // the camera is under it: haze shows through
    expect(groundFault(wide(-5), at())).toBe('height'); // the Caller stands in the air
    expect(groundFault(wide(0.1), at())).toBe(null); // flat country: already right, no wait
  });

  it('later, accepts a missing tile from 800 m out, but only when everything inside is right', () => {
    const far = goodGround().filter((t) => t.x < 768); // the ring at 800 m reaches past it
    expect(groundFault(far, at())).toBe('hole');
    expect(groundFault(far, at({ late: true }))).toBe(null);
    const nearer = goodGround().filter((t) => t.x < 336); // nothing from 336 m on: the ring at 350 m
    expect(groundFault(nearer, at({ late: true }))).toBe('hole');
    const wrong = far.map((t) => (t.x === 96 && t.z === 0 ? tile(96, 0, 96, 40) : t)); // a tall stand-in 150 m away
    expect(groundFault(wrong, at({ late: true, split: 4, slack: 4 }))).toBe('height');
    expect(groundFault(far.filter((t) => !(t.x === 0 && t.z === 0)), at({ late: true }))).toBe('hole');
    expect(HOLE_LATE_R).toBe(800);
  });

  it('allows more the further away, and never doubts a tile at its final detail', () => {
    const ring = (h) => goodGround().map((t) => (t.size > 48 ? { ...t, size: 384, heightAt: () => h } : t));
    expect(groundFault(ring(3), at({ split: 1 }))).toBe(null);
    expect(groundFault(ring(30), at({ split: 4 }))).toBe('height');
    expect(groundFault(ring(30), at({ split: 4, slack: 4 }))).toBe(null); // later, on a slow machine
    expect(groundFault(ring(30), at({ split: 0.5 }))).toBe(null); // 384 m is what is wanted there
  });

  it('reads heights from real terrain meshes (grid first, skirts after)', () => {
    const r = buildTileData(960, 960, 96, 48, null);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(r.buffers.pos, 3));
    g.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(96, r.maxY, 96));
    const m = new THREE.Mesh(g);
    m.position.set(960, 0, 960);
    const hidden = new THREE.Mesh(g);
    hidden.visible = false;
    const group = new THREE.Group();
    group.add(m, hidden, new THREE.Group());
    const tiles = drawnTiles(group);
    expect(tiles.length).toBe(1);
    expect(tiles[0]).toMatchObject({ x: 960, z: 960, size: 96 });
    expect(tiles[0].heightAt(1000, 990)).toBeCloseTo(heightAt(1000, 990), 0);
    expect(tiles[0].heightAt(960, 960)).toBeCloseTo(heightAt(960, 960), 1);
    expect(drawnTiles(undefined)).toEqual([]);
  });
});

/** Step a wait until it ends (or `max` seconds). @param {(t: number, i: number) => any} f */
function run(wait, f, max = 60, dt = DT) {
  let r = null;
  let lineAt = null;
  for (let i = 0, t = 0; t < max; i++, t += dt) {
    r = wait.step({ dt, placed: true, drawn: false, ready: false, pending: 5, ...f(t, i) });
    if (r.line && lineAt === null) lineAt = r.t;
    if (r.done) break;
  }
  return { ...r, lineAt };
}

describe('arrival: the wait', () => {
  it('adds one frame and no line when the ground is already there', () => {
    const w = createArrivalWait();
    const f = { dt: DT, placed: true, drawn: true, ready: true, pending: 0 };
    expect(w.step(f)).toMatchObject({ done: false, line: false }); // the camera has only just moved
    expect(w.step(f)).toMatchObject({ done: true, why: 'ground', line: false });
  });

  it('is not fooled by the ready flag of the old place', () => {
    // ready and 0 pending from the title for 0.3 s, then the new list, then the tiles arrive.
    const r = run(createArrivalWait(), (t) => (t < 0.3 ? { ready: true, pending: 0 } : { pending: Math.max(1, 200 - Math.floor(t * 60)), drawn: t > 2 }));
    expect(r.why).toBe('ground');
    expect(r.t).toBeGreaterThan(2);
    // The same with slow frames, where 0.2 s of game time are many tenths of real time.
    const slow = run(createArrivalWait(), (t, i) => (i < 5 ? { ready: true, pending: 0 } : { pending: 100 - i, drawn: i > 20 }), 60, 0.3);
    expect(slow.why).toBe('ground');
    expect(slow.t).toBeGreaterThan(6);
  });

  it('does not count before the camera is at the new place', () => {
    const w = createArrivalWait();
    for (let i = 0; i < 100; i++) expect(w.step({ dt: DT, placed: false, drawn: true, ready: true, pending: 0 }).done).toBe(false);
  });

  it('beside rock, waits a little for the pavement, never long', () => {
    const r = run(createArrivalWait(), (t) => ({ drawn: t > 1, paved: t > 1.5 }));
    expect(r.why).toBe('ground');
    expect(r.t).toBeCloseTo(1.5, 1);
    const none = run(createArrivalWait(), (t) => ({ drawn: t > 1, paved: false }));
    expect(none.why).toBe('ground');
    expect(none.t).toBeCloseTo(1 + PAVE_S, 1);
    const scene = new THREE.Scene();
    expect(pavementDrawn(scene, { x: 0, z: 0 }, () => 500)).toBe(true);
    expect(pavementDrawn(scene, { x: 0, z: 0 }, () => 0)).toBe(false);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(50, 50));
    m.geometry.computeBoundingSphere();
    m.name = 'pavement-near';
    scene.add(m);
    expect(pavementDrawn(scene, { x: 0, z: 0 }, () => 0)).toBe(true);
    expect(pavementDrawn(scene, { x: 3000, z: 0 }, () => 0)).toBe(false); // still the old place's
    expect(pavementDrawn(scene, { x: 0, z: 0 }, () => 0, () => false)).toBe(false); // half a floor
    expect(pavementDrawn(scene, { x: 0, z: 0 }, () => 0, () => true)).toBe(true);
    expect(pavementDrawn(scene, { x: 0, z: 0 }, () => 500, () => false)).toBe(true); // no rock here
  });

  it('shows the line only after a moment, and keeps the result once done', () => {
    const w = createArrivalWait();
    const r = run(w, (t) => ({ pending: 500 - Math.floor(t * 60), drawn: t > 3 }));
    expect(r.lineAt).toBeGreaterThanOrEqual(LINE_AFTER_S);
    expect(r.lineAt).toBeLessThan(LINE_AFTER_S + 0.05);
    expect(w.step({ dt: 9, placed: false, drawn: false, ready: false, pending: 9 })).toMatchObject({ done: true, why: 'ground', line: false });
  });

  it('ends when the terrain has nothing left to build, whatever the check says', () => {
    const r = run(createArrivalWait(), (t) => ({ ready: t > 2, pending: t > 2 ? 0 : 100 - Math.floor(t * 30) }));
    expect(r.why).toBe('settled');
  });

  it('gives up on a dead worker, and at the cap when tiles only trickle', () => {
    const dead = run(createArrivalWait(), () => ({}));
    expect(dead.why).toBe('stall');
    expect(dead.t).toBeLessThan(STALL_S + 0.1);
    const slow = run(createArrivalWait(), (t) => ({ pending: 1000 - Math.floor(t) }));
    expect(slow.why).toBe('cap');
    expect(slow.t).toBeLessThan(CAP_S + 0.1);
  });

  it('waits on once after a stall that was dealt with, inside the same cap', () => {
    const w = createArrivalWait();
    const first = run(w, () => ({}));
    expect(first.why).toBe('stall');
    w.resume();
    const second = run(w, () => ({}));
    expect(second.why).toBe('stall');
    expect(second.t).toBeGreaterThan(2 * STALL_S - 0.1);
    const c = createArrivalWait();
    run(c, () => ({}));
    c.resume();
    const capped = run(c, (t) => ({ pending: 1000 - Math.floor(t) }));
    expect(capped.why).toBe('cap');
    expect(capped.t).toBeLessThan(CAP_S + 0.1); // counted from the move, not from the resume
    c.resume(); // only a stall can be waited out
    expect(c.step({ dt: DT, placed: true, drawn: false, ready: false, pending: 1 }).why).toBe('cap');
  });
});

describe('arrival: in the game', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete globalThis.__sandwakeArrival;
  });

  function game() {
    const scene = new THREE.Scene();
    const group = new THREE.Group();
    group.name = 'terrain';
    scene.add(group);
    const stats = { ready: true, pending: 0 };
    const ctx = {
      scene,
      camera: { position: new THREE.Vector3(290, 60, -170) },
      state: { mode: 'foot', player: { position: new THREE.Vector3(3000, 0, 3000) } },
      world: { time: { t: 0.4, paused: false }, heightAt: flat, rockDistance: () => 500 },
      quality: { lodSplit: 1.9 },
      systems: { world: { terrain: { stats } } },
    };
    ctx.systems.camera = { update: vi.fn(() => ctx.camera.position.copy(ctx.state.player.position)) };
    const calls = { line: 0, lift: 0 };
    const a = createArrival(ctx, { onLine: () => calls.line++, onLift: () => calls.lift++ });
    const fill = () => {
      for (const t of goodGround()) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((49 * 49 + 4 * 49) * 3), 3));
        g.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(t.size, 0, t.size));
        const m = new THREE.Mesh(g);
        m.position.set(3000 + t.x, 0, 3000 + t.z);
        group.add(m);
      }
    };
    return { ctx, a, calls, stats, fill };
  }

  it('holds the clock, waits for the drawn ground, then lifts one frame later', () => {
    const { ctx, a, calls, stats, fill } = game();
    expect(a.active).toBe(false);
    a.begin();
    a.begin(); // a repeat changes nothing
    expect(a.holding && ctx.world.time.paused).toBe(true);
    expect(ctx.systems.camera.update).toHaveBeenCalledTimes(1); // the camera is there before the first frame
    ctx.camera.position.set(3000, 2, 3005);
    a.frame(DT);
    a.frame(DT); // `ready` is still true here, from the title
    expect(a.holding).toBe(true);
    Object.assign(stats, { ready: false, pending: 80 });
    a.frame(DT);
    expect(a.holding).toBe(true);
    fill();
    a.frame(DT);
    expect(a.holding).toBe(false); // every system runs again under the cover
    expect(ctx.world.time.paused).toBe(false);
    expect(calls.lift).toBe(0);
    a.frame(DT);
    expect(calls).toEqual({ line: 0, lift: 1 });
    expect(a.active).toBe(false);
    a.frame(DT);
    expect(calls.lift).toBe(1);
    expect(globalThis.__sandwakeArrival.why).toBe('ground');
    a.dispose();
  });

  it('waits for the paved floor beside the ground, not after it, and never longer than its limit', () => {
    const lifted = (pavedAt) => {
      const { ctx, a, calls, stats, fill } = game();
      Object.assign(stats, { ready: false, pending: 80 });
      let t = 0;
      ctx.world.rockDistance = () => 0;
      ctx.systems.scatter = { nearPaved: () => t >= pavedAt };
      const m = new THREE.Mesh(new THREE.PlaneGeometry(50, 50));
      m.geometry.computeBoundingSphere();
      m.geometry.boundingSphere.center.set(3000, 0, 3000);
      m.name = 'pavement-near';
      ctx.scene.add(m);
      a.begin();
      ctx.camera.position.set(3000, 2, 3005);
      for (; t < 20 && !calls.lift; t += DT) {
        if (t >= 1 && !ctx.scene.getObjectByName('terrain').children.length) fill();
        a.frame(DT);
      }
      a.dispose();
      return t;
    };
    expect(lifted(0.9)).toBeCloseTo(1, 1); // paved while the ground came in
    expect(lifted(1.5)).toBeCloseTo(1.5, 1);
    expect(lifted(Infinity)).toBeCloseTo(1 + PAVE_S, 1);
  });

  it('never stays black: a dead worker, and a stopped frame loop', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, a, calls, stats } = game();
    Object.assign(stats, { ready: false, pending: 80 });
    a.begin();
    ctx.camera.position.set(3000, 2, 3005);
    for (let i = 0; i < (STALL_S + 1) * 60; i++) a.frame(DT);
    expect(calls).toEqual({ line: 1, lift: 1 });
    expect(globalThis.__sandwakeArrival).toMatchObject({ why: 'stall', pending: 80, waited: 'hole' });
    expect(warn).toHaveBeenCalledTimes(1);
    a.begin(); // no frame ever comes
    vi.advanceTimersByTime((CAP_S + 11) * 1000);
    expect(calls.lift).toBe(2);
    expect(globalThis.__sandwakeArrival.why).toBe('timer');
    expect(ctx.world.time.paused).toBe(false);
  });

  it('on a stall retires silent terrain workers and waits on; without any it lifts', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, a, calls, stats, fill } = game();
    Object.assign(stats, { ready: false, pending: 80 });
    const retireSilent = vi.fn(() => 3);
    ctx.systems.world.terrain.retireSilent = retireSilent;
    a.begin();
    ctx.camera.position.set(3000, 2, 3005);
    for (let i = 0; i < (STALL_S + 1) * 60; i++) a.frame(DT);
    expect(retireSilent.mock.calls).toEqual([[SILENT_MS]]);
    expect(a.holding).toBe(true);
    stats.pending = 40; // the main thread builds
    a.frame(DT);
    fill();
    a.frame(DT);
    a.frame(DT);
    expect(calls.lift).toBe(1);
    expect(globalThis.__sandwakeArrival).toMatchObject({ why: 'ground', retired: 3 });
    expect(warn).not.toHaveBeenCalled();
    // The next arrival may do it again; when it does not help, the second stall lifts the cover.
    ctx.scene.getObjectByName('terrain').clear();
    a.begin();
    for (let i = 0; i < (2 * STALL_S + 1) * 60; i++) a.frame(DT);
    expect(retireSilent).toHaveBeenCalledTimes(2);
    expect(calls.lift).toBe(2);
    expect(globalThis.__sandwakeArrival).toMatchObject({ why: 'stall', retired: 3 });
    a.dispose();
  });

  it('puts the feet on the ground of where the player is when the hold ends', () => {
    const { ctx, a, fill } = game();
    const p = ctx.state.player;
    p.velocity = new THREE.Vector3(1, -9, 0);
    ctx.systems.player = { groundAt: (x, z) => (x > 3002 ? 7.5 : 0) }; // a rock apron beside the saved spot
    fill();
    a.begin();
    ctx.camera.position.set(3000, 2, 3005);
    a.frame(DT);
    p.position.x = 3003; // the rock colliders push the held player
    expect(p.position.y).toBe(0);
    a.frame(DT);
    expect(a.holding).toBe(false);
    expect(a.active).toBe(true); // still covered: one full frame of every system follows
    expect(p.position.y).toBe(7.5);
    expect(p.velocity.length()).toBe(0);
    expect(p.onGround).toBe(true);
    a.dispose();
  });

  it('names the place of the camera behind an arriving player', () => {
    expect(arrivalEye({ x: 10, z: 20, yaw: 0 })).toEqual({ x: 10, z: 20 + 5.36 });
    expect(arrivalEye({ x: 10, z: 20, yaw: Math.PI / 2 }).x).toBeCloseTo(15.36);
  });

  it('freezes everything that can touch the player, not what builds the place', () => {
    for (const s of ['worm', 'ride', 'call', 'player', 'rideRig', 'objectives', 'tutorial', 'save', 'hud']) expect(FROZEN.has(s)).toBe(true);
    for (const s of ['input', 'world', 'scatter', 'camera', 'menus', 'post']) expect(FROZEN.has(s)).toBe(false);
  });
});
