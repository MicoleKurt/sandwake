import { describe, it, expect } from 'vitest';
import { buildHeightLevel, sampleLevels, marchShadow, bakeShadowMap, sunParams } from '../src/world/terrainShadowCore.js';
import { bakeBlend } from '../src/world/terrainShadow.js';
import { toHalf, fromHalf } from '../src/world/halfFloat.js';

// A 40 m wall at x in [100, 110] on flat ground; sun low in the east (+x).
const wall = (x) => (x >= 100 && x <= 110 ? 40 : 0);
const level = buildHeightLevel(0, -50, 2, 128, (x) => wall(x));

describe('far terrain shadow core', () => {
  it('samples heights bilinearly and clamps outside the last level', () => {
    expect(sampleLevels([level], 50, 0)).toBe(0);
    expect(sampleLevels([level], 104, 0)).toBe(40);
    expect(sampleLevels([level], 10000, 0)).toBe(0);
  });

  it('puts ground behind the wall in shadow out to height / tan(elevation)', () => {
    const tanE = Math.tan((10 * Math.PI) / 180); // shadow length 40 / 0.176 = 227 m
    const out = [0, 0];
    // 60 m west of the wall: in shadow, occluder ~ 40-50 m away.
    marchShadow([level], 40, 0, 0, 1, 0, tanE, 1.5, 3000, 40, out);
    expect(out[0]).toBeGreaterThan(0);
    expect(out[1]).toBeGreaterThan(55);
    expect(out[1]).toBeLessThan(75);
    // On top of the wall and east of it: lit.
    marchShadow([level], 105, 0, 40, 1, 0, tanE, 1.5, 3000, 40, out);
    expect(out[0]).toBeLessThan(0);
    marchShadow([level], 150, 0, 0, 1, 0, tanE, 1.5, 3000, 40, out);
    expect(out[0]).toBeLessThan(0);
  });

  it('extrapolates with the occluder distance as the sun climbs', () => {
    const tan0 = Math.tan((10 * Math.PI) / 180);
    const out = [0, 0];
    marchShadow([level], 0, 0, 0, 1, 0, tan0, 1.5, 3000, 40, out); // ~100 m from the wall
    const [d, t] = out;
    // Shadow edge reaches x = 0 when tan = 40 / ~100: extrapolated d changes sign there.
    const tanEdge = tan0 + d / t;
    expect(Math.atan(tanEdge) * (180 / Math.PI)).toBeGreaterThan(19);
    expect(Math.atan(tanEdge) * (180 / Math.PI)).toBeLessThan(24);
  });

  it('bakes a map whose shadowed fraction matches the geometry', () => {
    const out = new Uint16Array(128 * 128 * 2);
    bakeShadowMap([level], 0, 1, 0, Math.tan((10 * Math.PI) / 180), 3000, out, toHalf);
    // Row 64: texels x = 2i. Shadow from x = 100 - 227 (clamped to 0) up to the wall.
    let shadowed = 0;
    for (let i = 0; i < 50; i++) if (fromHalf(out[(64 * 128 + i) * 2]) > 0) shadowed++;
    expect(shadowed).toBe(50);
    let lit = 0;
    for (let i = 56; i < 128; i++) if (fromHalf(out[(64 * 128 + i) * 2]) <= 0) lit++;
    expect(lit).toBe(72);
  });

  it('derives the sun azimuth and elevation tangent', () => {
    const p = sunParams({ x: 0.8, y: 0.6, z: 0 });
    expect(p.ax).toBeCloseTo(1, 6);
    expect(p.az).toBeCloseTo(0, 6);
    expect(p.tanE).toBeCloseTo(0.75, 6);
  });

  it('blends two bakes by elevation', () => {
    expect(bakeBlend(0.1, 0.2, 0.15)).toBeCloseTo(0.5, 6);
    expect(bakeBlend(0.1, 0.2, 0.05)).toBe(0);
    expect(bakeBlend(0.1, 0.2, 0.3)).toBe(1);
    expect(bakeBlend(0.2, 0.1, 0.15)).toBeCloseTo(0.5, 6); // sun setting
    expect(bakeBlend(0.1, 0.1, 0.3)).toBe(1);
  });
});

describe('terrain shadow packing and adoption', () => {
  it('packs the previous bake shifted by whole texels', async () => {
    const { packBakes } = await import('../src/world/terrainShadowCore.js');
    const n = 4;
    const cur = new Uint16Array(n * n * 2).map((_, i) => 1000 + i);
    const prev = new Uint16Array(n * n * 2).map((_, i) => 2000 + i);
    const out = packBakes(cur, prev, n, 1, 0);
    // texel (0,0): RG from cur, BA from prev texel (1,0)
    expect(out[0]).toBe(1000);
    expect(out[2]).toBe(2000 + 2);
    // last column has no previous texel: repeats the new bake
    const k = 3;
    expect(out[k * 4 + 2]).toBe(cur[k * 2]);
  });

  it('re-bakes rarely: thresholds cover several seconds of low sun', async () => {
    const { TAN_EPS, AZ_EPS } = await import('../src/world/terrainShadow.js');
    expect(TAN_EPS).toBeGreaterThanOrEqual(0.02);
    expect(AZ_EPS).toBeGreaterThanOrEqual(0.02);
  });

  it('installs the terrain shadow into a built-in material', async () => {
    const THREE = await import('three');
    const { createTerrainShadow } = await import('../src/world/terrainShadow.js');
    const ts = createTerrainShadow({ enabled: false });
    const m = ts.install(new THREE.MeshStandardMaterial());
    expect(ts.install(m)).toBe(m); // idempotent
    const shader = {
      uniforms: {},
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    m.onBeforeCompile(shader);
    expect(shader.vertexShader).toContain('vSwTsWorld = ( modelMatrix * swTsP ).xyz;');
    expect(shader.fragmentShader).toContain('float sandwakeTerrainShadow( vec3 wp )');
    expect(shader.fragmentShader).toContain('directLight.color *= swTsK;');
    expect(shader.uniforms.uTerrainShadowNear).toBe(ts.uniforms.uTerrainShadowNear);
    expect(m.customProgramCacheKey()).toContain('swts');
    expect(ts.sampleAt(0, 0, 0)).toBe(1); // no bake yet: lit
    ts.dispose();
  });
});
