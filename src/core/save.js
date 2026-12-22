/**
 * Saving progress to localStorage (PLAN 3.10, WP3 spec section 8).
 *
 * Stored under `sandwake:save`: lit and known beacons, the fog-of-war mask (1 bit per cell,
 * run-length encoded), player position and facing, time of day and tutorial progress.
 * Settings are persisted by `core/settings.js` and never touched here, so "Reset progress"
 * keeps them. Everything above `createSaveSystem` is pure and importable in Node.
 * @module core/save
 */
import { startGame } from '../game/flow.js';

export const SAVE_KEY = 'sandwake:save';
export const BACKUP_KEY = 'sandwake:save:bak';
export const SAVE_VERSION = 1;
/** Minimum seconds between two writes, except for forced reasons. */
export const SAVE_THROTTLE = 5;
/** Seconds between autosaves while playing. */
export const AUTOSAVE_INTERVAL = 30;
/** Reasons that bypass the throttle. */
export const FORCED_REASONS = new Set(['beacon', 'pagehide']);

/**
 * @typedef {{ v: 1, seed: number, savedAt: number, playSeconds: number,
 *   player: { x: number, z: number, yaw: number }, time: number,
 *   beacons: { lit: string[], known: string[], complete?: true },
 *   fog?: { w: number, h: number, enc: 'rle'|'raw', data: string },
 *   tutorial: { step: number, done: boolean, soft?: boolean } }} SaveV1  `soft`: the walk hint was given
 */

// ---------------------------------------------------------------------------------------
// Fog mask encoding
// ---------------------------------------------------------------------------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** @param {Uint8Array} bytes @returns {string} standard base64 */
export function toBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64[n & 63] : '=';
  }
  return out;
}

