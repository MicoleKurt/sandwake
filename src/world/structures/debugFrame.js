/**
 * Fixed camera poses for the capture views and probes (debug API only).
 *
 *   ctx.debug.structures.frame('town', 0, { at: [44, 2], eye: 1.7, to: [20, -2, 2], fov: 65 })
 *   ctx.debug.structures.frame('spire', 'ember-reed', { ang: 0.8, d: 8, eye: 1.6, h: 3.6 })
 *
 * Positions always come from the live world, so the views survive a move of any site.
 */

/**
 * @param {any} ctx
 * @param {() => Array<any>} sitesOf
 */
export function createFrame(ctx, sitesOf) {
  let own = null; // the camera's real update while a pose is held
  let guarded = false;
  let retry = 0;
  const release = () => {
    clearTimeout(retry);
    if (own) ctx.systems.camera.update = own;
    own = null;
  };
  /** Hold the camera at (x, y, z) looking at (tx, ty, tz). */
  const hold = (x, y, z, tx, ty, tz, fov) => {
    const cs = ctx.systems.camera;
    own ??= cs.update;
    cs.update = () => {
      const C = ctx.camera;
      C.position.set(x, y, z);
      C.lookAt(tx, ty, tz);
      if (C.fov !== fov) {
        C.fov = fov;
        C.updateProjectionMatrix();
      }
    };
  };
  /** The next teleport (every view starts with one) hands the camera back. */
  const guard = () => {
    if (guarded) return;
    guarded = true;
    const tp = ctx.debug.teleport;
    ctx.debug.teleport = (...a) => {
      release();
      return tp.apply(ctx.debug, a);
    };
  };
  /** Before the n-th doorway of a site, a step to the side, looking in. */
  const doorway = (s, o) => {
    const all = s.buildings.flatMap((b) => b.walls.flatMap((w) => w.op.filter((p) => p.kind === 'door').map((p) => ({ w, p }))));
    const { w, p } = all[o.door % all.length];
    const L = Math.hypot(w.bx - w.ax, w.bz - w.az);
    const dx = (w.bx - w.ax) / L, dz = (w.bz - w.az) / L;
    const m = (p.s0 + p.s1) / 2, d = o.d ?? 3.4, side = o.side ?? 1;
    const x = s.x + w.ax + dx * (m + side) + dz * d, z = s.z + w.az + dz * (m + side) - dx * d;
    const y = s.y + w.y0 + p.y0;
    guard();
    ctx.debug.teleport(x + dz * 5, z - dx * 5);
    hold(x, Math.max(y + 1.5, ctx.world.heightAt(x, z) + 1.4), z, s.x + w.ax + dx * m, y + 1.15, s.z + w.az + dz * m, o.fov ?? 62);
  };
  const frame = (kind, which, o) => {
    const h = ctx.world.heightAt;
    let x, z, tx, tz, y0;
    if (kind === 'spire') {
      const s = ctx.systems.beacons.spires.find((q) => q.id === which);
      x = s.x + Math.cos(o.ang) * o.d;
      z = s.z + Math.sin(o.ang) * o.d;
      tx = s.x;
      tz = s.z;
      y0 = s.y + o.h;
    } else {
      const list = kind === 'ruin' ? ctx.debug.dressing.layout.ruins : sitesOf().filter((s) => s.kind === kind);
      const s = list[which];
      if (!s) {
        // The cliff settlement is planned once its rock has an outline: try again.
        release();
        clearTimeout(retry);
        retry = setTimeout(() => frame(kind, which, o), 400);
        return;
      }
      if (o.door !== undefined) return doorway(s, o);
      const c = Math.cos(s.yaw ?? 0), n = Math.sin(s.yaw ?? 0);
      // `along`: metres along the rock foot and out from it (the cliff settlement).
      const P = (p) => (o.along ? s.at(p[0], p[1]).map((v, i) => v + (i ? s.z : s.x)) : [s.x + p[0] * c - p[1] * n, s.z + p[0] * n + p[1] * c]);
      [x, z] = P(o.at);
      [tx, tz] = P(o.to);
      y0 = (o.up !== undefined || o.floor !== undefined ? s.y + (o.floor !== undefined ? s.floors[o.floor] : 0) : h(tx, tz)) + o.to[2];
      if (o.floor !== undefined) o = { ...o, up: s.floors[o.floor] + o.eye };
      if (o.up !== undefined) o = { ...o, y: s.y + o.up };
    }
    const dx = x - tx, dz = z - tz, l = Math.hypot(dx, dz) || 1;
    guard();
    // The Caller waits behind the lens.
    ctx.debug.teleport(x + (dx / l) * 6, z + (dz / l) * 6);
    hold(x, o.y ?? h(x, z) + o.eye, z, tx, y0, tz, o.fov ?? 60);
  };
  return { frame, release };
}
