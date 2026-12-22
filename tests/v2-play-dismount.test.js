import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  callerRight, wantedSide, chooseSide, landingBlocked, createDismountPath, planDismountPath, dismountPathAt,
  dismountEase, SECTION, DISMOUNT_OUT, RELEASE,
} from '../src/rideRig/dismountSide.js';
import { dismountPose, dismountTurn } from '../src/rideRig/dismountPose.js';
import { rigStateFor, STOW_END } from '../src/rideRig/rideRigSystem.js';
import { createRideSystem, DISMOUNT_TIME, DISMOUNT_TEXT } from '../src/game/ride.js';
import { serialize, safeSpot } from '../src/core/save.js';

const UP = { x: 0, y: 1, z: 0 };

describe('v2-play: which side', () => {
  it('callerRight is forward x up: -x for heading 0, and follows the heading', () => {
    const r = { x: 0, y: 0, z: 0 };
    callerRight({ x: 0, y: 0, z: 1 }, UP, 0, r);
    expect(r.x).toBeCloseTo(-1);
    expect(r.z).toBeCloseTo(0);
    const h = 0.7;
    callerRight({ x: Math.sin(h), y: 0.2, z: Math.cos(h) }, UP, h, r);
    expect(r.x).toBeCloseTo(-Math.cos(h));
    expect(r.z).toBeCloseTo(Math.sin(h));
    // The saddle on its nose: the heading decides.
    callerRight({ x: 0, y: 1, z: 0 }, UP, h, r);
    expect(r.x).toBeCloseTo(-Math.cos(h));
  });

  it('keys beat the camera, the camera beats the default', () => {
    expect(wantedSide(1, -5)).toBe(1);
    expect(wantedSide(-1, 5)).toBe(-1);
    expect(wantedSide(0, -5)).toBe(-1);
    expect(wantedSide(0, 5)).toBe(1);
    expect(wantedSide(0, 0.2)).toBe(1);
    expect(wantedSide(0.1, -5)).toBe(-1);
  });

  it('a blocked side gives way to the other; with both blocked the roomier one', () => {
    expect(chooseSide(1, false, false, 9, 600)).toBe(1);
    expect(chooseSide(-1, false, false, 600, 9)).toBe(-1);
    expect(chooseSide(1, true, false, 600, 9)).toBe(-1);
    expect(chooseSide(-1, false, true, 9, 600)).toBe(1);
    expect(chooseSide(1, true, true, 2, 3)).toBe(-1);
    expect(chooseSide(-1, true, true, 3, 2)).toBe(1);
  });

  it('landingBlocked: open sand, wall, boulder, prop, water, slip face, drops', () => {
    const open = {
      heightAt: () => 0, surfaceAt: () => 'sand', rockDistance: () => 600, normalY: () => 1, standAt: () => 0, propNear: () => false,
    };
    const at = (o) => landingBlocked({ ...open, standAt: o.heightAt ?? open.standAt, ...o }, 26, 0, 1, 0, 0);
    expect(at({})).toBe('');
    expect(at({ rockDistance: () => 3 })).toBe('rock');
    expect(at({ standAt: () => 1 })).toBe('rock');
    expect(at({ propNear: () => true })).toBe('rock');
    expect(at({ surfaceAt: () => 'water' })).toBe('water');
    expect(at({ normalY: () => Math.cos(0.65) })).toBe('steep');
    expect(at({ heightAt: () => -12 })).toBe('steep');
    expect(at({ heightAt: () => 7 })).toBe('steep');
    expect(at({ heightAt: (x) => (x > 28 ? -5 : 0) })).toBe('steep');
    expect(at({ heightAt: (x) => (x < 24 ? 5 : 0) })).toBe('steep');
    // A gentle dune is fine.
    expect(at({ heightAt: (x) => 0.3 * (x - 26), normalY: () => Math.cos(0.3) })).toBe('');
  });
});

