/**
 * Arrival under the cover (docs/specs/loading.md L11): Begin and Continue move the Caller while
 * the screen is black, and the black stays until the ground at the new place is really drawn.
 *
 * Why: the terrain keeps its old tiles on screen until their replacements are built. Tiles made
 * for the title view are up to 1.5 km wide (32 m between vertices) a few kilometres away, so for
 * the first seconds at a far spot the drawn ground can be tens of metres off: the camera ends
 * up under or behind it and sees the pale haze of the sky dome through it. And
 * `terrain.stats.ready` still speaks for the title view until the terrain has rebuilt its wish
 * list at the new camera position (up to 0.2 s of frames later).
 *
 * The camera moves with the player at once (`begin`): until now it followed at the end of the first
 * frame, after the world had updated around the old place. That frame drew the sky dome from
 * outside (a black disc), and the scatter system threw First Camp's finished pavement away.
 *
 * So the wait looks at the tiles that are drawn (`groundFault`), not at a flag. While it lasts
 * the main loop runs only the systems that build and draw the world (`FROZEN` ones stand
 * still, with their clock, and so does the time of day), so nothing can happen to the player.
 * With a save, the loading screen has already built most of that ground (core/preload.js,
 * `terrain.pin`), so Continue mostly finds it there.
 * It always ends: when no tile arrives for `STALL_S` (a second time, if silent terrain workers
 * could be retired after the first), after `CAP_S`, or from a timer if the frame loop stops.
 * The result is kept in `window.__sandwakeArrival`; an early end is also a console warning.
 * @module core/arrival
 */

/** Beside rock, the pavement (world/scatter.js) may take this much longer than the sand. */
export const PAVE_S = 2;
/**
 * Seconds without a new tile that count as a stall. The first time, terrain workers that owe an
 * answer for `SILENT_MS` are retired (the main thread builds their tiles) and the wait goes on;
 * after that the cover lifts anyway.
 */
export const STALL_S = 8;
export const SILENT_MS = 5000;
/** Longest the cover may stay black after the move while tiles still trickle in, seconds. */
export const CAP_S = 40;
/** The waiting line shows after this many seconds. */
export const LINE_AFTER_S = 0.7;
/** What it says (one quiet line, same voice as the loading steps). */
export const WAIT_LINE = 'Shaping the dunes';

/** Systems that stand still under the cover (main loop). The rest build and draw the place. */
export const FROZEN = new Set(['worm', 'ride', 'call', 'player', 'rideRig', 'footprints', 'particles', 'objectives', 'tutorial', 'save', 'hud', 'map']);

/** Smallest terrain tile, metres (world/terrain.js MIN_TILE). */
const MIN_TILE = 48;
/**
 * Rings (metres) around the player where the drawn height is compared with the true one, and
 * the difference allowed there: a hand's width at the feet, about half a degree of the view
 * further out, where it shows as a small shift of a dune, not as a hole.
 * @type {[number, number][]}
 */
const RINGS = [[0, 0.35], [8, 0.35], [20, 0.4], [60, 0.8], [150, 1.6], [350, 3.5], [800, 8], [1500, 15]];
/** On a slow machine: after this many seconds, rings from 60 m out may be off `LATE_SLACK` times more. */
export const LATE_S = 5;
export const LATE_SLACK = 4;
/** From then on too: a tile may be missing from here outwards, if all the ground inside is right. */
export const HOLE_LATE_R = 800;
/** Nearer to rock than this, its pavement is part of the ground, metres. */
const ROCK_NEAR = 40;

/**
 * @typedef {{ x: number, z: number, size: number, heightAt: (x: number, z: number) => number }} DrawnTile
 *   a terrain tile that is on screen: corner, edge length, and the height of its mesh
 */

