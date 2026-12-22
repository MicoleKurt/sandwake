import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildCourtGeometry, courtStandHeight, pedestalSdf, COURT } from '../src/world/beaconLook/court.js';
import { createCameraSystem } from '../src/player/camera.js';

describe('court sand is ground', () => {
  const seed = 4242;
  const yaw = 0.7;
  const base = { x: 100, y: 0, z: -50 };
  const sdf = pedestalSdf(yaw);
  const o = { both: true, mounds: [], seed };

  it('stands the Caller on the drawn drift, not inside it', () => {
    const bed = new THREE.Mesh(buildCourtGeometry({ ground: () => 0, base, yaw, seed, both: true, part: 'bed' }), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const ray = new THREE.Raycaster();
    let deepest = 0;
    let highest = 0;
    let n = 0;
    for (let x = -11; x <= 11; x += 1.1)
      for (let z = -11; z <= 11; z += 1.1) {
        if (Math.hypot(x, z) > 11.5 || sdf(x, z) < 0.35) continue;
        ray.set(new THREE.Vector3(x, 10, z), new THREE.Vector3(0, -1, 0));
        const hit = ray.intersectObject(bed)[0];
        if (!hit) continue;
        n++;
        highest = Math.max(highest, hit.point.y);
        deepest = Math.max(deepest, hit.point.y - courtStandHeight(x, z, sdf, o));
      }
    expect(n).toBeGreaterThan(100);
    expect(highest).toBeGreaterThan(0.6); // the drift that used to bury the legs
    expect(deepest).toBeLessThan(0.09); // the sole's own tolerance on paving
  });

  it('ends at the kerb', () => {
    expect(courtStandHeight(COURT.r + 0.1, 0, sdf, o)).toBe(0);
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