describe('v2-play: the way down', () => {
  it('stays on or outside the body, meets the landing, and runs without a jump', () => {
    const P = createDismountPath();
    const o = { x: 0, y: 0, on: 0, nx: 0, ny: 1 };
    // Landing level with the axis, and up to 8 m under and 6 m over the saddle's foot.
    for (const ly of [-14, -8, -4, 0, 4, 8]) {
      planDismountPath(P, DISMOUNT_OUT, ly);
      let px = 0;
      let py = SECTION.b;
      let step0 = 0;
      for (let k = 0; k <= 1.0001; k += 0.005) {
        dismountPathAt(P, k, o);
        const e = Math.hypot(o.x / SECTION.a, o.y / SECTION.b);
        expect(e).toBeGreaterThan(1 - 1e-6);
        const step = Math.hypot(o.x - px, o.y - py);
        if (k > 0.01) expect(Math.abs(step - step0)).toBeLessThan(0.05);
        expect(Math.hypot(o.nx, o.ny)).toBeCloseTo(1);
        step0 = step;
        px = o.x;
        py = o.y;
      }
      expect(o.x).toBeCloseTo(DISMOUNT_OUT);
      expect(o.y).toBeCloseTo(ly);
    }
    expect(dismountEase(0)).toBe(0);
    expect(dismountEase(1)).toBeCloseTo(1);
    for (let k = 0; k < 1; k += 0.05) expect(dismountEase(k + 0.05)).toBeGreaterThan(dismountEase(k));
  });

  it('the left pose is the mirror of the right one, and never rolls the same way', () => {
    const names = [
      'pelX', 'pelY', 'pelZ', 'pelPitch', 'pelYaw', 'pelRoll', 'spPitch', 'spYaw', 'spRoll', 'chPitch', 'chYaw', 'chRoll',
      'nkPitch', 'hdPitch', 'hdYaw', 'hdRoll', 'shLp', 'shLr', 'shLy', 'elL', 'wrLp', 'wrLr', 'shRp', 'shRr', 'shRy', 'elR', 'wrRp', 'wrRr',
      'breath', 'fLx', 'fLy', 'fLz', 'fRx', 'fRy', 'fRz', 'toeL', 'toeR', 'gndL', 'gndR',
    ];
    const CH = Object.fromEntries(names.map((n, i) => [n, i]));
    const other = { sh: 1, el: 1, wr: 1, f: 1, toe: 1 };
    const mirrorOf = (n) => {
      const m = /^(sh|el|wr|f|toe)([LR])(.*)$/.exec(n);
      return m && other[m[1]] ? m[1] + (m[2] === 'L' ? 'R' : 'L') + m[3] : n;
    };
    const flips = (n) => ['pelX', 'pelYaw', 'pelRoll', 'spYaw', 'spRoll', 'chYaw', 'chRoll', 'hdYaw', 'hdRoll', 'fLx', 'fRx'].includes(n);
    for (const k of [0.05, 0.12, 0.3, 0.55, 0.8, 0.9, 1]) {
      const a = new Float32Array(names.length);
      const b = new Float32Array(names.length);
      dismountPose(a, CH, k, 1);
      dismountPose(b, CH, k, -1);
      for (const n of names) expect(b[CH[mirrorOf(n)]]).toBeCloseTo((flips(n) ? -1 : 1) * a[CH[n]], 6);
    }
    expect(dismountTurn(0, 0.7)).toBe(0);
    expect(dismountTurn(1, 0.7)).toBeCloseTo(0.7);
  });

  it('the hook on his side flies home first, both are stowed by STOW_END', () => {
    for (const off of [1, -1]) {
      expect(rigStateFor('dismounting', 0.1, off, off)).toBe('release');
      expect(rigStateFor('dismounting', 0.17, off, off)).toBe('stow');
      expect(rigStateFor('dismounting', 0.17, -off, off)).toBe('release');
      expect(rigStateFor('dismounting', 0.65, off, off)).toBe('belt');
      expect(rigStateFor('dismounting', 0.65, -off, off)).toBe('stow');
      for (const s of [1, -1]) expect(rigStateFor('dismounting', STOW_END, s, off)).toBe('belt');
    }
  });
});

