import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { FURROW, furrowAmp, furrowSlump, furrowProfile, createFurrow } from '../src/worm/wormFurrow.js';
import { buildPoseSpine } from '../src/worm/devPose.js';
import { SPINE_NODES, SPINE_DS } from '../src/worm/wormMaterial.js';
import { WORM } from '../src/worm/wormSim.js';

// The ploughed furrow (docs/notes/v2-worm.md step 2): real sand relief laid in world-fixed
// stations; the shader raises it by the distance to the hull.

const HALF = 1.06 * WORM.R_TRUNK * 0.99;
const tilted = (x, z) => 0.12 * x - 0.08 * z + 40;

function makeCtx(heightAt, preset = 'high') {
  const h = {};
  const look = {
    createSandPropMaterial: () => Object.assign(new THREE.MeshStandardMaterial(), { defines: { SW_Q: 2 } }),
    sampleLook: (_x, _z, out) => {
      out.look[1] = 0.4;
      out.surf[2] = 0.5;
      out.surf[3] = 0.25;
      return out;
    },
  };
  return {
    scene: new THREE.Scene(),
    world: { heightAt },
    events: { on: (n, f) => ((h[n] ||= []).push(f), () => {}), emit: (n) => (h[n] || []).forEach((f) => f()) },
    quality: { preset },
    systems: { world: { terrain: { look, material: { uniforms: { uWakePoints: { value: [] } } } } } },
    state: { mode: 'riding', player: { position: new THREE.Vector3() } },
  };
}
const noise = new THREE.DataTexture(new Uint8Array(4), 1, 1);
const drive = (heightAt, dist, o = {}) => {
  const ctx = makeCtx(heightAt, o.preset);
  const f = createFurrow(ctx, { noise });
  const spine = new Float32Array(SPINE_NODES * 12);
  const v = o.v ?? 32;
  const src = { spine, speed: v, emergence: 0.5 };
  for (let d = 0; d <= dist; d += v / 30) {
    buildPoseSpine(heightAt, { pose: 'cruise', hx: Math.sin(0.7) * d, hz: Math.cos(0.7) * d, heading: 0.7, emergence: 0.5 }, spine);
    f.update(1 / 30, src);
  }
  return { ctx, f, src, spine };
};

describe('furrow profile', () => {
  it('leans sand on the hull and stands a berm 1.2 to 2.6 m high a few metres out at cruise', () => {
    const amp = furrowAmp(WORM.V_CRUISE);
    expect(amp).toBeCloseTo(1, 6);
    expect(furrowProfile(0, 0, amp, 0, 0.5, 0.5)).toBeGreaterThan(0.8);
    let best = 0;
    let at = 0;
    for (let d = 0; d < 16; d += 0.1) {
      const h = furrowProfile(d, d, amp, 0, 0.5, 0.5);
      if (h > best && d > 2) [best, at] = [h, d];
    }
    expect(best).toBeGreaterThan(1.2);
    expect(best).toBeLessThan(2.6);
    expect(at).toBeGreaterThan(3);
    expect(at).toBeLessThan(7);
    expect(furrowProfile(FURROW.TOE[1], FURROW.TOE[1], amp, 0, 0.5, 0.5)).toBe(0);
  });
  it('is lower at rest, higher round the bow, and never steeper than sand can stand', () => {
    const peak = (amp, bow) => Math.max(...Array.from({ length: 150 }, (_, i) => furrowProfile(i / 10, i / 10, amp, bow, 0.5, 0.5)));
    expect(peak(0, 0)).toBeLessThan(0.7);
    expect(peak(1, 1)).toBeGreaterThan(peak(1, 0) + 0.5);
    for (const bow of [0, 1]) {
      for (let d = 0; d < 15; d += 0.05) {
        const s = Math.abs(furrowProfile(d + 0.05, d + 0.05, 1.25, bow, 0.7, 0.5) - furrowProfile(d, d, 1.25, bow, 0.7, 0.5)) / 0.05;
        // 34 degrees, with a little room where the two slopes blend.
        expect(s).toBeLessThan(0.7);
      }
    }
  });
  it('slumps to under 60 % in 20 s, under 30 % in 60 s, and is gone at 120 s', () => {
    expect(furrowSlump(0)).toBe(1);
    expect(furrowSlump(20)).toBeLessThan(0.6);
    expect(furrowSlump(60)).toBeLessThan(0.3);
    expect(furrowSlump(FURROW.GONE_T)).toBe(0);
  });
});

