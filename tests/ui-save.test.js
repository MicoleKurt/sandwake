import { describe, it, expect } from 'vitest';
import {
  encodeFog,
  decodeFog,
  serialize,
  migrate,
  validate,
  shouldWrite,
  createSaveStore,
  readFog,
  toBase64,
  fromBase64,
  SAVE_KEY,
  BACKUP_KEY,
  SAVE_VERSION,
} from '../src/core/save.js';

const N = 256;
const SEED = 1234;
const IDS = ['a', 'b', 'c'];

function blob(seed = 1) {
  const bits = new Uint8Array(N * N);
  const discs = [];
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 12; i++) discs.push([rnd() * N, rnd() * N, 6 + rnd() * 18]);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) for (const [cx, cy, r] of discs) if ((x - cx) ** 2 + (y - cy) ** 2 < r * r) bits[y * N + x] = 1;
  return bits;
}

function fakeCtx(over = {}) {
  const v = (x, y, z) => ({ x, y, z });
  return {
    world: { seed: SEED, time: { t: 0.42 }, CHART_HALF: 6000 },
    state: {
      mode: 'foot',
      player: { position: v(10.123, 5, -20.456), yaw: 1.2345 },
      worm: { present: false, saddle: v(0, 0, 0) },
      objectives: {
        beacons: [
          { id: 'a', known: true, lit: true },
          { id: 'b', known: true, lit: false },
          { id: 'c', known: false, lit: false },
        ],
      },
    },
    systems: { tutorial: { getState: () => ({ step: 6, done: false }) } },
    ...over,
  };
}

function memStorage() {
  const m = new Map();
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

describe('base64', () => {
  it('round-trips all lengths', () => {
    for (let n = 0; n < 10; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 97 + 13) & 255);
      expect([...fromBase64(toBase64(b))]).toEqual([...b]);
    }
  });
  it('matches the platform encoder', () => {
    const b = Uint8Array.from([0, 255, 17, 200, 3]);
    expect(toBase64(b)).toBe(Buffer.from(b).toString('base64'));
  });
});

describe('fog encoding', () => {
  it('round-trips empty, full, checkerboard and blob masks', () => {
    const empty = new Uint8Array(N * N);
    const full = new Uint8Array(N * N).fill(1);
    const checker = new Uint8Array(N * N);
    for (let i = 0; i < checker.length; i++) checker[i] = ((i % N) + Math.floor(i / N)) & 1;
    for (const m of [empty, full, checker, blob(3), blob(11)]) {
      const f = encodeFog(m, N, N);
      expect(decodeFog(f)).toEqual(m);
    }
    expect(encodeFog(checker, N, N).enc).toBe('raw');
    expect(encodeFog(blob(3), N, N).enc).toBe('rle');
  });
  it('keeps a blob mask under 2 kB', () => {
    expect(encodeFog(blob(5), N, N).data.length).toBeLessThan(2048);
  });
  it('rejects malformed data', () => {
    const f = encodeFog(blob(2), N, N);
    expect(decodeFog({ ...f, data: f.data.slice(0, -4) })).toBeNull();
    expect(decodeFog({ ...f, data: '@@@@' })).toBeNull();
    expect(decodeFog({ ...f, data: 'abc' })).toBeNull();
    expect(decodeFog({ ...f, w: 255 })).toBeNull();
    expect(decodeFog({ ...f, enc: 'zip' })).toBeNull();
    expect(decodeFog(null)).toBeNull();
  });
  it('reads a WP2-style 0..255 mask from state.fog', () => {
    const data = new Uint8Array(16);
    data[3] = 200;
    data[4] = 100;
    const f = readFog({ systems: {}, state: { fog: { data, rev: 7 } } });
    expect(f.w).toBe(4);
    expect([...f.bits.slice(0, 6)]).toEqual([0, 0, 0, 1, 0, 0]);
    expect(f.version).toBe(7);
  });
});

