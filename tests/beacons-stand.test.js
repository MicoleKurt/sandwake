import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { COURT } from '../src/world/beaconLook/court.js';
import { createCourtSand, buildSandGeometry, SAND_R } from '../src/world/beaconLook/courtSand.js';
import { createCameraSystem } from '../src/player/camera.js';

describe('court sand is ground', () => {
  for (const both of [false, true])
    it(`stands the Caller on the drawn sand, not inside it or over it (both sides: ${both})`, () => {
      const base = { x: 100, y: 0, z: -50 };
      const sand = createCourtSand({ ground: () => 0, base, yaw: 0.7, seed: 4242, both, fallen: [{ x: 7, z: -5, h: 0.5 }] });
      const mesh = new THREE.Mesh(buildSandGeometry(sand), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      const ray = new THREE.Raycaster();
      let deepest = 0;
      let floats = 0;
      let highest = 0;
      let n = 0;
      for (let x = -COURT.r; x <= COURT.r; x += 0.9)
        for (let z = -COURT.r; z <= COURT.r; z += 0.9) {
          if (Math.hypot(x, z) > COURT.r || sand.pedSdf(x, z) < 0.35) continue;
          ray.set(new THREE.Vector3(x, 10, z), new THREE.Vector3(0, -1, 0));
          const hit = ray.intersectObject(mesh)[0];
          const stand = Math.max(0, sand.top(x, z));
          const drawn = Math.max(0, hit?.point.y ?? 0);
          n++;
          highest = Math.max(highest, drawn);
          deepest = Math.max(deepest, drawn - stand);
          floats = Math.max(floats, stand - drawn);
        }
      expect(n).toBeGreaterThan(300);
      expect(highest).toBeGreaterThan(0.6); // drifts that would bury the legs
      expect(deepest).toBeLessThan(0.09); // the sole's own tolerance on paving
      expect(floats).toBeLessThan(0.09);
    });

  it('ends with the field', () => {
    const sand = createCourtSand({ ground: () => 0, base: { x: 0, y: 0, z: 0 }, yaw: 0, seed: 1 });
    expect(sand.top(SAND_R + 0.1, 0)).toBeLessThan(-100);
  });
});

describe('foot camera and towers', () => {
  const run = (solidAt) => {
    globalThis.window ??= /** @type {any} */ ({ addEventListener() {}, removeEventListener() {} });
    const camera = new THREE.PerspectiveCamera(62, 1.6, 0.1, 1000);
    const ctx = /** @type {any} */ ({
      camera,
      input: { look: { dx: 0, dy: 0 }, down: () => false },
      settings: { get: () => 0 },
      world: { heightAt: () => 0, surfaceAt: () => 'sand', wind: { dir: new THREE.Vector2(1, 0), strength: 0 }, storm: 0 },
      events: { on: () => () => {}, emit() {} },
      state: { mode: 'foot', player: { position: new THREE.Vector3(0, 0, 0), velocity: new THREE.Vector3(), yaw: 0 }, worm: { present: false, position: new THREE.Vector3() } },
      systems: { beacons: solidAt ? { solidAt } : {} },
    });
    const sys = createCameraSystem(ctx);
    for (let i = 0; i < 60; i++) sys.update(1 / 60, i / 60);
    return { camera, d: camera.position.distanceTo(new THREE.Vector3(0, camera.position.y, 0)) };
  };

  it('stops in front of a tower behind the Caller', () => {
    const free = run(null);
    expect(free.d).toBeGreaterThan(4.5);
    // A wall across the arm, 2 m behind the Caller.
    const wall = (x, y, z) => Math.hypot(x, z) > 2;
    const shut = run(wall);
    expect(shut.d).toBeLessThan(2);
    expect(shut.d).toBeGreaterThan(1.2);
  });
});
