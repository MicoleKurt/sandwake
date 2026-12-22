// v2-props C1.1: the relaxed ridge-shelter cloth.
import { describe, it, expect } from 'vitest';
import { relaxShelterCloth } from '../src/world/props/camp.js';
import { FIRST_CAMP } from '../src/world/heightfield.js';

function setup(NU, NV) {
  const p1 = [1.4, -8.6, 2.05];
  const p2 = [4.3, -7.2, 1.95];
  const lx = p2[0] - p1[0];
  const lz = p2[1] - p1[1];
  const ll = Math.hypot(lx, lz);
  const dir = [lx / ll, lz / ll];
  const over = 0.45;
  const cw = ll + 2 * over;
  const ground = () => 0;
  const ridgeAt = (u) => {
    const s = u * cw - over;
    return [p1[0] + dir[0] * s, p1[2] + (p2[2] - p1[2]) * (s / ll), p1[1] + dir[1] * s];
  };
  const ropeSag = (u) => {
    const t = (u * cw - over) / ll;
    return t > 0 && t < 1 ? 0.6 * t * (1 - t) : 0;
  };
  return { NU, NV, cw, cd: 3.6, vR: 2.15 / 3.6, over, ll, ridgeAt, ropeSag, wv: [-lz / ll, lx / ll], ground, seed: 1 };
}

describe('v2-props C1.1: shelter cloth', () => {
  it('is deterministic, finite and quick to relax (Medium and Low grids)', () => {
    for (const [NU, NV] of [[48, 36], [22, 16]]) {
      // CPU time of this process, the faster of two runs: wall time read 0.7 to 2.1 s when other
      // tools held every core (the bound itself is unchanged).
      const cpu = () => process.cpuUsage().user / 1000;
      const t0 = cpu();
      const a = relaxShelterCloth(setup(NU, NV));
      const t1 = cpu();
      const b = relaxShelterCloth(setup(NU, NV));
      const ms = Math.min(t1 - t0, cpu() - t1);
      expect(a.pos).toEqual(b.pos);
      expect(a.pos.length).toBe((NU + 1) * (NV + 1) * 3);
      expect(a.pos.every(Number.isFinite)).toBe(true);
      // A one-off at camp build (machine may be busy): generous bound.
      expect(ms).toBeLessThan(400);
    }
  });

  it('sags along the ridge between the poles and scallops the windward hem', () => {
    const o = setup(48, 36);
    const r = relaxShelterCloth(o);
    const W1 = 49;
    const jR = Math.round(o.vR * 36);
    const iA = Math.round((o.over / o.cw) * 48);
    const iB = Math.round(((o.over + o.ll) / o.cw) * 48);
    const iM = Math.round((iA + iB) / 2);
    const y = (i, j) => r.pos[(j * W1 + i) * 3 + 1];
    const line = (y(iA, jR) + y(iB, jR)) / 2;
    const sag = line - y(iM, jR);
    expect(sag).toBeGreaterThan(0.1);
    expect(sag).toBeLessThan(0.3);
    // Windward hem: between ties it hangs below them (not one straight line).
    const tieY = 0.5;
    const between = y(Math.round((iA + iM) / 2), 0);
    expect(tieY - between).toBeGreaterThan(0.04);
    // Every point clear of the rock, and the hem near the ties at 0.5 m.
    for (let k = 1; k < r.pos.length; k += 3) expect(r.pos[k]).toBeGreaterThanOrEqual(0.03 - 1e-9);
    expect(r.ties.wind).toHaveLength(3);
    expect(r.ties.lee).toHaveLength(2);
    for (const t of r.ties.lee) expect(t[1]).toBeCloseTo(1.5, 5);
    // World coordinates.
    expect(Math.abs(r.pos[0] - FIRST_CAMP.x - 1)).toBeLessThan(5);
  });
});