/** @param {string} str @returns {Uint8Array|null} null when the text is not valid base64 */
export function fromBase64(str) {
  if (typeof str !== 'string' || str.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(str)) return null;
  const pad = str.endsWith('==') ? 2 : str.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((str.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < str.length; i += 4) {
    let n = 0;
    for (let k = 0; k < 4; k++) {
      const ch = str[i + k];
      n = (n << 6) | (ch === '=' ? 0 : B64.indexOf(ch));
    }
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** @param {number[]} out @param {number} n */
function varint(out, n) {
  while (n > 127) {
    out.push((n & 127) | 128);
    n >>>= 7;
  }
  out.push(n);
}

/**
 * Run-length encode a 0/1 mask: alternating runs starting with a 0-run, LEB128 lengths.
 * @param {Uint8Array} bits
 * @returns {Uint8Array}
 */
function rle(bits) {
  const out = [];
  let cur = 0;
  let run = 0;
  for (let i = 0; i < bits.length; i++) {
    const b = bits[i] ? 1 : 0;
    if (b === cur) run++;
    else {
      varint(out, run);
      cur = b;
      run = 1;
    }
  }
  varint(out, run);
  return Uint8Array.from(out);
}

/**
 * Encode a fog mask (one 0/1 value per cell, row-major) as RLE or bit-packed base64,
 * whichever is shorter.
 * @param {Uint8Array} bits
 * @param {number} w
 * @param {number} h
 * @returns {{ w: number, h: number, enc: 'rle'|'raw', data: string }}
 */
export function encodeFog(bits, w, h) {
  const runs = rle(bits);
  const rawLen = Math.ceil((w * h) / 8);
  if (runs.length <= rawLen) return { w, h, enc: 'rle', data: toBase64(runs) };
  const packed = new Uint8Array(rawLen);
  for (let i = 0; i < w * h; i++) if (bits[i]) packed[i >> 3] |= 1 << (i & 7);
  return { w, h, enc: 'raw', data: toBase64(packed) };
}

/**
 * Decode a stored fog mask.
 * @param {any} fog
 * @returns {Uint8Array|null} one 0/1 per cell, or null when malformed
 */
export function decodeFog(fog) {
  if (!fog || typeof fog !== 'object') return null;
  const { w, h, enc, data } = fog;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0 || w * h > 4096 * 4096) return null;
  const bytes = fromBase64(data);
  if (!bytes) return null;
  const n = w * h;
  const out = new Uint8Array(n);
  if (enc === 'raw') {
    if (bytes.length !== Math.ceil(n / 8)) return null;
    for (let i = 0; i < n; i++) out[i] = (bytes[i >> 3] >> (i & 7)) & 1;
    return out;
  }
  if (enc !== 'rle') return null;
  let pos = 0;
  let cur = 0;
  let i = 0;
  while (i < bytes.length) {
    let run = 0;
    let shift = 0;
    let byte;
    do {
      if (i >= bytes.length || shift > 28) return null;
      byte = bytes[i++];
      run |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    if (pos + run > n) return null;
    if (cur) out.fill(1, pos, pos + run);
    pos += run;
    cur ^= 1;
  }
  return pos === n ? out : null;
}

// ---------------------------------------------------------------------------------------
// Serialise, migrate, validate
// ---------------------------------------------------------------------------------------

/**
 * Read the fog mask from the map system (WP3 contract `getFog()`) or from `state.fog`
 * (WP2 layout: 0..255 per cell), thresholded to bits.
 * @param {any} ctx
 * @returns {{ w: number, h: number, bits: Uint8Array, version: number } | null}
 */
export function readFog(ctx) {
  const map = ctx.systems?.map;
  if (map && typeof map.getFog === 'function') {
    const f = map.getFog();
    if (f && f.bits) return f;
  }
  const fog = ctx.state?.fog;
  if (fog && fog.data instanceof Uint8Array) {
    const side = Math.round(Math.sqrt(fog.data.length));
    if (side * side !== fog.data.length) return null;
    const bits = new Uint8Array(fog.data.length);
    for (let i = 0; i < bits.length; i++) bits[i] = fog.data[i] >= 128 ? 1 : 0;
    return { w: side, h: side, bits, version: fog.rev ?? fog.version ?? 0 };
  }
  return null;
}

/**
 * Snapshot the current game into a save record. While riding, the saddle's XZ is stored.
 * @param {any} ctx
 * @param {{ playSeconds?: number, fog?: SaveV1['fog'], now?: number }} [extra]
 * @returns {SaveV1}
 */
export function serialize(ctx, extra = {}) {
  const st = ctx.state;
  const riding = st.mode === 'riding' || st.mode === 'mounting';
  // Getting off (the save on `ride:dismount` runs then): where he comes down, not under the Waker.
  const off = riding && st.ride?.phase === 'dismounting' ? st.ride.dismount : null;
  const src = off ? off.landing : riding && st.worm?.present ? st.worm.saddle : st.player.position;
  const beacons = st.objectives?.beacons ?? [];
  const tut = ctx.systems?.tutorial?.getState?.();
  /** @type {SaveV1} */
  const data = {
    v: SAVE_VERSION,
    seed: ctx.world.seed,
    savedAt: extra.now ?? Date.now(),
    playSeconds: Math.round(extra.playSeconds ?? 0),
    player: { x: round2(src.x), z: round2(src.z), yaw: round2(off ? off.yaw : st.player.yaw) },
    time: round2(ctx.world.time.t, 10000),
    beacons: {
      lit: beacons.filter((b) => b.lit).map((b) => b.id),
      known: beacons.filter((b) => b.known || b.lit).map((b) => b.id),
    },
    tutorial: { step: tut?.step ?? 1, done: !!tut?.done, ...(tut?.soft ? { soft: true } : {}) },
  };
  // The finale counts as played only once `game:complete` has fired (objectives decides);
  // a save taken in the seconds between the seventh wake and the finale leaves it out, so
  // Continue plays the finale instead of skipping it.
  if (ctx.systems?.objectives?.serialize?.()?.complete) data.beacons.complete = true;
  if (extra.fog) data.fog = extra.fog;
  return data;
}

/** @param {number} v @param {number} [k] */
function round2(v, k = 100) {
  return Math.round(v * k) / k;
}

/**
 * Upgrades from older versions, keyed by the version they upgrade from.
 * @type {Record<number, (d: any) => any>}
 */
const MIGRATIONS = {};

/**
 * Parse and upgrade raw stored data to the current version.
 * @param {any} raw JSON text or an already parsed object
 * @returns {SaveV1|null} null for unparsable data or a version newer than this build
 */
export function migrate(raw) {
  let d = raw;
  if (typeof raw === 'string') {
    try {
      d = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!d || typeof d !== 'object' || !Number.isInteger(d.v) || d.v < 1 || d.v > SAVE_VERSION) return null;
  while (d.v < SAVE_VERSION) {
    const step = MIGRATIONS[d.v];
    if (!step) return null;
    d = step(d);
  }
  return d;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Check and repair a migrated save against the current world.
 * @param {any} data
 * @param {number} seed world seed the save must match
 * @param {number} chartHalf half size of the charted region, metres
 * @param {string[]} [beaconIds] ids that exist; unknown ids are dropped
 * @returns {SaveV1|null}
 */
export function validate(data, seed, chartHalf, beaconIds) {
  if (!data || typeof data !== 'object' || data.v !== SAVE_VERSION || data.seed !== seed) return null;
  const p = data.player;
  if (!p || !isNum(p.x) || !isNum(p.z) || !isNum(p.yaw) || !isNum(data.time)) return null;
  const limit = 1.5 * chartHalf;
  const inside = Math.abs(p.x) <= limit && Math.abs(p.z) <= limit;
  const ids = new Set(beaconIds ?? []);
  const keep = (list) =>
    Array.isArray(list) ? [...new Set(list.filter((id) => typeof id === 'string' && (!beaconIds || ids.has(id))))] : [];
  const lit = keep(data.beacons?.lit);
  const known = keep(data.beacons?.known);
  for (const id of lit) if (!known.includes(id)) known.push(id);
  const tut = data.tutorial ?? {};
  /** @type {SaveV1} */
  const out = {
    v: SAVE_VERSION,
    seed,
    savedAt: isNum(data.savedAt) ? data.savedAt : 0,
    playSeconds: isNum(data.playSeconds) ? Math.max(0, data.playSeconds) : 0,
    player: inside ? { x: p.x, z: p.z, yaw: p.yaw } : { x: 0, z: 0, yaw: p.yaw },
    time: data.time - Math.floor(data.time),
    beacons: data.beacons?.complete === true ? { lit, known, complete: true } : { lit, known },
    tutorial: {
      step: Number.isInteger(tut.step) ? Math.min(12, Math.max(1, tut.step)) : 1,
      done: !!tut.done,
      ...(tut.soft === true ? { soft: true } : {}),
    },
  };
  if (data.fog && decodeFog(data.fog)) out.fog = data.fog;
  return out;
}

/**
 * Throttle rule: write when forced, or when at least SAVE_THROTTLE seconds passed.
 * @param {string} reason
 * @param {number} now seconds
 * @param {number} lastWrite seconds of the last successful write (-Infinity if none)
 * @returns {boolean}
 */
export function shouldWrite(reason, now, lastWrite) {
  return FORCED_REASONS.has(reason) || now - lastWrite >= SAVE_THROTTLE;
}

// ---------------------------------------------------------------------------------------
// Store: read, back up, write (storage is injectable for tests)
// ---------------------------------------------------------------------------------------

/**
 * @typedef {{ getItem(k: string): string|null, setItem(k: string, v: string): void,
 *   removeItem(k: string): void }} StorageLike
 */

/**
 * Save-slot logic over a storage object, independent of the game loop.
 * @param {{ storage: StorageLike|null, seed: number, chartHalf: number, beaconIds?: string[],
 *   onFail?: () => void }} opts
 */
export function createSaveStore({ storage, seed, chartHalf, beaconIds, onFail }) {
  let failed = false;
  let lastWrite = -Infinity;

  function read() {
    if (!storage) return null;
    let raw = null;
    try {
      raw = storage.getItem(SAVE_KEY);
    } catch {
      return null;
    }
    if (raw == null) return null;
    const data = validate(migrate(raw), seed, chartHalf, beaconIds);
    if (!data) {
      try {
        storage.setItem(BACKUP_KEY, raw);
        storage.removeItem(SAVE_KEY);
      } catch {
        // Backup failed: leave the original untouched rather than lose it.
      }
    }
    return data;
  }

  return {
    /** @returns {SaveV1|null} a valid save, or null (bad data is moved to the backup key) */
    load: read,
    /**
     * Write `data` unless throttled. Returns true when written.
     * @param {SaveV1} data @param {string} reason @param {number} now seconds
     */
    write(data, reason, now) {
      if (!storage || !shouldWrite(reason, now, lastWrite)) return false;
      try {
        storage.setItem(SAVE_KEY, JSON.stringify(data));
        lastWrite = now;
        return true;
      } catch {
        if (!failed) {
          failed = true;
          onFail?.();
        }
        return false;
      }
    },
    /** Remove the save and its backup. */
    clear() {
      try {
        storage?.removeItem(SAVE_KEY);
        storage?.removeItem(BACKUP_KEY);
      } catch {
        // Nothing to clear in a blocked storage.
      }
      lastWrite = -Infinity;
    },
  };
}

// ---------------------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------------------

/** A continued Caller stands at least this far from a spire's middle, metres. */
const SPIRE_CLEAR = 14;
const SPOT_STEEP = Math.cos((34 * Math.PI) / 180);

/**
 * A spot a continued game can start on: dry, clear of every spire and formation and not on a
 * steep face, found by an outward spiral (8 m steps, up to 80 m). A save written before the
 * beacons moved (v2-play) can name a place that is inside a spire now.
 * @param {any} world
 * @param {ReadonlyArray<{x: number, z: number}>} spires
 * @param {((x: number, z: number) => number)|null} standAt ground with formations and boulders
 * @param {number} x
 * @param {number} z
 */
export function safeSpot(world, spires, standAt, x, z) {
  const n = { x: 0, y: 1, z: 0 };
  const bad = (px, pz) => {
    if (world.surfaceAt(px, pz) === 'water') return true;
    for (const s of spires) if (Math.hypot(px - s.x, pz - s.z) < SPIRE_CLEAR) return true;
    if (standAt && standAt(px, pz) - world.heightAt(px, pz) > 1.5) return true;
    return !!world.normalAt && (world.normalAt(px, pz, n) ?? n).y < SPOT_STEEP;
  };
  if (!bad(x, z)) return { x, z };
  for (let r = 8; r <= 80; r += 8) {
    for (let a = 0; a < 16; a++) {
      const px = x + Math.cos((a / 16) * Math.PI * 2) * r;
      const pz = z + Math.sin((a / 16) * Math.PI * 2) * r;
      if (!bad(px, pz)) return { x: px, z: pz };
    }
  }
  return { x, z };
}

/**
 * Save system: autosave points, Continue, reset.
 * @param {import('../main.js').Ctx} ctx
 */
export function createSaveSystem(ctx) {
  const { events, state, world } = ctx;
  /** @type {StorageLike|null} */
  let storage = null;
  try {
    storage = globalThis.localStorage ?? null;
  } catch {
    storage = null;
  }
  const store = createSaveStore({
    storage,
    seed: world.seed,
    chartHalf: world.CHART_HALF,
    beaconIds: state.objectives.beacons.map((b) => b.id),
    onFail: () => events.emit('ui:toast', { text: 'Progress cannot be saved in this browser mode.' }),
  });

  let clock = 0;
  let playSeconds = 0;
  let autosave = AUTOSAVE_INTERVAL;
  let fogVersion = -1;
  /** @type {SaveV1['fog']} */
  let fogCache;

  /** @type {SaveV1|null|undefined} cached result of the first load */
  let cached;
  /** Set by clear(): no write of any kind (not even pagehide) until the next game:start. */
  let suppressed = false;

  function load() {
    if (cached === undefined) cached = store.load();
    return cached;
  }

  function currentFog() {
    const f = readFog(ctx);
    if (!f) return undefined;
    if (f.version !== fogVersion || !fogCache) {
      fogVersion = f.version;
      fogCache = encodeFog(f.bits, f.w, f.h);
    }
    return fogCache;
  }

  /**
   * Save now (throttled unless the reason is forced). Never saves on the title screen.
   * @param {string} reason
   * @returns {boolean} written
   */
  function saveNow(reason) {
    if (state.mode === 'title' || suppressed) return false;
    const data = serialize(ctx, { playSeconds, fog: currentFog() });
    const ok = store.write(data, reason, clock);
    if (ok) cached = data;
    return ok;
  }

  /**
   * Beacon progress without an objectives system (unit harnesses): write it directly.
   * @param {SaveV1} data
   */
  function restoreBeaconsDirect(data) {
    const lit = new Set(data.beacons.lit);
    const known = new Set(data.beacons.known);
    let litCount = 0;
    for (const b of state.objectives.beacons) {
      b.lit = lit.has(b.id);
      b.known = b.lit || known.has(b.id) || b.known;
      if (b.lit) litCount++;
    }
    state.objectives.litCount = litCount;
    /** @type {any} */ (state.objectives).complete = litCount === state.objectives.beacons.length;
  }

  /** Where Continue puts the player for this save. @param {SaveV1} data */
  const arrivalSpot = (data) => safeSpot(world, state.objectives.beacons, ctx.systems.scatter?.groundAt ?? null, data.player.x, data.player.z);

  /**
   * Continue: restore progress into ctx.state and start on foot at the saved spot.
   * Call from a user gesture (pointer lock).
   * @param {SaveV1} data
   */
  function apply(data) {
    playSeconds = data.playSeconds || 0;
    world.time.t = data.time;
    const objectives = ctx.systems.objectives;
    if (objectives && typeof objectives.restore === 'function') {
      // Objectives owns beacon progress (and starts the finale if it never played).
      objectives.restore({ lit: data.beacons.lit, known: data.beacons.known, complete: data.beacons.complete === true });
    } else restoreBeaconsDirect(data);
    const bits = data.fog ? decodeFog(data.fog) : null;
    if (bits) {
      const map = ctx.systems.map;
      if (map && typeof map.setFog === 'function') map.setFog(data.fog.w, data.fog.h, bits);
      else if (state.fog?.data instanceof Uint8Array && state.fog.data.length === bits.length) {
        for (let i = 0; i < bits.length; i++) if (bits[i]) state.fog.data[i] = 255;
        if (typeof state.fog.rev === 'number') state.fog.rev++;
      }
    }
    ctx.systems.tutorial?.setState?.(data.tutorial);
    const spot = arrivalSpot(data);
    startGame(ctx, { x: spot.x, z: spot.z, yaw: data.player.yaw, continued: true });
    events.emit('save:loaded', { data });
  }

  const offs = [
    events.on('game:start', () => {
      suppressed = false;
    }),
    events.on('beacon:lit', () => saveNow('beacon')),
    events.on('ride:dismount', () => saveNow('dismount')),
    events.on('game:pause', () => saveNow('pause')),
    events.on('game:complete', () => saveNow('beacon')),
  ];
  const onPageHide = () => saveNow('pagehide');
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') saveNow('pagehide');
  };
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);

  return {
    /** @returns {boolean} a valid save exists */
    has: () => !!load(),
    /** Alias kept from the foundation stub. */
    hasSave: () => !!load(),
    load,
    /** Where Continue would arrive, null without a valid save (the loader builds the ground there). */
    spot() {
      const data = load();
      return data ? { ...arrivalSpot(data), yaw: data.player.yaw } : null;
    },
    apply,
    saveNow,
    /** Alias kept from the foundation stub: save now (throttled). */
    save: () => saveNow('manual'),
    /** Erase progress (keeps settings). */
    clear() {
      suppressed = true;
      store.clear();
      cached = null;
    },
    /** @param {number} dt */
    update(dt) {
      clock += dt;
      const m = state.mode;
      if (m !== 'foot' && m !== 'riding') return;
      playSeconds += dt;
      autosave -= dt;
      if (autosave <= 0) {
        autosave = AUTOSAVE_INTERVAL;
        saveNow('auto');
      }
    },
    dispose() {
      for (const off of offs) off();
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
