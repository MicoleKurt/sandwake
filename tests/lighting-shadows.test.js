import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  CASCADE_PRESETS,
  MAX_CASCADES,
  cascadeParams,
  snapToTexel,
  installCascadeChunks,
  createCascadedShadows,
  cascadeUniforms,
  FULL_RATE_CASCADES,
} from '../src/world/shadows.js';
import { QUALITY_PRESETS } from '../src/core/quality.js';
import { gradeFor } from '../src/fx/grade.js';

describe('cascade layout', () => {
  it('every preset has 1..4 cascades, finest first, matching shadowRange', () => {
    for (const [name, q] of Object.entries(QUALITY_PRESETS)) {
      const c = q.shadowCascades;
      expect(c.length).toBeGreaterThanOrEqual(1);
      expect(c.length).toBeLessThanOrEqual(MAX_CASCADES);
      for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThan(c[i - 1] * 2);
      expect(q.shadowRange).toBe(c[c.length - 1]);
      expect(CASCADE_PRESETS[name]).toEqual(c);
    }
  });

  it('High covers a golden-hour Waker shadow and keeps the Caller crisp', () => {
    const c = QUALITY_PRESETS.high.shadowCascades;
    const near = cascadeParams(c[0], QUALITY_PRESETS.high.shadowMapSize);
    expect(near.texel).toBeLessThan(0.03); // < 3 cm texels near the camera
    // 50 m Waker shadow plus the box's forward push; far dunes use the terrain horizon term.
    expect(c[c.length - 1]).toBeGreaterThanOrEqual(160);
  });

  it('stays within the bible cascade budget (one extra half-rate cascade at most)', () => {
    const budget = { low: 1, medium: 1, high: 2, ultra: 3 };
    for (const [name, q] of Object.entries(QUALITY_PRESETS)) {
      const fullRate = Math.min(q.shadowCascades.length, FULL_RATE_CASCADES);
      expect(fullRate).toBeLessThanOrEqual(budget[name]);
      expect(q.shadowCascades.length).toBeLessThanOrEqual(budget[name] + 1);
    }
    // SSAO is High and above only (bible section 9).
    expect(QUALITY_PRESETS.low.aoSamples).toBe(0);
    expect(QUALITY_PRESETS.medium.aoSamples).toBe(0);
  });

  it('keeps the Caller shadow attached on coarse maps (Low)', () => {
    const p = cascadeParams(90, 1024);
    expect(p.texel).toBeGreaterThan(0.1);
    expect(p.normalBias).toBeLessThanOrEqual(p.texel * 0.8 + 1e-9);
    expect(p.normalBias).toBeLessThan(0.15);
  });

  it('bias and filter scale with texel size', () => {
    const a = cascadeParams(10, 2048);
    const b = cascadeParams(100, 2048);
    expect(a.texel).toBeCloseTo(20 / 2048, 9);
    expect(b.normalBias / a.normalBias).toBeCloseTo(10, 6); // both below the coarse-map cap
    expect(b.depthBiasM).toBeGreaterThan(a.depthBiasM);
    expect(a.radius).toBeGreaterThanOrEqual(1);
    expect(a.radius).toBeLessThanOrEqual(1.5);
    expect(b.radius).toBe(1);
    // the light sits far enough up-sun to catch tall casters
    expect(b.lightDist).toBeGreaterThanOrEqual(3 * 100);
    expect(b.depthRange).toBeGreaterThan(b.lightDist);
  });

  it('snaps to whole texels (stable under camera motion)', () => {
    const t = 0.05;
    for (const v of [0, 0.024, 0.026, -3.3, 1234.5678]) {
      const s = snapToTexel(v, t);
      expect(Math.abs(s / t - Math.round(s / t))).toBeLessThan(1e-6);
      expect(Math.abs(s - v)).toBeLessThanOrEqual(t / 2 + 1e-9);
    }
  });
});

