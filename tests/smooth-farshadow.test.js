import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createWormFx } from '../src/worm/wormFx.js';
import { buildPoseSpine } from '../src/worm/devPose.js';

/** The far-shadow strip of a resting Waker after enough frames, and heights asked for per frame. */
function strip(preset, H) {
  let calls = 0;
  const ground = (x, z) => (calls++, 6 * Math.sin(x / 40) * Math.cos(z / 55) + 0.05 * x);
  const sun = new THREE.Vector3(0.7, 0.35, 0.3).normalize();
  const target = new THREE.Vector3(20, 5, -30);
  const light = { position: target.clone().addScaledVector(sun, 500), target: { position: target }, shadow: { intensity: 0.85 } };
  const ctx = /** @type {any} */ ({
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    world: { heightAt: ground, fogColor: new THREE.Color(), wind: { dir: { x: 1, y: 0 }, strength: 0.3 }, sunDir: sun, sunColor: new THREE.Color() },
    events: { on: () => () => {} },
    quality: { preset, particleBudget: 2000 },
    systems: { world: { sky: { cascades: { lights: [light], sizes: [H] } } } },
  });
  const fx = createWormFx(ctx, /** @type {any} */ ({ uniforms: { tSpine: { value: null }, uBank: { value: 0 }, uShed: { value: 0 } } }));
  const { spine } = buildPoseSpine(ground, { pose: 'scurve', hx: 0, hz: 0, heading: 0.9, emergence: 0.6 });
  const src = /** @type {any} */ ({ spine, speed: 0, emergence: 0.6 });
  for (let i = 0; i < 40; i++) fx.update(1 / 60, i / 60, src);
  const per = [];
  for (let i = 0; i < 6; i++) {
    calls = 0;
    fx.update(1 / 60, 1, src);
    per.push(calls);
  }
  const mesh = /** @type {any} */ (ctx.scene.children.find((o) => o.name === 'waker-far-shadow'));
  return { shade: [...mesh.geometry.attributes.aShade.array], pos: [...mesh.geometry.attributes.position.array], per, on: mesh.visible };
}

describe('smoothness: the far shadow of the body', () => {
  it('done a third at a time it is the same strip, with even work from frame to frame', () => {
    const low = strip('low', 90);
    const whole = strip('high', 90);
    expect(low.on).toBe(true);
    expect(low.shade).toEqual(whole.shade);
    expect(low.pos).toEqual(whole.pos);
    expect(Math.max(...low.per)).toBeLessThan(0.5 * Math.max(...whole.per));
    expect(Math.min(...low.per)).toBeGreaterThan(0);
  });
  it('looks up less ground where the sun shadow maps cover the body', () => {
    expect(Math.max(...strip('high', 320).per)).toBeLessThan(0.7 * Math.max(...strip('high', 90).per));
  });
});
