// The cape never cuts through the legs, back or saddle: idle, walk, sprint, sharp turns,
// a stomp, the mount lunge and a kneeling ride at 62 m/s on a moving saddle.
import { describe, it, expect } from 'vitest';
import { makeCape, drive, SECTOR } from './cape-helpers.js';

/** Deepest penetration of a free particle into the sim's current (last substep) shapes. */
function depth(sim) {
  let worst = -1;
  const { pos, invMass, capsW, spheresW } = sim;
  for (let i = 0; i < sim.n; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    for (let s = 0; s < sim.capsuleCount; s++) {
      const o = s * 7;
      const hx = capsW[o + 3] - capsW[o], hy = capsW[o + 4] - capsW[o + 1], hz = capsW[o + 5] - capsW[o + 2];
      const bl = hx * hx + hy * hy + hz * hz;
      let t = bl > 0 ? ((pos[k] - capsW[o]) * hx + (pos[k + 1] - capsW[o + 1]) * hy + (pos[k + 2] - capsW[o + 2]) * hz) / bl : 0;
      t = Math.min(1, Math.max(0, t));
      const d = Math.hypot(pos[k] - capsW[o] - hx * t, pos[k + 1] - capsW[o + 1] - hy * t, pos[k + 2] - capsW[o + 2] - hz * t);
      worst = Math.max(worst, capsW[o + 6] - d);
    }
    for (let s = 0; s < sim.sphereCount; s++) {
      const o = s * 4;
      const d = Math.hypot(pos[k] - spheresW[o], pos[k + 1] - spheresW[o + 1], pos[k + 2] - spheresW[o + 2]);
      worst = Math.max(worst, spheresW[o + 3] - d);
    }
    if (sim.hasGround) {
      const g = sim.groundW;
      const h = (pos[k] - g.x) * g.nx + (pos[k + 1] - g.y) * g.ny + (pos[k + 2] - g.z) * g.nz;
      worst = Math.max(worst, -h);
    }
  }
  return worst;
}

/** Free (untied) particles stay behind the frontal plane's wedge. */
function behind(sim, sec) {
  let worst = -1;
  const cl = Math.cos(sec.lo);
  for (let i = 0; i < sim.n; i++) {
    if (sim.invMass[i] === 0 || !sim.sectorMask[i]) continue;
    const k = i * 3;
    const dx = sim.pos[k] - sec.x;
    const dz = sim.pos[k + 2] - sec.z;
    const f = dx * sec.fx + dz * sec.fz;
    const rad = Math.hypot(dx, dz);
    worst = Math.max(worst, f - rad * cl);
  }
  return worst;
}

function run(opts) {
  const cape = makeCape();
  let worst = -1;
  let front = -1;
  drive(cape, {
    seconds: 4,
    legs: true,
    dtOf: () => 1 / 60,
    ...opts,
    hook: (t, f, c, dt) => {
      opts.hook?.(t, f, c, dt);
      if (t > 0.3) {
        worst = Math.max(worst, depth(c.sim));
        front = Math.max(front, behind(c.sim, f.sector));
      }
    },
  });
  // Measured after each step through the hook of the next frame; check the last state too.
  worst = Math.max(worst, depth(cape.sim));
  return { worst, front };
}

const cases = {
  idle: {},
  walk: { v: () => 4.25 },
  sprint: { v: () => 7.65 },
  'sharp turns': {
    v: () => 7.65,
    hook: (t, f) => {
      f.omega[1] = Math.sin(t * 4) > 0 ? 9 : -9;
    },
  },
  stomp: {
    v: () => 2,
    hook: (t, f, cape) => {
      // The pelvis drops 0.25 m in 0.1 s and comes back, once a second.
      const ph = t % 1;
      const drop = ph < 0.1 ? (ph / 0.1) * 0.25 : ph < 0.4 ? 0.25 * (1 - (ph - 0.1) / 0.3) : 0;
      for (let i = 0; i < cape.ties.length; i++) f.anchors[i * 3 + 1] = cape.rest[cape.ties[i] * 3 + 1] - drop;
      for (let s = 0; s < f.capsuleCount; s++) {
        f.capsules[s * 7 + 1] -= drop * (s === 0 ? 1 : 0.5);
        f.capsules[s * 7 + 4] -= drop * (s === 0 ? 1 : 0.5);
      }
    },
  },
  'mount lunge': {
    hook: (t, f) => {
      // The root pitches forward 0 to 35 degrees and lunges at 6 m/s.
      const a = Math.min(1, t / 1.5) * 0.61;
      f.gravity[1] = -9.81 * Math.cos(a);
      f.gravity[2] = -9.81 * Math.sin(a);
      f.vel[1] = t > 1 && t < 1.4 ? 3 : 0;
      f.vel[2] = t > 1 && t < 1.4 ? -6 : -f.vel[2];
      f.omega[0] = t < 1.5 ? -0.4 : 0;
    },
  },
  'kneeling ride at 62 m/s': {
    v: () => 62,
    wind: [8, 0, 3],
    hook: (t, f) => {
      // Kneeling: thighs forward, shins back along a saddle that heaves under the body.
      const y = 0.32 + 0.05 * Math.sin(t * 5);
      f.ground.y = y;
      f.ground.nx = 0.08 * Math.sin(t * 3);
      f.ground.ny = Math.sqrt(1 - f.ground.nx * f.ground.nx);
      for (let s = 0; s < 2; s++) {
        const x = s ? 0.09 : -0.09;
        f.capsules.set([x, 0.75, 0, x, y + 0.1, -0.3, 0.08], (1 + s * 2) * 7);
        f.capsules.set([x, y + 0.1, -0.3, x, y + 0.05, 0.12, 0.07], (2 + s * 2) * 7);
      }
    },
  },
};

describe('cape collisions', () => {
  for (const [name, o] of Object.entries(cases)) {
    it(`${name}: no particle inside the body or under the ground, cloak behind the frontal plane`, () => {
      const { worst, front } = run(o);
      expect(worst).toBeLessThan(0.001);
      expect(front).toBeLessThan(1e-4);
    });
  }

  it('the sector wedge in the helper faces forward', () => {
    expect(SECTOR.fz).toBe(-1);
  });
});