/** The ride system on a stand-in world: a still Waker along +z with its saddle 18 m up. */
function rig({ moveX = 0, camX = 0, rock = () => 600, speed = 8 } = {}) {
  const heard = [];
  const keys = new Set();
  const w = {
    present: true, phase: 'ridden', heading: 0, speed, yawRate: 0, emergence: 0.5, position: new THREE.Vector3(0, 0, 76),
    saddle: new THREE.Vector3(0, SECTION.b, 0), saddleUp: new THREE.Vector3(0, 1, 0), saddleFwd: new THREE.Vector3(0, 0, 1),
  };
  const ctx = {
    camera: { position: new THREE.Vector3(camX, 25, -16) },
    quality: { preset: 'high' },
    input: { move: { x: moveX, y: 0 }, down: () => false, pressed: (c) => keys.delete(c) },
    events: { on: () => () => {}, emit: (type, payload) => heard.push([type, payload]) },
    world: {
      heightAt: () => 0, surfaceAt: () => 'sand', rockDistance: rock,
      normalAt: (x, z, o) => ((o.x = 0), (o.y = 1), (o.z = 0), o),
      seed: 1, time: { t: 0.5 },
    },
    systems: { worm: { setRidden() {}, setPhase() {} }, camera: { setMode() {} } },
    state: {
      mode: 'riding', worm: w, objectives: { beacons: [] },
      player: { position: new THREE.Vector3(), velocity: new THREE.Vector3(), yaw: Math.PI, onGround: true, surface: 'sand' },
    },
  };
  const sys = createRideSystem(ctx);
  sys.machine.state.phase = 'riding';
  sys.machine.state.t = 5;
  sys.machine.state.armed = true;
  const step = (dt = 1 / 60) => {
    sys.update(dt);
    w.saddle.z += w.speed * dt;
  };
  return { ctx, sys, heard, keys, step, w };
}

