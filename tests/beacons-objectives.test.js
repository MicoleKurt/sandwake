import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createEvents } from '../src/core/events.js';
import {
  FINALE_CLOSE_AT,
  FINALE_COMPLETE_AT,
  countLit,
  createObjectiveSystem,
  dominantIndex,
  finaleSteps,
  initialKnown,
  restoreObjectives,
  revealAfterLit,
  revealToast,
  serializeObjectives,
} from '../src/game/objectives.js';
import { BEACON_SITES, regionAt } from '../src/world/heightfield.js';

const fresh = () => BEACON_SITES.map((b) => ({ id: b.id, name: b.name, x: b.x, z: b.z, known: false, lit: false }));

describe('knowledge rules', () => {
  it('starts with Ember Reed known, else with the spire nearest First Camp', () => {
    const b = fresh();
    expect(b[initialKnown(b)].id).toBe('ember-reed');
    const rest = b.filter((e) => e.id !== 'ember-reed');
    const d = rest.map((e) => Math.hypot(e.x, e.z));
    expect(d[initialKnown(rest)]).toBe(Math.min(...d));
  });

  it('reveals the two nearest unknown spires on lighting, all known after three', () => {
    const b = fresh();
    b[initialKnown(b)].known = true;
    for (let round = 0; round < 3; round++) {
      const lit = b.findIndex((e) => e.known && !e.lit);
      b[lit].lit = true;
      const reveal = revealAfterLit(b, lit);
      const unknown = b.map((e, k) => k).filter((k) => !b[k].known);
      const dist = (k) => Math.hypot(b[k].x - b[lit].x, b[k].z - b[lit].z);
      const sorted = unknown.sort((p, q) => dist(p) - dist(q) || p - q).slice(0, 2);
      expect(reveal).toEqual(sorted);
      for (const k of reveal) b[k].known = true;
    }
    expect(b.every((e) => e.known)).toBe(true);
    expect(countLit(b)).toBe(3);
  });

  it('words the reveal toast by count', () => {
    expect(revealToast(2)).toMatch(/Two more/);
    expect(revealToast(1)).toMatch(/Another/);
    expect(revealToast(0)).toBeNull();
  });

  it('finds the dominant region', () => {
    expect(dominantIndex([0.1, 0.7, 0.2])).toBe(1);
  });
});

describe('persistence', () => {
  it('round-trips through serialize and restore', () => {
    const a = { beacons: fresh(), litCount: 0, complete: false };
    a.beacons[2].lit = true;
    a.beacons[2].known = true;
    a.beacons[5].known = true;
    const data = JSON.parse(JSON.stringify(serializeObjectives(a)));
    const b = { beacons: fresh(), litCount: 0, complete: false };
    restoreObjectives(b, data);
    expect(b.beacons).toEqual(a.beacons);
    expect(b.litCount).toBe(1);
    expect(b.complete).toBe(false);
  });

  it('never trusts a complete flag without seven lit spires', () => {
    const b = { beacons: fresh(), litCount: 0, complete: false };
    restoreObjectives(b, { lit: ['low-hum'], known: [], complete: true });
    expect(b.complete).toBe(false);
  });
});

describe('finale schedule', () => {
  it('fires each step exactly once as the clock passes it', () => {
    let complete = 0;
    let close = 0;
    let t = 0;
    while (t < FINALE_CLOSE_AT + 5) {
      const s = finaleSteps(t, t + 0.016);
      complete += s.complete ? 1 : 0;
      close += s.close ? 1 : 0;
      t += 0.016;
    }
    expect(complete).toBe(1);
    expect(close).toBe(1);
    expect(finaleSteps(FINALE_COMPLETE_AT - 0.01, FINALE_COMPLETE_AT).complete).toBe(true);
  });
});

