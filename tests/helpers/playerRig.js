/**
 * The real player system and the real Caller skeleton in Node, without a renderer (as
 * tools/v2p-node-probe.mjs): keys in, bones out, at any frame rate.
 */
import * as THREE from 'three';
import { heightAt, normalAt } from '../../src/world/heightfield.js';

const canvasCtx = new Proxy(
  {
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 0 }),
  },
  { get: (t, k) => (k in t ? t[k] : () => {}), set: () => true },
);

/** Create the rig once (it takes a second) and drive it many times with `run`. */
export async function createPlayerRig() {
  globalThis.document ??= { createElement: () => ({ width: 1, height: 1, style: {}, getContext: () => canvasCtx }) };
  const { createPlayerSystem } = await import('../../src/player/player.js');
  const V3 = THREE.Vector3;
  const listeners = new Map();
  const events = {
    on(n, f) {
      if (!listeners.has(n)) listeners.set(n, new Set());
      listeners.get(n).add(f);
      return () => listeners.get(n).delete(f);
    },
    emit(n, p) {
      for (const f of listeners.get(n) ?? []) f(p);
    },
  };
  const keys = new Set();
  const input = { down: (c) => keys.has(c), pressed: () => false, released: () => false, held: () => 0, look: { dx: 0, dy: 0 }, move: { x: 0, y: 0 }, walk: false };
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
  const ctx = {
    scene: new THREE.Scene(), camera, renderer: null, events, input, debug: {},
    quality: { preset: 'high' },
    settings: { get: () => 'high', set() {} },
    state: {
      mode: 'foot', t: 0,
      player: { position: new V3(), velocity: new V3(), yaw: 0, onGround: true, stamina: 100, surface: 'sand' },
      worm: { present: false, position: new V3(), saddle: new V3(), saddleUp: new V3(0, 1, 0), heading: 0, speed: 0, phase: 'away' },
      ride: null,
    },
    systems: { scatter: null },
    world: {
      storm: 0, wind: { strength: 0.3, x: 1, z: 0, dir: new V3(1, 0, 0) },
      sunDir: new V3(0.4, 0.6, 0.3).normalize(), sunColor: new THREE.Color(1, 1, 1), fogColor: new THREE.Color(1, 1, 1),
      heightAt: () => 0, surfaceAt: () => 'sand', normalAt: (x, z, o) => o.set(0, 1, 0),
    },
  };
  const player = createPlayerSystem(ctx);
  const rider = player.rider;
  const B = {};
  rider.group.traverse((o) => { if (o.isBone) B[o.name] = o; });
  const a = new V3();
  const b = new V3();
  const c = new V3();
  const knee = (s) => {
    a.setFromMatrixPosition((s > 0 ? B.hipR : B.hipL).matrixWorld);
    b.setFromMatrixPosition((s > 0 ? B.kneeR : B.kneeL).matrixWorld);
    c.setFromMatrixPosition((s > 0 ? B.ankleR : B.ankleL).matrixWorld);
    c.sub(b);
    b.sub(a);
    return (180 / Math.PI) * b.angleTo(c);
  };

  /**
   * @param {{ hz?: number, surface?: string, end: number, keys: (t: number) => string[], walk?: boolean, hold?: number, each?: (B: object, p: object, t: number) => void, down?: { x: number, z: number } }} o
   *   `hold`: after each frame, this many more on a stopped clock; `held` is how far they moved the pelvis
   *   `each`: called every frame with the bones (world matrices up to date), the player and the time
   *   `down`: start there on the real ground and head down the slope; else flat ground
   * @returns {{ t: number, v: number, pelvis: number, knee: Record<number, number>, planted: Record<number, boolean> }[]}
   */
  function run(o) {
    const p = ctx.state.player;
    const W = ctx.world;
    const surface = o.surface ?? 'sand';
    W.heightAt = o.down ? heightAt : () => 0;
    W.normalAt = o.down ? normalAt : (x, z, out) => out.set(0, 1, 0);
    W.surfaceAt = () => surface;
    let dx = 0;
    let dz = -1;
    const x0 = o.down?.x ?? 420;
    const z0 = o.down?.z ?? 180;
    if (o.down) {
      dx = heightAt(x0 - 3, z0) - heightAt(x0 + 3, z0);
      dz = heightAt(x0, z0 - 3) - heightAt(x0, z0 + 3);
      const l = Math.hypot(dx, dz) || 1;
      dx /= l;
      dz /= l;
    }
    keys.clear();
    input.walk = !!o.walk;
    input.move.x = 0;
    input.move.y = 0;
    p.position.set(x0, W.heightAt(x0, z0) - (surface === 'sand' ? 0.05 : 0), z0);
    p.velocity.set(0, 0, 0);
    p.yaw = Math.atan2(-dx, -dz);
    p.onGround = true;
    const look = () => {
      camera.position.set(p.position.x - dx * 6, p.position.y + 3, p.position.z - dz * 6);
      camera.lookAt(p.position.x + dx * 6, p.position.y + 3, p.position.z + dz * 6);
      camera.updateMatrixWorld(true);
    };
    look();
    events.emit('player:teleport');
    const dt = 1 / (o.hz ?? 60);
    let clock = 0;
    for (let i = 0; i < 1.5 / dt; i++) player.update(dt, (clock += dt));
    const rec = [];
    for (let t = dt; t < o.end; t += dt) {
      keys.clear();
      for (const k of o.keys(t)) keys.add(k);
      const mx = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      const my = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      const l = Math.max(1, Math.hypot(mx, my));
      input.move.x = mx / l;
      input.move.y = my / l;
      p.stamina = 100;
      look();
      player.update(dt, (clock += dt));
      rider.group.updateMatrixWorld(true);
      const F = rider.gait.feet.feet;
      a.setFromMatrixPosition(B.pelvis.matrixWorld);
      const y = a.y;
      for (let i = 0; i < (o.hold ?? 0); i++) player.update(0, clock);
      if (o.hold) rider.group.updateMatrixWorld(true);
      const held = o.hold ? a.setFromMatrixPosition(B.pelvis.matrixWorld).y - y : 0;
      o.each?.(B, p, t);
      rec.push({
        held,
        t, v: Math.hypot(p.velocity.x, p.velocity.z), pelvis: y - p.position.y,
        knee: { [-1]: knee(-1), [1]: knee(1) }, planted: { [-1]: !!F[-1].planted, [1]: !!F[1].planted },
        lock: { [-1]: { x: F[-1].lx, z: F[-1].lz }, [1]: { x: F[1].lx, z: F[1].lz } },
      });
    }
    return rec;
  }
  return { run, events, rider };
}