/**
 * What is still wrong with the drawn ground around the arrival spot: `hole` (no tile),
 * `height` (a stand-in tile whose surface is off the true ground by more than `RINGS` allows)
 * or `eye` (the camera is not above what is drawn). Null when it is right. A tile already at
 * the detail the terrain wants for its distance always passes: it gets no better.
 * @param {DrawnTile[]} tiles
 * @param {{ x: number, z: number, eyeX: number, eyeY: number, eyeZ: number, split: number,
 *   heightAt: (x: number, z: number) => number, slack?: number, late?: boolean }} at  player and
 *   camera position, quadtree split factor of the preset, true height, extra tolerance from 60 m
 *   out (default 1), and whether a tile may be missing from `HOLE_LATE_R` out (the rings are
 *   checked from the feet outwards, so everything inside has passed by then)
 * @returns {'hole'|'height'|'eye'|null}
 */
export function groundFault(tiles, { x, z, eyeX, eyeY, eyeZ, split, heightAt, slack = 1, late = false }) {
  const tileAt = (px, pz) => tiles.find((t) => px >= t.x && pz >= t.z && px <= t.x + t.size && pz <= t.z + t.size);
  const final = (t) => {
    if (t.size <= MIN_TILE) return true;
    const dx = Math.max(t.x - eyeX, 0, eyeX - (t.x + t.size));
    const dz = Math.max(t.z - eyeZ, 0, eyeZ - (t.z + t.size));
    return Math.hypot(dx, dz) >= split * t.size;
  };
  const under = tileAt(eyeX, eyeZ);
  if (!under) return 'hole';
  if (!final(under) && under.heightAt(eyeX, eyeZ) > eyeY - 0.3) return 'eye';
  for (const [r, off] of RINGS) {
    const n = r === 0 ? 1 : r < 100 ? 8 : 24;
    for (let i = 0; i < n; i++) {
      const px = x + Math.cos((i / n) * 2 * Math.PI) * r;
      const pz = z + Math.sin((i / n) * 2 * Math.PI) * r;
      const t = tileAt(px, pz);
      if (!t) {
        if (late && r >= HOLE_LATE_R) continue;
        return 'hole';
      }
      if (!final(t) && Math.abs(t.heightAt(px, pz) - heightAt(px, pz)) > (r < 60 ? off : off * slack)) return 'height';
    }
  }
  return null;
}

/**
 * Whether the rock pavement around the player is there (true away from rock). The scatter
 * system merges the slabs near the camera into one mesh, `pavement-near`, centre first.
 *
 * The scatter system paves an arrival in long slices for up to 0.9 s and knows when the floor is
 * whole (`nearPaved`). The cover asks it too, so both run at the same time under the black and
 * no long slice is left for after it.
 * @param {any} scene @param {{ x: number, z: number }} p
 * @param {(x: number, z: number) => number} rockDistance
 * @param {(x: number, z: number) => boolean} [nearPaved] the scatter system's own answer
 */
export function pavementDrawn(scene, p, rockDistance, nearPaved) {
  if (rockDistance(p.x, p.z) > ROCK_NEAR) return true;
  if (nearPaved && !nearPaved(p.x, p.z)) return false;
  const s = scene.getObjectByName('pavement-near')?.geometry.boundingSphere;
  return !!s && Math.hypot(s.center.x - p.x, s.center.z - p.z) < s.radius + ROCK_NEAR;
}

/**
 * The visible terrain meshes as `DrawnTile`s (grid vertices come first, then the skirts:
 * (n + 1)^2 + 4 (n + 1) vertices, see world/terrain.worker.js).
 * @param {any} group the `terrain` group of the scene
 * @returns {DrawnTile[]}
 */
export function drawnTiles(group) {
  const out = [];
  for (const m of group?.children ?? []) {
    const size = m.visible ? m.geometry?.boundingBox?.max.x : 0;
    if (!(size > 0) || !Number.isFinite(size)) continue;
    const { x, z } = m.position;
    out.push({
      x,
      z,
      size,
      heightAt(px, pz) {
        const p = m.geometry.getAttribute('position');
        const row = Math.round(Math.sqrt(4 + p.count)) - 2;
        const n = row - 1;
        const gx = ((px - x) / size) * n;
        const gz = ((pz - z) / size) * n;
        const i = Math.min(n - 1, Math.max(0, Math.floor(gx)));
        const j = Math.min(n - 1, Math.max(0, Math.floor(gz)));
        const u = gx - i;
        const v = gz - j;
        const h = (a, b) => p.array[(b * row + a) * 3 + 1];
        return (h(i, j) * (1 - u) + h(i + 1, j) * u) * (1 - v) + (h(i, j + 1) * (1 - u) + h(i + 1, j + 1) * u) * v;
      },
    });
  }
  return out;
}

