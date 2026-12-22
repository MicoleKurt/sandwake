// 600 frames of the cape's per-frame work (solver, surface, fold field) create no typed
// arrays: nothing for the garbage collector on phones.
import { describe, it, expect } from 'vitest';
import { makeCape, SECTOR } from './cape-helpers.js';
import { stepCapeSim } from '../src/player/cape/sim.js';
import { createSurface, fillPadded, evalSurface } from '../src/player/cape/surface.js';
import { createDrape, applyDrape } from '../src/player/body/drape.js';

const KINDS = ['Float32Array', 'Float64Array', 'Uint16Array', 'Uint32Array', 'Int32Array', 'Uint8Array'];

describe('cape allocations', () => {
  it('600 frames allocate no typed arrays', () => {
    const cape = makeCape();
    const { sim } = cape;
    const S = createSurface(sim.cols, sim.rows, 4);
    const out = new Float32Array(S.ns * 3);
    const nrm = new Float32Array(S.ns * 3);
    const D = createDrape({ upCols: S.upCols, upRows: S.upRows, rows: sim.rows, cols: sim.cols, vPin: 3 / 13 });
    const restSeg = new Float32Array(sim.rows * (sim.cols - 1)).fill(0.05);
    const ref = { cols: sim.cols, rows: sim.rows, pos: sim.render, time: 0 };
    const f = { anchors: cape.anchors, capsules: Float32Array.from([0, 0.9, 0, 0, 1.4, 0, 0.14]), capsuleCount: 1, ground: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 }, vel: [0, 0, -7.65], omega: [0, 0.5, 0], wind: [1, 0, 0.4], gravity: [0, -9.81, 0], sector: SECTOR };
    const frame = (i) => {
      stepCapeSim(sim, 1 / 60 + (i % 3) * 0.002, f);
      fillPadded(S, sim.render);
      evalSurface(S, out, nrm, 1);
      ref.time = sim.time;
      applyDrape(D, ref, restSeg, S.upCols, S.upRows, out, nrm, 1);
    };
    for (let i = 0; i < 30; i++) frame(i);
    const saved = {};
    let made = 0;
    for (const k of KINDS) {
      saved[k] = globalThis[k];
      globalThis[k] = new Proxy(saved[k], {
        construct(T, args) {
          made++;
          return Reflect.construct(T, args);
        },
      });
    }
    try {
      for (let i = 0; i < 600; i++) frame(i);
    } finally {
      for (const k of KINDS) globalThis[k] = saved[k];
    }
    expect(made).toBe(0);
  });
});