/** Minimal context for the objective system (no renderer). */
function makeCtx() {
  const events = createEvents();
  const ctx = {
    events,
    world: { regionAt },
    systems: {},
    state: {
      mode: 'foot',
      player: { position: new THREE.Vector3(0, 0, 0) },
      worm: { present: false, position: new THREE.Vector3() },
      objectives: { beacons: fresh(), litCount: 0 },
    },
  };
  return ctx;
}

describe('objective system', () => {
  it('resets on a fresh start, reveals on lighting and runs the finale once', () => {
    const ctx = makeCtx();
    const sys = createObjectiveSystem(/** @type {any} */ (ctx));
    const log = [];
    for (const name of ['game:complete', 'ui:toast', 'region:enter']) ctx.events.on(name, (e) => log.push([name, e]));
    ctx.events.emit('game:start', { continued: false });
    const o = ctx.state.objectives;
    expect(o.beacons.filter((b) => b.known).length).toBe(1);

    for (const b of o.beacons) {
      b.lit = true;
      ctx.events.emit('beacon:lit', { id: b.id, litCount: countLit(o.beacons), total: 7 });
    }
    expect(o.complete).toBe(true);
    expect(o.litCount).toBe(7);
    for (let i = 0; i < 60 * 45; i++) sys.update(1 / 60);
    expect(log.filter(([n]) => n === 'game:complete').length).toBe(1);
    const toasts = log.filter(([n]) => n === 'ui:toast').map(([, e]) => e.text);
    expect(toasts).toContain('All seven are singing.');
    expect(toasts).toContain('The sands are awake. Ride on.');
    expect(log.some(([n, e]) => n === 'region:enter' && e.id === 'erg')).toBe(true);
  });

  it('marks an unknown spire seen within 500 m', () => {
    const ctx = makeCtx();
    const sys = createObjectiveSystem(/** @type {any} */ (ctx));
    ctx.events.emit('game:start', { continued: false });
    const target = ctx.state.objectives.beacons.find((b) => !b.known);
    ctx.state.player.position.set(target.x + 300, 0, target.z);
    sys.update(0.6);
    expect(target.known).toBe(true);
  });

  it('a save between the seventh wake and the finale is not complete; Continue plays the finale', () => {
    const ctx = makeCtx();
    const sys = createObjectiveSystem(/** @type {any} */ (ctx));
    ctx.events.emit('game:start', { continued: false });
    const o = ctx.state.objectives;
    for (const b of o.beacons) ctx.events.emit('beacon:lit', { id: b.id, litCount: 0, total: 7 });
    expect(o.litCount).toBe(7);
    // Saved straight after the seventh wake: the finale has not fired yet.
    const early = sys.serialize();
    expect(early.complete).toBe(false);
    // Continue from that save in a fresh session: the finale runs.
    const ctx2 = makeCtx();
    const sys2 = createObjectiveSystem(/** @type {any} */ (ctx2));
    const log = [];
    ctx2.events.on('game:complete', () => log.push(1));
    sys2.restore(early);
    ctx2.events.emit('game:start', { continued: true });
    for (let i = 0; i < 60 * 45; i++) sys2.update(1 / 60);
    expect(log.length).toBe(1);
    expect(sys2.serialize().complete).toBe(true);
    // And a save from after the finale restores as complete without replaying it.
    const ctx3 = makeCtx();
    const sys3 = createObjectiveSystem(/** @type {any} */ (ctx3));
    const log3 = [];
    ctx3.events.on('game:complete', () => log3.push(1));
    sys3.restore(sys2.serialize());
    for (let i = 0; i < 60 * 45; i++) sys3.update(1 / 60);
    expect(log3.length).toBe(0);
  });

  it('keeps progress on a continued start', () => {
    const ctx = makeCtx();
    const sys = createObjectiveSystem(/** @type {any} */ (ctx));
    sys.restore({ lit: ['salt-bell'], known: ['salt-bell', 'rib-lantern'], complete: false });
    ctx.events.emit('game:start', { continued: true });
    expect(sys.serialize()).toEqual({ lit: ['salt-bell'], known: ['salt-bell', 'rib-lantern'], complete: false });
  });
});