describe('furrow strip', () => {
  it('lays every point on the terrain, across a slope, and faces up', () => {
    const { f } = drive(tilted, 300);
    const P = f.attributes.position.array;
    const S = f.attributes.aSt.array;
    const A = f.across;
    expect(f.count).toBeGreaterThan(200);
    let seen = 0;
    for (let i = 0; i < P.length / 3; i++) {
      if (S[i * 4 + 3] !== 1) continue;
      seen++;
      expect(Math.abs(P[i * 3 + 1] - tilted(P[i * 3], P[i * 3 + 2]))).toBeLessThan(1e-2);
    }
    expect(seen).toBeGreaterThan(200 * A);
    const g = f.mesh.geometry;
    const I = g.index.array;
    const { start, count } = g.drawRange;
    expect(count).toBe((f.count - 1) * (A - 1) * 6);
    let bad = 0;
    for (let k = start; k < start + count; k += 3) {
      const [a, b, c] = [I[k] * 3, I[k + 1] * 3, I[k + 2] * 3];
      const ny = (P[b + 2] - P[a + 2]) * (P[c] - P[a]) - (P[b] - P[a]) * (P[c + 2] - P[a + 2]);
      if (ny < 0) bad++;
    }
    expect(bad).toBe(0);
    // The slope stored per point is the ground's.
    const G = f.attributes.aGrad.array;
    const k = Math.floor(f.count / 2) * A + 4;
    expect(Math.abs(G[k * 2] - 0.12)).toBeLessThan(0.03);
    expect(Math.abs(G[k * 2 + 1] + 0.08)).toBeLessThan(0.03);
    f.dispose();
  });
  it('reaches ahead of the snout, keeps station spacing, and follows distance', () => {
    const { f, spine } = drive(tilted, 200);
    const S = f.attributes.aSt.array;
    let max = -Infinity;
    for (let i = 0; i < f.count; i++) max = Math.max(max, S[i * f.across * 4]);
    const head = f.uniforms.uFwD.value;
    expect(max - head).toBeGreaterThan(FURROW.AHEAD - 2 * FURROW.STEP);
    expect(max - head).toBeLessThan(FURROW.AHEAD + 2 * FURROW.STEP);
    expect(head).toBeGreaterThan(190);
    expect(head).toBeLessThan(215);
    expect(f.uniforms.uFwHead.value.x).toBeCloseTo(spine[0], 3);
    f.dispose();
  });
  it('samples only new ground: a cruising frame costs at most two rows of heights', () => {
    let calls = 0;
    const count = (x, z) => (calls++, tilted(x, z));
    const { f, src, spine } = drive(count, 120);
    let worst = 0;
    for (let k = 1; k < 30; k++) {
      const d = 120 + (32 / 60) * k;
      buildPoseSpine(tilted, { pose: 'cruise', hx: Math.sin(0.7) * d, hz: Math.cos(0.7) * d, heading: 0.7, emergence: 0.5 }, spine);
      calls = 0;
      f.update(1 / 60, src);
      worst = Math.max(worst, calls);
    }
    expect(worst).toBeLessThanOrEqual(2 * f.across);
    f.dispose();
  });
  it('clears round the Caller on foot, also on a track the Waker has left', () => {
    const { ctx, f, src } = drive(tilted, 60);
    const at = f.uniforms.uFwCaller.value;
    expect(at.z).toBe(0); // riding: nothing is cleared
    ctx.state.mode = 'foot';
    ctx.state.player.position.set(7, 0, 9);
    f.update(1 / 60, src);
    expect(at.toArray()).toEqual([7, 9, 1]);
    ctx.state.player.position.set(70, 0, 90);
    f.update(1 / 60, null);
    expect(f.mesh.visible).toBe(true);
    expect(at.toArray()).toEqual([70, 90, 1]);
    // Drawn over his prints (2) and ground shadow (3), so they show through where it thins.
    expect(f.mesh.renderOrder).toBeGreaterThan(3);
    f.dispose();
  });

  it('starts a new strip after a jump and clears on reset', () => {
    const { f, src, spine } = drive(tilted, 60);
    const before = f.count;
    buildPoseSpine(tilted, { pose: 'cruise', hx: 5000, hz: 5000, heading: 2, emergence: 0.5 }, spine);
    f.update(1 / 60, src);
    expect(before).toBeGreaterThan(100);
    expect(f.mesh.visible).toBe(true);
    const P = f.attributes.position.array;
    const S = f.attributes.aSt.array;
    // Nothing of the old strip is left in the drawn range.
    const I = f.mesh.geometry.index.array;
    const { start, count } = f.mesh.geometry.drawRange;
    for (let k = start; k < start + count; k += 97) expect(P[I[k] * 3]).toBeGreaterThan(3000);
    // The rows fill in over the next frames.
    for (let i = 0; i < 40; i++) f.update(1 / 60, src);
    let todo = 0;
    for (let k = start; k < start + count; k++) if (S[I[k] * 4 + 3] === 0) todo++;
    expect(todo).toBe(0);
    f.reset();
    expect(f.count).toBe(0);
    expect(f.mesh.visible).toBe(false);
    f.dispose();
  });
  it('is thinner on Low and swaps grids on a quality change; the trench fits the trunk', () => {
    const low = drive(tilted, 30, { preset: 'low' });
    const high = drive(tilted, 30);
    expect(low.f.across).toBeLessThan(0.7 * high.f.across);
    expect(low.f.mesh.castShadow).toBe(false);
    expect(high.f.mesh.castShadow).toBe(true);
    low.ctx.quality.preset = 'high';
    low.ctx.events.emit('quality:change');
    expect(low.f.across).toBe(high.f.across);
    expect(FURROW.TRENCH).toBeCloseTo(HALF, 6);
    expect(FURROW.COUNT * FURROW.STEP).toBeGreaterThan(WORM.LENGTH + 300);
    expect(SPINE_DS).toBeGreaterThan(0);
    low.f.dispose();
    high.f.dispose();
  });
});