describe('v2-play: the ride system gets off on the chosen side', () => {
  const down = (o, during) => {
    const r = rig(o);
    r.keys.add('KeyE');
    r.step();
    during?.(r);
    const path = [];
    for (let i = 0; i < 200 && r.ctx.state.mode === 'riding'; i++) {
      r.step();
      if (r.ctx.state.mode === 'riding') path.push([...r.ctx.state.ride.dismount.root.toArray(), r.ctx.state.player.yaw]);
    }
    return { ...r, path };
  };

  it('D gets off on his right (-x at heading 0), A on his left, mirrored', () => {
    const R = down({ moveX: 1 });
    const L = down({ moveX: -1 });
    expect(R.ctx.state.ride.dismount.side).toBe(1);
    expect(L.ctx.state.ride.dismount.side).toBe(-1);
    expect(R.ctx.state.player.position.x).toBeCloseTo(-DISMOUNT_OUT, 3);
    expect(L.ctx.state.player.position.x).toBeCloseTo(DISMOUNT_OUT, 3);
    expect(R.path.length).toBe(L.path.length);
    for (let i = 0; i < R.path.length; i++) {
      expect(L.path[i][0]).toBeCloseTo(-R.path[i][0], 6);
      expect(L.path[i][1]).toBeCloseTo(R.path[i][1], 6);
      expect(L.path[i][2]).toBeCloseTo(R.path[i][2], 6);
      expect(L.path[i][3] - Math.PI).toBeCloseTo(-(R.path[i][3] - Math.PI), 6);
    }
    // He ends turned outward: the figure faces (-sin yaw, -cos yaw).
    expect(-Math.sin(R.ctx.state.player.yaw)).toBeLessThan(-0.5);
    expect(-Math.sin(L.ctx.state.player.yaw)).toBeGreaterThan(0.5);
    // Still moving outward and along with the Waker.
    expect(R.ctx.state.player.velocity.x).toBeLessThan(-1);
    expect(R.ctx.state.player.velocity.z).toBeCloseTo(0.3 * 8, 1);
    expect(R.heard.filter(([t]) => t === 'player:land').length).toBe(1);
    expect(R.heard.find(([t]) => t === 'ride:dismount')[1]).toEqual({ side: 1 });
    expect(L.heard.find(([t]) => t === 'ride:dismount')[1]).toEqual({ side: -1 });
  });

  it('no jump on the way: under 32 m/s, no frame over 0.8 m from the last', () => {
    const { path } = down({ moveX: 1 });
    for (let i = 1; i < path.length; i++) {
      const d = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1], path[i][2] - path[i - 1][2]);
      expect(d).toBeLessThan(0.8);
    }
  });

  it('with no key the camera decides', () => {
    expect(down({ camX: -4 }).ctx.state.ride.dismount.side).toBe(1);
    expect(down({ camX: 4 }).ctx.state.ride.dismount.side).toBe(-1);
  });

  it('a key pressed just after E still counts; one pressed later does not', () => {
    const early = down({ camX: -4 }, (r) => (r.ctx.input.move.x = -1));
    expect(early.ctx.state.ride.dismount.side).toBe(-1);
    const late = down({ camX: -4 }, (r) => {
      for (let i = 0; i < Math.ceil((RELEASE + 0.05) * 60); i++) r.step();
      r.ctx.input.move.x = -1;
    });
    expect(late.ctx.state.ride.dismount.side).toBe(1);
  });

  it('rock on the held side: the other side, and it says so', () => {
    const r = down({ moveX: 1, rock: (x) => (x < -10 ? 0 : 600) });
    expect(r.ctx.state.ride.dismount.side).toBe(-1);
    expect(r.heard.some(([t, p]) => t === 'ui:toast' && /rock on that side/i.test(p.text))).toBe(true);
  });

  it('a save while he slides stores the landing, not a point under the Waker', () => {
    const r = rig({ moveX: 1 });
    r.keys.add('KeyE');
    r.step();
    expect(r.sys.machine.state.phase).toBe('dismounting');
    const s = serialize(r.ctx, { now: 1 });
    const D = r.ctx.state.ride.dismount;
    expect(s.player.x).toBeCloseTo(D.landing.x, 1);
    expect(s.player.z).toBeCloseTo(D.landing.z, 1);
    expect(s.player.yaw).toBeCloseTo(D.yaw, 1);
    for (let i = 0; i < Math.ceil(DISMOUNT_TIME * 60) + 2; i++) r.step();
    expect(r.ctx.state.mode).toBe('foot');
    // While riding it is still the saddle.
    r.ctx.state.mode = 'riding';
    r.ctx.state.ride.phase = 'riding';
    expect(serialize(r.ctx, { now: 1 }).player.x).toBeCloseTo(r.w.saddle.x, 1);
  });

  it('the prompt tells how to choose', () => {
    expect(DISMOUNT_TEXT).toMatch(/dismount.*\bA\b.*\bD\b/i);
  });
});

describe('v2-play: old saves start on a safe spot', () => {
  const world = { heightAt: () => 0, surfaceAt: (x) => (x > 100 ? 'water' : 'sand'), normalAt: (x, z, o) => ((o.x = 0), (o.y = z > 100 ? 0.5 : 1), (o.z = 0), o) };
  it('keeps a good spot, leaves a spire, water, an apron and a steep face', () => {
    expect(safeSpot(world, [], null, 5, 5)).toEqual({ x: 5, z: 5 });
    const inSpire = safeSpot(world, [{ x: 0, z: 0 }], null, 1, 1);
    expect(Math.hypot(inSpire.x, inSpire.z)).toBeGreaterThanOrEqual(14);
    expect(safeSpot(world, [], null, 110, 0).x).toBeLessThanOrEqual(100);
    expect(safeSpot(world, [], null, 0, 110).z).toBeLessThanOrEqual(100);
    const apron = safeSpot(world, [], (x) => (Math.abs(x) < 20 ? 3 : 0), 0, 0);
    expect(Math.abs(apron.x)).toBeGreaterThanOrEqual(20);
  });
});
