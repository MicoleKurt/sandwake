// The real Waker simulation, Caller and hook rig stepped together without a renderer: a cruise
// over dunes, a left bend, a right bend, a surge, then a breach and its landing.
import * as THREE from 'three';
import { buildCaller } from '../cape-rig-helpers.js';
import { createWormSim } from '../../src/worm/wormSim.js';
import { createRideRigSystem } from '../../src/rideRig/rideRigSystem.js';
import { padPoint, BOOTS } from '../../src/rideRig/footing.js';

export const dunes = (x, z) => 5 * Math.sin(x / 70) + 6 * Math.sin(z / 85 + 1) + 1.5 * Math.sin((x + z) / 33);

/**
 * @param {number} fps
 * @param {{ seconds?: number, stage?: (t: number, ctx: any, w: any) => void }} [o] `stage` runs each
 *   frame before the Caller moves (it may change the ride's phase and place him)
 */
export async function rideTrack(fps, { seconds = 27, stage } = {}) {
  const handlers = new Map();
  const events = {
    on(n, f) {
      if (!handlers.has(n)) handlers.set(n, []);
      handlers.get(n).push(f);
      return () => {};
    },
    emit(n, p) {
      for (const f of handlers.get(n) ?? []) f(p);
    },
  };
  const { rider, ctx } = await buildCaller('low');
  ctx.world.heightAt = dunes;
  // The Caller was built on the stub bus: pass on what he listens to is not needed here.
  ctx.events = events;
  ctx.scene = new THREE.Scene();
  ctx.scene.add(rider.group ?? rider.object3d);
  const sim = createWormSim({ heightAt: dunes, rockDistance: () => 500 }, () => 0.5);
  sim.spawn(0, 0, 0, { phase: 'circle', emergence: 0.5, speed: 32, center: { x: 100, z: 0 } });
  sim.setRidden(true);
  const s = sim.state;
  s.vSet = 32;
  const w = {
    present: true, position: new THREE.Vector3(), saddle: new THREE.Vector3(), saddleUp: new THREE.Vector3(0, 1, 0),
    saddleFwd: new THREE.Vector3(0, 0, 1), heading: 0, speed: 0, phase: '', yawRate: 0,
  };
  ctx.state.worm = w;
  ctx.state.mode = 'riding';
  ctx.state.ride = { phase: 'riding', t: 0, quat: new THREE.Quaternion(), tether: null, mountT: 1 };
  ctx.input = { move: { x: 0, y: 0 } };
  ctx.systems.worm = { spine: sim.spine, sim };
  ctx.systems.player = { rider };
  ctx.systems.rideRig = createRideRigSystem(ctx);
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
  const bones = {};
  (rider.group ?? rider.object3d).traverse((o) => {
    if (o.isBone) bones[o.name] = o;
  });
  const cmd = { steer: 0, throttle: 0, surge: false, breach: false, roar: false };
  const rows = [];
  const a = new THREE.Vector3();
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const X = new THREE.Vector3();
  const O = new THREE.Vector3();
  const up = new THREE.Vector3();
  const dt = 1 / fps;
  let surging = false;
  let landed = 0;
  // Two seconds of settling first.
  for (let i = 0; i < Math.round((seconds + 2) * fps); i++) {
    const t = i * dt - 2;
    cmd.steer = t > 3 && t < 6 ? 1 : t > 7 && t < 10 ? -1 : 0;
    cmd.surge = t > 12 && t < 14;
    if (t > 11.9 && t < 12) s.vigor = 100;
    cmd.breach = t > 16 && t < 16 + 1.5 * dt;
    if (cmd.breach) s.vigor = 100;
    ctx.input.move.x = -cmd.steer;
    sim.step(dt, cmd);
    sim.drainEvents((type, e) => {
      if (type === 'worm:breach:land') landed = t;
      events.emit(type, e);
    });
    read();
    if (s.surging !== surging) events.emit((surging = s.surging) ? 'worm:surge:start' : 'worm:surge:end');
    ctx.state.player.position.copy(w.saddle).addScaledVector(w.saddleUp, 0.9);
    ctx.state.player.yaw = Math.atan2(-Math.sin(s.heading), -Math.cos(s.heading));
    stage?.(t, ctx, w);
    rider.update(dt, ctx.state);
    ctx.systems.rideRig.update(dt);
    if (t < 0) continue;
    X.crossVectors(w.saddleFwd, w.saddleUp).normalize();
    padPoint(sim.spine, 0, 0, O, n);
    const row = { t, v: s.speed, yr: s.yawRate, phase: s.phase, landed: landed > 0 && t - landed < 0.6 };
    for (const k of ['L', 'R']) {
      const an = bones[`ankle${k}`];
      a.set(0, -0.08, 0).applyMatrix4(an.matrixWorld);
      // The sole against its own spot on the pad: off it along the hide's normal, and in all.
      const spot = BOOTS[k === 'L' ? -1 : 1];
      padPoint(sim.spine, spot.x, spot.z, p, n);
      row[`slide${k}`] = a.distanceTo(p);
      row[`gap${k}`] = a.sub(p).dot(n);
      row[`tilt${k}`] = Math.acos(Math.min(1, up.set(0, 1, 0).transformDirection(an.matrixWorld).dot(n)));
    }
    for (const k of ['pelvis', 'chest', 'head']) {
      const nm = k === 'pelvis' ? 'pel' : k;
      bones[k].getWorldPosition(a).sub(O);
      row[`${nm}X`] = a.dot(X);
      row[`${nm}Y`] = a.dot(w.saddleUp);
      row[`${nm}Z`] = -a.dot(w.saddleFwd);
      up.set(0, 1, 0).transformDirection(bones[k].matrixWorld);
      row[`${nm}Roll`] = Math.atan2(up.dot(X), up.dot(w.saddleUp));
    }
    up.set(0, 0, -1).transformDirection((rider.group ?? rider.object3d).children.find((c) => c.name === 'caller-rig').matrixWorld);
    row.face = Math.acos(Math.min(1, up.dot(w.saddleFwd)));
    up.set(0, 0, -1).transformDirection(bones.head.matrixWorld);
    row.look = Math.atan2(-up.dot(X), up.dot(w.saddleFwd));
    rows.push(row);
  }
  return rows;
}
