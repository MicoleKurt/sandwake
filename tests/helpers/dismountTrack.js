// The real ride system, Waker, Caller and hook rig stepped through getting off, without a renderer.
import * as THREE from 'three';
import { buildCaller } from '../cape-rig-helpers.js';
import { createWormSim } from '../../src/worm/wormSim.js';
import { createRideRigSystem } from '../../src/rideRig/rideRigSystem.js';
import { createRideSystem } from '../../src/game/ride.js';
import { hideGap } from '../../src/rideRig/footing.js';
import { dunes } from './rideTrack.js';

/**
 * @param {number} side +1 his right, -1 his left
 * @param {number} [wait] seconds of riding first (the swell is elsewhere under him)
 * @returns one row a frame at 60 fps: ride phase, how far ankles, knees and hips stand off the hide,
 *   knee angles (degrees) and how far off the hide he is on his way
 */
export async function dismountTrack(side, wait = 2) {
  const { rider, ctx } = await buildCaller('low');
  Object.assign(ctx.world, { heightAt: dunes, rockDistance: () => 500, surfaceAt: () => 'sand' });
  ctx.world.normalAt ??= (x, z, o) => o.set(0, 1, 0);
  ctx.events = { on: () => () => {}, emit() {} };
  ctx.scene = new THREE.Scene();
  ctx.scene.add(rider.group ?? rider.object3d);
  const sim = createWormSim({ heightAt: dunes, rockDistance: () => 500 }, () => 0.5);
  sim.spawn(0, 0, 0, { phase: 'circle', emergence: 0.5, speed: 8, center: { x: 100, z: 0 } });
  sim.setRidden(true);
  const s = sim.state;
  s.vSet = 8;
  const w = {
    present: true, position: new THREE.Vector3(), saddle: new THREE.Vector3(), saddleUp: new THREE.Vector3(0, 1, 0),
    saddleFwd: new THREE.Vector3(0, 0, 1), heading: 0, speed: 0, phase: '', yawRate: 0,
  };
  ctx.state.worm = w;
  ctx.state.mode = 'riding';
  const keys = new Set();
  ctx.input = { move: { x: 0, y: 0 }, down: () => false, pressed: (k) => keys.delete(k) };
  ctx.systems.worm = { spine: sim.spine, sim, setRidden: (v) => sim.setRidden(v), setPhase: (p) => sim.setPhase?.(p) };
  ctx.systems.player = { rider };
  const read = () => {
    w.position.set(s.x, s.y, s.z);
    w.saddle.fromArray(s.saddle);
    w.saddleUp.fromArray(s.saddleUp);
    w.saddleFwd.fromArray(s.saddleFwd);
    w.heading = s.heading;
    w.speed = s.speed;
    w.phase = s.phase;
    w.yawRate = s.yawRate;
  };
  read();
  const ride = createRideSystem(ctx);
  ctx.systems.ride = ride;
  ctx.systems.rideRig = createRideRigSystem(ctx);
  Object.assign(ride.machine.state, { phase: 'riding', t: 5, armed: true });
  const bones = {};
  (rider.group ?? rider.object3d).traverse((o) => {
    if (o.isBone) bones[o.name] = o;
  });
  const cmd = { steer: 0, throttle: 0, surge: false, breach: false, roar: false };
  const rows = [];
  const a = new THREE.Vector3();
  const n = new THREE.Vector3();
  const P = {};
  const dt = 1 / 60;
  const frames = Math.round((wait + 2.6) * 60);
  for (let i = 0; i < frames; i++) {
    const t = i * dt - wait;
    if (Math.abs(t) < dt / 2) {
      ride.machine.state.armed = true;
      keys.add('KeyE');
      ctx.input.move.x = side;
    }
    sim.step(dt, cmd);
    sim.drainEvents(() => {});
    read();
    ride.update(dt);
    if (ctx.state.mode === 'foot') {
      const p = ctx.state.player;
      p.velocity.multiplyScalar(0.9);
      p.position.addScaledVector(p.velocity, dt);
      p.position.y = dunes(p.position.x, p.position.z);
    }
    rider.update(dt, ctx.state);
    ctx.systems.rideRig.update(dt);
    if (t < -0.2) continue;
    const row = { t, phase: ctx.state.ride.phase, on: ctx.state.ride.dismount.k, mode: ctx.state.mode };
    for (const k of ['L', 'R']) {
      for (const b of ['hip', 'knee', 'ankle']) {
        const v = (P[b] ??= new THREE.Vector3());
        bones[`${b}${k}`].getWorldPosition(v);
        row[b + k] = hideGap(sim.spine, a.copy(v), n);
      }
      const u = P.hip.clone().sub(P.knee);
      row[`bend${k}`] = (u.angleTo(P.ankle.clone().sub(P.knee)) * 180) / Math.PI;
      row[`foot${k}`] = P.ankle.toArray();
    }
    row.pel = bones.pelvis.getWorldPosition(a).toArray();
    rows.push(row);
  }
  return rows;
}