/**
 * The wait itself, one step per frame. Pure (all input through `step`).
 * @param {{ stall?: number, cap?: number, pave?: number, lineAfter?: number }} [o] seconds
 */
export function createArrivalWait({ stall = STALL_S, cap = CAP_S, pave = PAVE_S, lineAfter = LINE_AFTER_S } = {}) {
  let t = 0;
  let drawnFor = 0;
  let since = 0;
  let placedFor = 0;
  let placedFrames = 0;
  /** @type {number|null} */
  let last = null;
  /** @type {string|null} */
  let why = null;
  return {
    /**
     * @param {{ dt: number, placed: boolean, drawn: boolean, paved?: boolean, ready: boolean, pending: number }} f
     *   seconds since the last frame; the camera is at the arrival spot; no `groundFault`;
     *   `pavementDrawn` (default yes); the terrain's own flag and count (both still about the old place at first)
     * @returns {{ done: boolean, why: string|null, line: boolean, t: number }}
     *   why: 'ground' (drawn), 'settled' (nothing left to build), 'stall' or 'cap'
     */
    step(f) {
      if (!why) {
        t += f.dt;
        if (f.pending !== last) since = 0;
        else since += f.dt;
        last = f.pending;
        if (f.placed) {
          placedFrames++;
          placedFor += f.dt;
        }
        // One whole frame at the new place first, so that sky, light and shadows have followed.
        const seen = f.placed && placedFrames > 1;
        const paved = f.paved !== false || drawnFor >= pave;
        if (seen && f.drawn) drawnFor += f.dt;
        if (seen && f.drawn && paved) why = 'ground';
        // The terrain rebuilds its list within 0.2 s of game time (at most 0.05 s per frame):
        // before that, `ready` still speaks for the old place.
        else if (placedFrames >= 8 && placedFor > 1 && !f.drawn && f.ready && f.pending === 0) why = 'settled';
        else if (t >= cap) why = 'cap';
        else if (since >= stall) why = 'stall';
      }
      return { done: !!why, why, line: !why && t >= lineAfter, t };
    },
    /** After a stall whose cause was dealt with: wait on. The cap still counts from the start. */
    resume() {
      if (why !== 'stall') return;
      why = null;
      since = 0;
    },
  };
}

/** Length of the camera arm on foot, seen from above, metres (player/camera.js FOOT_ARM at its start pitch). */
const EYE_BACK = 5.36;

/**
 * Where the camera will be when the player arrives at `spot`: the terrain picks its tiles by it.
 * @param {{ x: number, z: number, yaw: number }} spot
 */
export function arrivalEye({ x, z, yaw }) {
  return { x: x + Math.sin(yaw) * EYE_BACK, z: z + Math.cos(yaw) * EYE_BACK };
}

/**
 * Runs the wait in the game. The menus call `begin()` right after moving the player under the
 * black cover; the main loop skips `FROZEN` systems while `holding` and calls `frame()`.
 * @param {any} ctx
 * @param {{ onLine: (on: boolean) => void, onLift: () => void }} ui
 */