describe('cascade shader patch', () => {
  it('rewrites the directional loop and adds swCascadeShadow', () => {
    installCascadeChunks();
    const lfb = THREE.ShaderChunk.lights_fragment_begin;
    expect(lfb).toContain('swCascadeShadow()');
    // helpers skipped by the live cascade count; other shadowed lights keep the stock path
    expect(lfb).toContain('swShadowInfo.x < float( UNROLLED_LOOP_INDEX )');
    expect(lfb).toContain('getShadow( directionalShadowMap[ i ]');
    // the sun's shadow is exported for custom lighting code
    expect(lfb).toContain('swSunShadow = ( directLight.visible && receiveShadow ) ? swCascadeShadow() : 1.0;');
    expect(lfb).toContain('getDirectionalLightInfo( directionalLight, directLight );');
    // point / spot / hemisphere paths untouched
    expect(lfb).toContain('getPointShadow(');
    expect(lfb).toContain('getHemisphereLightIrradiance');
    const sp = THREE.ShaderChunk.shadowmap_pars_fragment;
    expect(sp).toContain('float swCascadeShadow()');
    expect(sp).toContain('float swSunShadow = 1.0;');
    expect(THREE.ShaderLib.standard.uniforms.swShadowInfo.value).toBe(cascadeUniforms().swShadowInfo.value);
    for (let i = 0; i < MAX_CASCADES; i++) expect(sp).toContain(`directionalShadowMap[ ${i} ]`);
    // idempotent
    installCascadeChunks();
    expect(THREE.ShaderChunk.shadowmap_pars_fragment.match(/float swCascadeShadow\(\)/g).length).toBe(1);
  });

  it('creates helper lights that only own a shadow map', () => {
    installCascadeChunks();
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.castShadow = true;
    scene.add(sun);
    const quality = { name: 'high', ...QUALITY_PRESETS.high };
    const cs = createCascadedShadows({ scene, quality }, sun);
    cs.configure();
    expect(cs.lights.length).toBe(3);
    expect(cascadeUniforms().swShadowInfo.value.x).toBe(3);
    expect(cs.lights[0]).toBe(sun);
    for (let i = 1; i < cs.lights.length; i++) {
      expect(cs.lights[i].intensity).toBe(0);
      expect(cs.lights[i].castShadow).toBe(true);
    }
    // Shadow boxes are centred on the ground ahead of the camera, texel-snapped.
    const dir = new THREE.Vector3(-1, 0.3, 0.1).normalize();
    cs.update(dir, new THREE.Vector3(10, 50, 20), new THREE.Vector3(0, -0.2, -1), () => 40, true);
    for (const l of cs.lights) {
      const toLight = l.position.clone().sub(l.target.position).normalize();
      expect(toLight.dot(dir)).toBeCloseTo(1, 6);
    }
    // Layers enabled on the sun's shadow camera (Waker proxies) reach every cascade.
    sun.shadow.camera.layers.enable(7);
    cs.update(dir, new THREE.Vector3(10, 50, 20), new THREE.Vector3(0, -0.2, -1), () => 40, false);
    for (const l of cs.lights) expect(l.shadow.camera.layers.isEnabled(7)).toBe(true);
    // A continuously moving sun moves the shadow every frame (no quantised hops).
    const dir2 = dir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.0005);
    const before = sun.position.clone().sub(sun.target.position).normalize();
    cs.update(dir2, new THREE.Vector3(10, 50, 20), new THREE.Vector3(0, -0.2, -1), () => 40, false);
    const after = sun.position.clone().sub(sun.target.position).normalize();
    expect(after.dot(dir2)).toBeCloseTo(1, 9);
    expect(after.angleTo(before)).toBeGreaterThan(0.0004);
    Object.assign(quality, QUALITY_PRESETS.low, { name: 'low' });
    cs.configure();
    expect(cs.lights.length).toBe(1);
    expect(cascadeUniforms().swShadowInfo.value.x).toBe(1);
    expect(scene.children.filter((o) => o.isDirectionalLight).length).toBe(1);
    cs.dispose();
  });
});

describe('grade', () => {
  it('never oversaturates and keeps tints subtle', () => {
    const g = { sat: 1, shadowTint: [1, 1, 1], highTint: [1, 1, 1], bloom: 0 };
    for (let e = -30; e <= 70; e += 1) {
      for (const night of [0, 1]) {
        gradeFor(e, night, 0, g);
        expect(g.sat).toBeLessThanOrEqual(1.08);
        expect(g.sat).toBeGreaterThan(0.85);
        for (let c = 0; c < 3; c++) {
          expect(Math.abs(g.shadowTint[c] - 1)).toBeLessThan(0.15);
          expect(Math.abs(g.highTint[c] - 1)).toBeLessThan(0.05);
        }
        expect(g.bloom).toBeLessThanOrEqual(0.15);
      }
    }
    gradeFor(10, 0, 1, g);
    expect(g.sat).toBeLessThan(0.8);
  });
});