describe('serialize / migrate / validate', () => {
  it('round-trips through JSON', () => {
    const fog = encodeFog(blob(4), N, N);
    const data = serialize(fakeCtx(), { playSeconds: 99.6, fog, now: 5 });
    const back = validate(migrate(JSON.stringify(data)), SEED, 6000, IDS);
    expect(back).toEqual(data);
    expect(data.beacons).toEqual({ lit: ['a'], known: ['a', 'b'] });
    expect(data.tutorial).toEqual({ step: 6, done: false });
  });
  it('remembers that the walk hint was given', () => {
    const systems = { tutorial: { getState: () => ({ step: 12, done: true, soft: true }) } };
    const back = validate(migrate(JSON.stringify(serialize(fakeCtx({ systems }), { now: 5 }))), SEED, 6000, IDS);
    expect(back.tutorial).toEqual({ step: 12, done: true, soft: true });
  });
  it('stores the saddle position while riding', () => {
    const ctx = fakeCtx();
    ctx.state.mode = 'riding';
    ctx.state.worm = { present: true, saddle: { x: 400, y: 0, z: 300 } };
    expect(serialize(ctx).player).toMatchObject({ x: 400, z: 300 });
  });
  it('rejects bad data without throwing', () => {
    const good = serialize(fakeCtx());
    expect(validate(migrate(JSON.stringify(good)), SEED + 1, 6000, IDS)).toBeNull();
    expect(migrate(JSON.stringify({ ...good, v: SAVE_VERSION + 1 }))).toBeNull();
    expect(validate(migrate(JSON.stringify({ ...good, player: { x: NaN, z: 0, yaw: 0 } })), SEED, 6000)).toBeNull();
    expect(migrate('not json {')).toBeNull();
    expect(migrate('null')).toBeNull();
  });
  it('repairs out-of-range positions, time and beacon sets', () => {
    const d = { ...serialize(fakeCtx()), player: { x: 99999, z: 0, yaw: 0.5 }, time: 1.25 };
    d.beacons = { lit: ['a', 'zzz'], known: ['b'] };
    const v = validate(d, SEED, 6000, IDS);
    expect(v.player).toEqual({ x: 0, z: 0, yaw: 0.5 });
    expect(v.time).toBeCloseTo(0.25);
    expect(v.beacons.lit).toEqual(['a']);
    expect(v.beacons.known.sort()).toEqual(['a', 'b']);
  });
});

describe('store and throttle', () => {
  it('applies the 5 s rule except for forced reasons', () => {
    expect(shouldWrite('auto', 10, 7)).toBe(false);
    expect(shouldWrite('auto', 12, 7)).toBe(true);
    expect(shouldWrite('beacon', 7.1, 7)).toBe(true);
    expect(shouldWrite('pagehide', 7.1, 7)).toBe(true);
  });
  it('writes, throttles, reads back and clears', () => {
    const storage = memStorage();
    const store = createSaveStore({ storage, seed: SEED, chartHalf: 6000, beaconIds: IDS });
    const data = serialize(fakeCtx());
    expect(store.write(data, 'auto', 0)).toBe(true);
    expect(store.write(data, 'auto', 3)).toBe(false);
    expect(store.write(data, 'beacon', 3)).toBe(true);
    expect(store.write(data, 'pause', 8.5)).toBe(true);
    expect(store.load()).toEqual(data);
    store.clear();
    expect(storage.getItem(SAVE_KEY)).toBeNull();
  });
  it('moves corrupt data to the backup key', () => {
    const storage = memStorage();
    storage.setItem(SAVE_KEY, '{broken');
    const store = createSaveStore({ storage, seed: SEED, chartHalf: 6000 });
    expect(store.load()).toBeNull();
    expect(storage.getItem(BACKUP_KEY)).toBe('{broken');
    expect(storage.getItem(SAVE_KEY)).toBeNull();
  });
  it('reports a failing storage once', () => {
    let fails = 0;
    const storage = { getItem: () => null, setItem: () => { throw new Error('full'); }, removeItem: () => {} };
    const store = createSaveStore({ storage, seed: SEED, chartHalf: 6000, onFail: () => fails++ });
    const data = serialize(fakeCtx());
    store.write(data, 'beacon', 0);
    store.write(data, 'beacon', 10);
    expect(fails).toBe(1);
  });
});

