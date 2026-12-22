/**
 * Frame probe for the first seconds after Begin (`?loadprobe`, docs/notes/v2-loading.md).
 *
 * Off by default (one boolean check per frame). With `?loadprobe` in the URL, from the moment
 * the mode leaves the title and for `WINDOW_S` seconds, every system update is timed and every
 * frame whose interval or work is long is kept with: the slowest systems, the change in
 * `renderer.info` (programs, textures, geometries) and the mode. Long tasks outside the frame
 * loop (click handlers, pointer lock, audio) are kept from a `longtask` observer.
 * Read-only result: `window.__sandwakeProbe` (shoot-loading --measure prints it).
 * @module core/preload-probe
 */

const WINDOW_S = 12;
const KEEP_MS = 50;

/** @param {any} ctx */
export function createFrameProbe(ctx) {
  const on = typeof location !== 'undefined' && /[?&]loadprobe\b/.test(location.search);
  const off = { begin: () => false, run() {}, end() {} };
  if (!on) return off;
  const { renderer } = ctx;
  const out = { startedAt: 0, frames: /** @type {any[]} */ ([]), longTasks: /** @type {any[]} */ ([]), count: 0 };
  /** @type {any} */ (window).__sandwakeProbe = out;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!out.startedAt || e.startTime < out.startedAt - 1000) continue;
        out.longTasks.push({ at: Math.round(e.startTime - out.startedAt), ms: Math.round(e.duration), name: e.name, by: /** @type {any} */ (e).attribution?.[0]?.containerType ?? '' });
      }
    }).observe({ entryTypes: ['longtask'] });
  } catch {
    /* no long-task timing in this browser */
  }
  const info = () => ({ p: (renderer.info.programs || []).length, t: renderer.info.memory.textures, g: renderer.info.memory.geometries });
  let cur = /** @type {any} */ (null);
  let frameStart = 0;
  let before = info();
  let interval = 0;
  let lastMode = ctx.state.mode;
  /** @type {[string, number][]} */
  let times = [];
  const t = () => performance.now();
  return {
    /** @param {number} now ms clock of the loop @param {number} rawDt s */
    begin(now, rawDt) {
      const mode = ctx.state.mode;
      if (!out.startedAt && lastMode === 'title' && mode !== 'title') out.startedAt = t();
      lastMode = mode;
      if (!out.startedAt || t() - out.startedAt > WINDOW_S * 1000) return false;
      interval = rawDt * 1000;
      frameStart = t();
      before = info();
      times = [];
      cur = mode;
      return true;
    },
    /** @param {string} name @param {any} s @param {number} dt @param {number} el */
    run(name, s, dt, el) {
      const a = t();
      s.update(dt, el);
      times.push([name, t() - a]);
    },
    end() {
      out.count++;
      const work = t() - frameStart;
      if (interval < KEEP_MS && work < KEEP_MS * 0.6) return;
      const now = info();
      times.sort((x, y) => y[1] - x[1]);
      out.frames.push({
        at: Math.round(frameStart - out.startedAt),
        interval: Math.round(interval),
        work: Math.round(work),
        mode: cur,
        top: times.slice(0, 4).map(([n, ms]) => `${n} ${ms.toFixed(1)}`),
        programs: now.p - before.p,
        textures: now.t - before.t,
        geometries: now.g - before.g,
      });
    },
  };
}
