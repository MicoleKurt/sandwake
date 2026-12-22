/**
 * Real, monotonic loading progress (docs/specs/loading.md L1, L3). Pure.
 *
 * Every stage reports finished units: `sync(id, done, total)` for the wrapped calls inside
 * `boot()`, `async(id, key, done, total)` for work that finishes later (workers, sliced jobs).
 * A stage's fraction is `sync * syncDone + (1 - sync) * weighted async parts`, each part a
 * running maximum (a growing total holds the fraction instead of lowering it). The value is
 * the weighted sum and never goes down; `percent()` stays at 99 or below until `complete()`.
 * @module ui/loading/progress
 */

/**
 * @param {ReadonlyArray<import('./stages.js').Stage>} stages
 * @param {{ now?: () => number }} [opts] clock in ms (for the stall timer)
 */
export function createProgress(stages, opts = {}) {
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  /** @type {Record<string, { sync: number, parts: Record<string, number>, frac: number, done: boolean, soft: boolean }>} */
  const st = {};
  for (const s of stages) st[s.id] = { sync: 0, parts: {}, frac: 0, done: false, soft: false };
  let value = 0;
  let completed = false;
  /** @type {string|null} */
  let active = null;
  let changedAt = now();
  let hiddenMs = 0;
  let clockAt = changedAt;

  const clamp01 = (x) => (x > 0 ? (x < 1 ? x : 1) : 0);
  const ratio = (done, total) => (total > 0 ? clamp01(done / total) : done > 0 ? 1 : 0);

  function stageFrac(s) {
    const r = st[s.id];
    if (r.done) return 1;
    const keys = Object.keys(s.parts);
    let a = 0;
    if (keys.length) {
      let sum = 0;
      for (const k of keys) {
        sum += s.parts[k];
        a += s.parts[k] * (r.parts[k] ?? 0);
      }
      a = sum > 0 ? a / sum : 0;
    }
    return clamp01(s.sync * r.sync + (1 - s.sync) * a);
  }

  function recompute() {
    let v = 0;
    for (const s of stages) {
      const r = st[s.id];
      r.frac = Math.max(r.frac, stageFrac(s));
      if (r.frac >= 1 - 1e-9) {
        r.frac = 1;
        r.done = true;
      }
      v += s.weight * r.frac;
    }
    v = Math.min(1, v / 100);
    if (v > value + 1e-9) {
      value = v;
      changedAt = now();
      hiddenMs = 0;
    }
  }

  const get = (id) => {
    const r = st[id];
    if (!r) throw new Error(`unknown loading stage: ${id}`);
    return r;
  };

  return {
    /** Mark the stage boot is working in now (its label shows while it is unfinished). @param {string} id */
    enter(id) {
      get(id);
      active = id;
      changedAt = now();
      hiddenMs = 0;
    },
    /** @param {string} id @param {number} done @param {number} total */
    sync(id, done, total) {
      const r = get(id);
      r.sync = Math.max(r.sync, ratio(done, total));
      recompute();
    },
    /** @param {string} id @param {string} key @param {number} done @param {number} total */
    async(id, key, done, total) {
      const r = get(id);
      r.parts[key] = Math.max(r.parts[key] ?? 0, ratio(done, total));
      recompute();
    },
    /** Finish a stage. `soft`: finished by a cap, not by its own signal. @param {string} id @param {boolean} [soft] */
    finish(id, soft = false) {
      const r = get(id);
      if (!r.done && soft) r.soft = true;
      r.done = true;
      recompute();
    },
    /** Everything is ready: 100. */
    complete() {
      for (const s of stages) st[s.id].done = true;
      recompute();
      value = 1;
      completed = true;
    },
    /** 0..1, never lower than before. */
    value: () => value,
    /** Whole percent, at most 99 until complete(). */
    percent: () => (completed ? 100 : Math.min(99, Math.floor(value * 100 + 1e-6))),
    /** @param {string} id */
    fraction: (id) => get(id).frac,
    /** @param {string} id */
    isDone: (id) => get(id).done,
    /** @param {string} id */
    isSoft: (id) => get(id).soft,
    get completed() {
      return completed;
    },
    /** The stage shown: the active boot stage while unfinished, else the earliest unfinished. */
    stageId() {
      if (completed) return null;
      if (active && !st[active].done) return active;
      for (const s of stages) if (!st[s.id].done) return s.id;
      return stages[stages.length - 1].id; // all finished, final checks still running
    },
    label() {
      const id = this.stageId();
      return id ? stages.find((s) => s.id === id)?.label ?? '' : 'Ready';
    },
    /** Advance the stall clock; time with the tab hidden is not counted. @param {number} t @param {boolean} hidden */
    clock(t, hidden) {
      if (hidden) hiddenMs += Math.max(0, t - clockAt);
      clockAt = t;
    },
    /** Milliseconds since the value last rose (or the clock was restarted), hidden time excluded. @param {number} t */
    stalledFor(t) {
      return Math.max(0, t - changedAt - hiddenMs);
    },
    /** "Keep waiting": restart the stall clock. @param {number} [t] */
    restartClock(t = now()) {
      changedAt = t;
      hiddenMs = 0;
      clockAt = t;
    },
  };
}

/**
 * Display easing: the shown value follows the real one, rising at most `rate` (fraction per
 * second, 0.4 = 40 points), and is never ahead of it.
 * @param {number} shown @param {number} real @param {number} dt seconds @param {number} [rate]
 */
export function easeShown(shown, real, dt, rate = 0.4) {
  if (real <= shown) return real < shown ? shown : real; // never goes down
  return Math.min(real, shown + rate * Math.max(0, dt));
}