describe('save system: where Continue arrives', () => {
  it('spot() is the dry place apply() starts at, and null without a valid save', async () => {
    const { createSaveSystem } = await import('../src/core/save.js');
    const storage = memStorage();
    const prev = { ls: globalThis.localStorage, w: globalThis.window, d: globalThis.document };
    globalThis.localStorage = storage;
    globalThis.window = { addEventListener() {}, removeEventListener() {} };
    globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
    try {
      const make = () => {
        const base = fakeCtx();
        const position = { x: 0, y: 0, z: 0, set: (x, y, z) => Object.assign(position, { x, y, z }) };
        const player = { position, velocity: { set() {} }, yaw: 0 };
        const ctx = { ...base, events: { on: () => () => {}, emit() {} }, input: { requestLock() {} }, world: { ...base.world, surfaceAt: (x) => (x < 20 ? 'water' : 'sand') }, state: { ...base.state, player } };
        return { ctx, save: createSaveSystem(ctx) };
      };
      expect(make().save.spot()).toBe(null);
      storage.setItem(SAVE_KEY, 'broken');
      expect(make().save.spot()).toBe(null);
      const data = { ...serialize(fakeCtx(), { now: 1 }), player: { x: 10, z: -20, yaw: 1.5 } };
      storage.setItem(SAVE_KEY, JSON.stringify(data));
      const { ctx, save } = make();
      const spot = save.spot();
      expect(spot.yaw).toBe(1.5);
      expect(spot.x).toBeGreaterThanOrEqual(20); // out of the water
      save.apply(save.load());
      expect(ctx.state.player.position.x).toBe(spot.x);
      expect(ctx.state.player.position.z).toBe(spot.z);
      save.clear();
      expect(save.spot()).toBe(null);
    } finally {
      globalThis.localStorage = prev.ls;
      globalThis.window = prev.w;
      globalThis.document = prev.d;
    }
  });
});

describe('save system: reset progress', () => {
  it('does not write the save back on pagehide after clear(), until the next game:start', async () => {
    const { createSaveSystem } = await import('../src/core/save.js');
    const storage = memStorage();
    const listeners = {};
    const winL = {};
    const prev = { ls: globalThis.localStorage, w: globalThis.window, d: globalThis.document };
    globalThis.localStorage = storage;
    globalThis.window = { addEventListener: (k, f) => (winL[k] = f), removeEventListener: () => {} };
    globalThis.document = { visibilityState: 'hidden', addEventListener: () => {}, removeEventListener: () => {} };
    try {
      const events = {
        on: (k, f) => ((listeners[k] = f), () => {}),
        emit: () => {},
      };
      const base = fakeCtx();
      const ctx = { ...base, events, world: { ...base.world, surfaceAt: () => 'sand' } };
      ctx.state.mode = 'paused';
      const save = createSaveSystem(ctx);
      expect(save.saveNow('pagehide')).toBe(true);
      expect(storage.getItem(SAVE_KEY)).not.toBeNull();
      save.clear();
      expect(storage.getItem(SAVE_KEY)).toBeNull();
      expect(save.saveNow('pagehide')).toBe(false);
      winL.pagehide();
      expect(storage.getItem(SAVE_KEY)).toBeNull();
      expect(save.has()).toBe(false);
      listeners['game:start']();
      ctx.state.mode = 'foot';
      expect(save.saveNow('pagehide')).toBe(true);
      save.dispose();
    } finally {
      globalThis.localStorage = prev.ls;
      globalThis.window = prev.w;
      globalThis.document = prev.d;
    }
  });
});