export function createArrival(ctx, { onLine, onLift }) {
  /** idle, hold (waiting), lift (one full frame of every system before the cover goes) */
  let phase = 'idle';
  /** @type {ReturnType<typeof createArrivalWait>|null} */
  let wait = null;
  let line = false;
  let startedAt = 0;
  let frames = 0;
  let timer = 0;
  /** What the wait was last waiting for (kept in the note). */
  let waited = '';
  /** Terrain workers retired after a stall; null until one has happened. @type {number|null} */
  let retired = null;

  const terrain = () => ctx.systems.world?.terrain;

  /**
   * The feet on the ground of where the player is now. While he is held, the rock colliders
   * (world/scatter.js) may still push him sideways, and his height would be that of the old
   * spot: he would drop, or be thrown up, in the first frame that is seen.
   */
  function land() {
    const p = ctx.state.player;
    const y = ctx.systems.player?.groundAt?.(p.position.x, p.position.z) ?? ctx.world.heightAt(p.position.x, p.position.z);
    if (!Number.isFinite(y)) return;
    p.position.y = y;
    p.velocity?.set(0, 0, 0);
    p.onGround = true;
  }

  function release(why) {
    if (phase !== 'hold') return;
    phase = 'lift';
    land();
    // A phone can pause under the cover (held upright, or hidden): the clock then stays stopped.
    ctx.world.time.paused = ctx.state.mode === 'paused';
    const s = terrain()?.stats;
    const note = { why, ms: Math.round(performance.now() - startedAt), frames, pending: s?.pending ?? null, waited, retired: retired ?? 0 };
    /** @type {any} */ (globalThis).__sandwakeArrival = note;
    if (why !== 'ground' && why !== 'settled') console.warn(`[arrival] cover lifted before the ground was ready (${why}, ${waited}) after ${note.ms} ms, ${note.pending} tiles pending`);
  }

  function lift() {
    if (phase !== 'lift') return;
    clearTimeout(timer);
    phase = 'idle';
    wait = null;
    line = false;
    onLift();
  }

  /** Last resort: the frame loop itself has stopped. A hidden tab (no frames) just waits on. */
  function watchdog() {
    timer = /** @type {any} */ (
      setTimeout(() => {
        if (phase === 'idle') return;
        if (typeof document !== 'undefined' && document.hidden) return watchdog();
        release('timer');
        lift();
      }, (CAP_S + 10) * 1000)
    );
  }

  return {
    /** The player has been moved and waits under the cover. */
    get holding() {
      return phase === 'hold';
    },
    /** The cover is up (waiting, or drawing the last frame under it). */
    get active() {
      return phase !== 'idle';
    },
    begin() {
      if (phase !== 'idle') return;
      phase = 'hold';
      wait = createArrivalWait();
      frames = 0;
      waited = '';
      retired = null;
      startedAt = performance.now();
      ctx.world.time.paused = true; // released with the player
      ctx.systems.camera?.update(0, 0); // snaps to the player (`game:start`)
      watchdog();
    },
    /** Once per frame, after every system. @param {number} rawDt seconds */
    frame(rawDt) {
      if (phase === 'lift') return lift();
      if (phase !== 'hold' || !wait) return;
      frames++;
      const p = ctx.state.player.position;
      const c = ctx.camera.position;
      const stats = terrain()?.stats;
      const placed = Math.hypot(c.x - p.x, c.z - p.z) < 80;
      const late = performance.now() - startedAt > LATE_S * 1000;
      const at = {
        x: p.x,
        z: p.z,
        eyeX: c.x,
        eyeY: c.y,
        eyeZ: c.z,
        split: ctx.quality.lodSplit,
        heightAt: ctx.world.heightAt,
        slack: late ? LATE_SLACK : 1,
        late,
      };
      const fault = placed ? groundFault(drawnTiles(ctx.scene.getObjectByName('terrain')), at) : 'camera';
      const drawn = !fault;
      const paved = !drawn || pavementDrawn(ctx.scene, p, ctx.world.rockDistance, ctx.systems.scatter?.nearPaved);
      if (fault || !paved) waited = fault ?? 'pavement';
      // A hidden tab gets no frames: its time must not run the wait out.
      const r = wait.step({ dt: Math.min(rawDt, 1), placed, drawn, paved, ready: stats?.ready !== false, pending: stats?.pending ?? 0 });
      if (r.line !== line) {
        line = r.line;
        if (line) onLine(true); // it fades out with the cover
      }
      if (r.done && r.why === 'stall' && retired === null) {
        retired = terrain()?.retireSilent?.(SILENT_MS) ?? 0;
        if (retired > 0) return wait.resume();
      }
      if (r.done) release(r.why);
    },
    dispose() {
      clearTimeout(timer);
      phase = 'idle';
    },
  };
}
