/**
 * Beacon objectives (spec WP2 section 8): which spires are known and lit, region entry
 * events, and the finale when all seven sing.
 *
 * Knowledge rules: on a fresh start only the spire nearest First Camp is known; lighting a
 * spire reveals the two nearest still-unknown ones; an unknown spire within 500 m of the
 * player becomes known on sight. `litCount` is always recomputed from the array.
 *
 * Finale (once, when the seventh is lit): `state.objectives.complete = true`, storms are
 * eased out, `game:complete` fires 3 s later (the beacon and glassbloom systems run their
 * chorus from that event), and a closing toast follows. Control is never taken away.
 *
 * Public: `serialize()` -> `{ lit, known, complete }` and `restore(data)` for the save
 * system (restore emits nothing).
 * @module game/objectives
 */
import { FIRST_BEACON, REGIONS } from '../world/heightfield.js';

/** Seconds from the seventh lighting to `game:complete`. */
export const FINALE_COMPLETE_AT = 3;
/** Seconds from the seventh lighting to the closing toast. */
export const FINALE_CLOSE_AT = 40;
/** Unknown spires closer than this become known. */
export const SIGHT_RADIUS = 500;
/** Seconds a new dominant region must hold before `region:enter`. */
export const REGION_HOLD = 2;

/**
 * @typedef {{ id: string, name: string, x: number, z: number, known: boolean, lit: boolean }} BeaconEntry
 */

/**
 * Index of the beacon known from the start: `FIRST_BEACON`, or in a list without it the one
 * nearest to (x, z) (ties: lowest index).
 * @param {ReadonlyArray<{id?: string, x: number, z: number}>} sites
 * @param {number} [x]
 * @param {number} [z]
 * @returns {number} -1 when empty
 */
