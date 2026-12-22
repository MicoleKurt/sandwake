import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createFarRanges, RANGE_DIST } from '../src/world/sky/farRanges.js';
import { createLightState, evaluateLight } from '../src/world/lightTable.js';

function ranges(elev) {
  const v = () => ({ value: new THREE.Vector3() });
  const ctx = { scene: new THREE.Scene(), quality: { name: 'high' } };
  const f = createFarRanges(ctx, { uHorizon: v(), uHorizonSun: v(), uSunDir: v(), uStorm: { value: 0 } });
  const L = evaluateLight(elev, 0, 0, createLightState());
  f.update(Object.assign(new THREE.PerspectiveCamera(), { far: 6000 }), L, 1, elev);
  return { f, L, u: f.mesh.material.uniforms };
}

describe('far dune ranks (no fog strip under the ranges)', () => {
  it('take more of their own colour by day, and keep the low sun as it was', () => {
    expect(ranges(55).u.uSandK.value).toBeGreaterThan(1.1);
    expect(ranges(8).u.uSandK.value).toBeCloseTo(0.75, 5);
  });
  it('the end of the streamed land still has exactly the near rank\'s foot colour', () => {
    for (const elev of [8, 20, 55]) {
      const { f, L, u } = ranges(elev);
      const k = 0.65 * u.uSandK.value * Math.exp(-0.35 * L.betaDust * RANGE_DIST[4]) * (1 + 1.6 * L.night);
      expect(f.end.w).toBeCloseTo(Math.min(k, 0.9), 6);
      expect(f.end.x).toBeCloseTo(u.uToneSand.value.x, 6);
    }
  });
});

describe('sand waves in the middle distance', () => {
  it('are compiled on Medium and up only, so Low pays nothing', () => {
    const src = readFileSync(new URL('../src/world/sandMaterial.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const lines = src.split('\n');
    const stack = [];
    let seen = 0;
    for (const l of lines) {
      if (/^#(if|ifdef|ifndef)\b/.test(l)) stack.push(l);
      else if (/^#endif/.test(l)) stack.pop();
      if (/swF3|swWave|swR3/.test(l)) {
        seen++;
        expect(stack.some((s) => s.includes('SW_Q >= 1')), l).toBe(true);
      }
    }
    expect(seen).toBeGreaterThan(4);
  });
});