export function initialKnown(sites, x = 0, z = 0) {
  const named = sites.findIndex((s) => s.id === FIRST_BEACON);
  if (named >= 0) return named;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < sites.length; i++) {
    const d = (sites[i].x - x) ** 2 + (sites[i].z - z) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/**
 * Indices of up to two still-unknown beacons nearest to the one just lit (ties by index).
 * Pure: does not modify `beacons`.
 * @param {ReadonlyArray<BeaconEntry>} beacons
 * @param {number} litIndex
 * @returns {number[]}
 */
export function revealAfterLit(beacons, litIndex) {
  const src = beacons[litIndex];
  if (!src) return [];
  const cand = [];
  for (let i = 0; i < beacons.length; i++) {
    if (i === litIndex || beacons[i].known) continue;
    cand.push({ i, d: (beacons[i].x - src.x) ** 2 + (beacons[i].z - src.z) ** 2 });
  }
  cand.sort((a, b) => a.d - b.d || a.i - b.i);
  return cand.slice(0, 2).map((c) => c.i);
}

/**
 * Number of lit beacons.
 * @param {ReadonlyArray<BeaconEntry>} beacons
 * @returns {number}
 */
export function countLit(beacons) {
  let n = 0;
  for (const b of beacons) if (b.lit) n++;
  return n;
}

/**
 * Index of the largest weight (the dominant region).
 * @param {ArrayLike<number>} weights
 * @returns {number}
 */
export function dominantIndex(weights) {
  let best = 0;
  for (let i = 1; i < weights.length; i++) if (weights[i] > weights[best]) best = i;
  return best;
}

/**
 * Toast text after a lighting revealed `n` spires.
 * @param {number} n
 * @returns {string|null}
 */
export function revealToast(n) {
  if (n >= 2) return 'Two more spires are marked on your chart.';
  if (n === 1) return 'Another spire is marked on your chart.';
  return null;
}

/**
 * Serialize objective progress.
 * @param {{ beacons: BeaconEntry[], complete?: boolean }} obj
 * @returns {{ lit: string[], known: string[], complete: boolean }}
 */
export function serializeObjectives(obj) {
  return {
    lit: obj.beacons.filter((b) => b.lit).map((b) => b.id),
    known: obj.beacons.filter((b) => b.known).map((b) => b.id),
    complete: !!obj.complete,
  };
}

/**
 * Apply serialized progress onto `obj` in place (unknown ids are ignored).
 * @param {{ beacons: BeaconEntry[], litCount: number, complete?: boolean }} obj
 * @param {{ lit?: string[], known?: string[], complete?: boolean } | null | undefined} data
 */
export function restoreObjectives(obj, data) {
  const lit = new Set(data?.lit ?? []);
  const known = new Set(data?.known ?? []);
  for (const b of obj.beacons) {
    b.lit = lit.has(b.id);
    b.known = b.lit || known.has(b.id);
  }
  obj.litCount = countLit(obj.beacons);
  obj.complete = !!data?.complete && obj.litCount === obj.beacons.length;
}

/**
 * Finale schedule: returns which scripted steps fire when the finale clock moves from
 * `prev` to `now` seconds (each fires exactly once as the clock passes it).
 * @param {number} prev
 * @param {number} now
 * @returns {{ complete: boolean, close: boolean }}
 */
export function finaleSteps(prev, now) {
  return {
    complete: prev < FINALE_COMPLETE_AT && now >= FINALE_COMPLETE_AT,
    close: prev < FINALE_CLOSE_AT && now >= FINALE_CLOSE_AT,
  };
}

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createObjectiveSystem(ctx) {
  const { events, state, world } = ctx;
  /** @type {{ beacons: BeaconEntry[], litCount: number, complete?: boolean }} */
  const obj = /** @type {any} */ (state.objectives);
  obj.complete = !!obj.complete;
  obj.litCount = countLit(obj.beacons);

  let finaleClock = -1;
  let regionIndex = -1;
  let pendingRegion = -1;
  let pendingTime = 0;
  let sightTimer = 0;
  let beyondChart = false;
  /** game:complete has fired for this profile (the finale played). */
  let completeFired = false;

  function reset() {
    for (const b of obj.beacons) {
      b.known = false;
      b.lit = false;
    }
    const first = initialKnown(obj.beacons);
    if (first >= 0) obj.beacons[first].known = true;
    obj.litCount = 0;
    obj.complete = false;
    completeFired = false;
    finaleClock = -1;
  }

  function startFinale() {
    obj.complete = true;
    finaleClock = 0;
    // No weather call here: PLAN 6.4 has no storm-ending API, and the weather package locks
    // storms itself on `game:complete` (weather spec 7.1). The beams fade out storm dimming
    // from the seventh lighting on (beacons.js `beamStorm`), so the chorus shows in a storm.
  }

  const offStart = events.on('game:start', (e) => {
    regionIndex = -1;
    pendingRegion = -1;
    if (!e?.continued) reset();
  });

  const offLit = events.on('beacon:lit', (e) => {
    const i = obj.beacons.findIndex((b) => b.id === e?.id);
    if (i < 0) return;
    obj.beacons[i].lit = true;
    obj.beacons[i].known = true;
    const reveal = revealAfterLit(obj.beacons, i);
    for (const k of reveal) obj.beacons[k].known = true;
    const text = revealToast(reveal.length);
    if (text) events.emit('ui:toast', { text });
    obj.litCount = countLit(obj.beacons);
    if (obj.litCount === obj.beacons.length && !obj.complete) startFinale();
  });

  return {
    /**
     * Progress for the save system.
     * @returns {{ lit: string[], known: string[], complete: boolean }}
     */
    serialize() {
      const data = serializeObjectives(obj);
      // Complete only once game:complete has fired; between the seventh wake and the
      // finale a save must not record it (Continue then plays the finale).
      data.complete = data.complete && completeFired;
      return data;
    },
    /**
     * Restore progress from `serialize()` output. Emits nothing.
     * @param {{ lit?: string[], known?: string[], complete?: boolean } | null} data
     */
    restore(data) {
      restoreObjectives(obj, data);
      finaleClock = -1;
      completeFired = obj.complete;
      // Every spire lit but the finale never played (quit right after the seventh wake).
      if (obj.litCount === obj.beacons.length && !obj.complete) startFinale();
    },
    /** @param {number} dt */
    update(dt) {
      obj.litCount = countLit(obj.beacons);
      const mode = state.mode;
      if (mode === 'title' || mode === 'paused') return;

      if (finaleClock >= 0) {
        const prev = finaleClock;
        finaleClock += dt;
        const steps = finaleSteps(prev, finaleClock);
        if (steps.complete) {
          completeFired = true;
          events.emit('game:complete');
          events.emit('ui:toast', { text: 'All seven are singing.' });
        }
        if (steps.close) {
          events.emit('ui:toast', { text: 'The sands are awake. Ride on.' });
          finaleClock = -1;
        }
      }

      const riding = mode === 'riding' && state.worm.present;
      const p = riding ? state.worm.position : state.player.position;

      // Sight rule, twice a second.
      sightTimer -= dt;
      if (sightTimer <= 0) {
        sightTimer = 0.5;
        for (const b of obj.beacons) {
          if (b.known) continue;
          if ((b.x - p.x) ** 2 + (b.z - p.z) ** 2 < SIGHT_RADIUS * SIGHT_RADIUS) {
            b.known = true;
            events.emit('ui:toast', { text: b.name });
          }
        }
      }

      // Edge of the chart: say so once on the way out (again only after coming back in).
      const half = world.CHART_HALF ?? Infinity;
      const out = Math.max(Math.abs(p.x), Math.abs(p.z));
      if (!beyondChart && out > half) {
        beyondChart = true;
        events.emit('ui:toast', { text: 'Beyond the chart. The beacons lie behind you.' });
      } else if (beyondChart && out < half - 200) {
        beyondChart = false;
      }

      // Region entry: dominant region changed and held for REGION_HOLD seconds.
      const r = world.regionAt(p.x, p.z);
      const idx = dominantIndex(r.weights);
      if (idx === regionIndex) {
        pendingRegion = -1;
      } else if (idx !== pendingRegion) {
        pendingRegion = idx;
        pendingTime = 0;
      } else {
        pendingTime += dt;
        if (pendingTime >= REGION_HOLD) {
          regionIndex = idx;
          pendingRegion = -1;
          events.emit('region:enter', { id: REGIONS[idx].id, name: REGIONS[idx].name });
        }
      }
    },
    dispose() {
      offStart();
      offLit();
    },
  };
}
