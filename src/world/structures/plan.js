/**
 * Where people built, and what (v2-structures plan 4.1, 4.4): a drowned town, a caravan
 * way-station and a dozen lone works (gate arches, cisterns, wind-break walls, wind towers).
 * Pure and seeded: no three.js, no meshes.
 *
 * Sites follow the routes from First Camp to each beacon, taken from the beacon list handed
 * in, so they stay right when the beacons move. A site is scored by how much of its route sees
 * it from the saddle; nothing stands in a route's corridor.
 *
 * Building records are walls and modules in site-local, world-aligned metres (x east, z south,
 * y over the site's datum); `kit.js` turns them into meshes, `collide.js` into colliders and
 * `drift.js` into sand.
 * @module world/structures/plan
 */
import { mulberry32 } from '../../core/rng.js';
import { FIELD_TABLE } from '../glassbloom.js';

/** Prevailing wind (direction it blows toward). */
export const WIND = Object.freeze({ x: Math.cos(0.5236), z: Math.sin(0.5236) });

/** Distance rules (m). `route`: clear of every route line; `keep`: the Waker's keep-out disc. */
export const RULES = Object.freeze({
  camp: 650,
  beacon: 420,
  corridor: 45,
  town: Object.freeze({ r: 78, route: 220, keep: 105 }),
  station: Object.freeze({ r: 30, route: 120, keep: 40 }),
  lone: Object.freeze({ r: 24, route: 90, keep: 24 }),
  clear: 60,
});

/** Wall cores (layers of the masonry array) by material. */
export const MAT = Object.freeze({ MUD: 'mud', STONE: 'stone', DRESSED: 'dressed' });

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Distance from (x, z) to the segment from the origin of a route to its end. */
export function routeDistance(route, x, z) {
  const dx = route.x1 - route.x0, dz = route.z1 - route.z0;
  const t = clamp(((x - route.x0) * dx + (z - route.z0) * dz) / (dx * dx + dz * dz || 1), 0, 1);
  return Math.hypot(route.x0 + dx * t - x, route.z0 + dz * t - z);
}

/** Routes the player rides: First Camp straight to each beacon. */
export function routesOf(camp, beacons) {
  return beacons.map((b) => ({ id: b.id ?? '', x0: camp.x, z0: camp.z, x1: b.x, z1: b.z, len: Math.hypot(b.x - camp.x, b.z - camp.z) }));
}

/**
 * Rides from one beacon on to the next: each beacon to its neighbours round the camp, which is
 * the order of the tour, either way about.
 */
export function legsOf(camp, beacons) {
  const ring = [...beacons].sort((a, b) => Math.atan2(a.z - camp.z, a.x - camp.x) - Math.atan2(b.z - camp.z, b.x - camp.x));
  return ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    return { id: `${a.id ?? ''}>${b.id ?? ''}`, x0: a.x, z0: a.z, x1: b.x, z1: b.z, len: Math.hypot(b.x - a.x, b.z - a.z) };
  });
}

/** Clear line from the saddle (34 m up) at (x0, z0) to 8 m over the site? */
function sees(world, x0, z0, x1, z1, eye = 34, up = 8) {
  const y0 = world.heightAt(x0, z0) + eye;
  const y1 = world.heightAt(x1, z1) + up;
  for (let i = 1; i < 14; i++) {
    const t = i / 14;
    if (world.heightAt(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t) > y0 + (y1 - y0) * t) return false;
  }
  return true;
}

/** Share of nine points of a route within 1.6 km of the site that see it. */
export function visibleShare(world, route, x, z) {
  let seen = 0;
  let n = 0;
  const dx = (route.x1 - route.x0) / route.len, dz = (route.z1 - route.z0) / route.len;
  const at = clamp((x - route.x0) * dx + (z - route.z0) * dz, 0, route.len);
  for (let i = 0; i < 9; i++) {
    const s = at - 1500 + (1600 * i) / 8;
    if (s < 0 || s > route.len) continue;
    n++;
    if (sees(world, route.x0 + dx * s, route.z0 + dz * s, x, z)) seen++;
  }
  return n ? seen / n : 0;
}

/**
 * Is a disc free of rock, salt, water and steep ground, and how much does it rise and fall?
 * @returns {number} relief in metres, or Infinity
 */
function discRelief(world, x, z, r, maxRelief) {
  if (world.surfaceAt(x, z) !== 'sand') return Infinity;
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < 13; k++) {
    const a = (k / 12) * TAU;
    const q = k === 0 ? 0 : k % 2 ? r : r * 0.55;
    const px = x + Math.cos(a) * q, pz = z + Math.sin(a) * q;
    const h = world.heightAt(px, pz);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
    if (hi - lo > maxRelief) return Infinity;
    if (k > 6 && world.surfaceAt(px, pz) !== 'sand') return Infinity;
  }
  return hi - lo;
}

/**
 * Candidate places beside the routes, best first. Generator (yields between candidates).
 * @param {any} world @param {any[]} routes
 * @param {(x: number, z: number, r: number) => boolean} free
 * @param {{ r: number, route: number, t0: number, t1: number, side: number[], maxRelief: number, relief: number, step: number, skip?: (route: any) => boolean }} o
 */
function* searchSites(world, routes, free, o) {
  const cand = [];
  for (const rt of routes) {
    if (o.skip?.(rt)) continue;
    const dx = (rt.x1 - rt.x0) / rt.len, dz = (rt.z1 - rt.z0) / rt.len;
    for (let s = rt.len * o.t0; s <= rt.len * o.t1; s += o.step) {
      for (const side of o.side) {
        const x = rt.x0 + dx * s - dz * side, z = rt.z0 + dz * s + dx * side;
        if (routes.some((q) => routeDistance(q, x, z) < o.route)) continue;
        if (!free(x, z, o.r)) continue;
        const relief = discRelief(world, x, z, o.r, o.maxRelief);
        if (relief === Infinity) continue;
        cand.push({ x, z, route: rt, relief, score: -Math.abs(relief - o.relief) * 0.05 });
        yield;
      }
    }
  }
  cand.sort((a, b) => b.score - a.score);
  // Sight lines only for the flattest: they cost the most.
  const top = cand.slice(0, 48);
  for (const c of top) {
    c.seen = visibleShare(world, c.route, c.x, c.z);
    c.score += c.seen;
    yield;
  }
  top.sort((a, b) => b.score - a.score);
  return top;
}

// ---------------------------------------------------------------------------------------
// Building records

/**
 * @typedef {Object} Opening
 * @property {number} s0 @property {number} s1 along the wall (m)
 * @property {number} y0 @property {number} y1 over the wall's floor (m)
 * @property {'door'|'window'|'slot'|'gate'} kind
 *
 * @typedef {Object} Wall
 * @property {number} ax @property {number} az @property {number} bx @property {number} bz
 * @property {number} th thickness at the foot (m)
 * @property {number} y0 floor level (m over the datum) @property {number} h full height (m)
 * @property {number} ruin 0 whole .. 1 stumps
 * @property {string} mat @property {number} plaster 0..1
 * @property {Opening[]} op @property {number} seed
 * @property {number} inside which side is indoors: 1 left of a-b, -1 right, 0 neither
 * @property {boolean} roofed @property {number} [capA] @property {number} [capB]
 */

const hash = (s, k) => {
  let h = (Math.imul(s | 0, 374761393) ^ Math.imul(k | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
export { hash as hash2s };

/** One-dimensional value noise, 0..1. */
export function noise1(s, seed) {
  const i = Math.floor(s), f = s - i;
  const u = f * f * (3 - 2 * f);
  const a = hash(seed, i), b = hash(seed, i + 1);
  return a + (b - a) * u;
}

/** Length of a wall (m). */
export const wallLength = (w) => Math.hypot(w.bx - w.ax, w.bz - w.az);

/**
 * Top of a wall over its floor at `s` metres along it: whole walls sag a little, ruined ones
 * are eaten in long bites, corners stand longest. Shared by meshes, colliders and far shapes.
 */
export function wallTop(w, s) {
  const L = wallLength(w);
  const e = Math.min(s, L - s);
  const corner = clamp(e / 2.2, 0, 1);
  const n1 = noise1(s / 2.6 + 3.1, w.seed), n2 = noise1(s / 0.75 + 7.7, w.seed ^ 0x51), n3 = noise1(s / 0.28, w.seed ^ 0x93);
  // How long a corner stands is its own luck: some are the last to go, some went first.
  const luck = 0.5 + 0.45 * hash(w.seed ^ 0x2f, s < L / 2 ? 1 : 2);
  const bite = clamp(0.18 + 1.25 * (n1 - 0.25), 0, 1) * (luck + (1 - luck) * corner);
  let h = w.h * (1 - w.ruin * bite * 0.95) - (0.05 + 0.5 * w.ruin) * n2 - (w.mat === MAT.MUD ? 0.13 : 0.16) * w.ruin * n3;
  if (w.mat !== MAT.MUD && w.ruin > 0.05) h = Math.round(h / 0.21) * 0.21;
  return Math.max(0.12, h);
}

/** Rotate a building-local point into the site frame. */
const place = (b, x, z) => [b.x + x * b.c - z * b.s, b.z + x * b.s + z * b.c];

/**
 * A room or yard: four walls round w x d metres (outer), with its openings by side.
 * Sides: 0 = +z (front), 1 = +x, 2 = -z, 3 = -x; positions run left to right seen from outside.
 */
function room(out, b, cx, cz, w, d, o) {
  const hw = w / 2 - o.th / 2, hd = d / 2 - o.th / 2;
  const P = [
    [cx + hw, cz + hd, cx - hw, cz + hd],
    [cx + hw, cz - hd, cx + hw, cz + hd],
    [cx - hw, cz - hd, cx + hw, cz - hd],
    [cx - hw, cz + hd, cx - hw, cz - hd],
  ];
  for (let side = 0; side < 4; side++) {
    if (o.skip?.includes(side)) continue;
    const [x0, z0, x1, z1] = P[side];
    const a = place(b, x0, z0), e = place(b, x1, z1);
    const L = Math.hypot(e[0] - a[0], e[1] - a[1]);
    const op = [];
    for (const q of o.op ?? []) {
      if (q.side !== side) continue;
      const c = clamp(L * q.at, q.w / 2 + 0.55, L - q.w / 2 - 0.55);
      op.push({ s0: c - q.w / 2, s1: c + q.w / 2, y0: q.y0, y1: q.y1, kind: q.kind });
    }
    op.sort((p, q) => p.s0 - q.s0);
    out.walls.push({
      ax: a[0], az: a[1], bx: e[0], bz: e[1], th: o.th, y0: b.y0 + (o.lift ?? 0), h: o.h * (1 + 0.03 * (o.rnd() - 0.5)), ruin: clamp(o.ruin * (0.65 + 0.7 * o.rnd()), 0, 1),
      mat: o.mat, plaster: o.plaster, op, seed: Math.floor(o.rnd() * 1e9), inside: -1, roofed: !!o.roofed, sky: o.sky, gap: o.gap,
    });
  }
}

const DOOR = (side, at, w = 0.98) => ({ side, at, w, y0: 0.06, y1: 2.05, kind: 'door' });
const WIN = (side, at, y = 1.55) => ({ side, at, w: 0.36, y0: y, y1: y + 0.62, kind: 'window' });

/**
 * One house of the town or station. Types: cell, ell, tower house (two storeys), store, court.
 * @returns {any} building record { x, z, yaw, y0, walls, roofs, modules, r }
 */
export function buildHouse(o) {
  const rnd = mulberry32(o.seed >>> 0);
  const b = { x: o.x, z: o.z, yaw: o.yaw, c: Math.cos(o.yaw), s: Math.sin(o.yaw), y0: o.y0, walls: [], roofs: [], modules: [], r: 0, kind: o.type, ruin: o.ruin, seed: o.seed };
  const mud = o.mat === MAT.MUD;
  const th = mud ? 0.5 + 0.1 * rnd() : 0.6 + 0.12 * rnd();
  const base = { th, mat: o.mat, plaster: o.plaster, ruin: o.ruin, rnd };
  const H = 2.75 + 0.45 * rnd();
  const front = 0;
  const roof = (x, z, w, d, y, holes, vault) => {
    const [px, pz] = place(b, x, z);
    b.roofs.push({ x: px, z: pz, yaw: b.yaw, w, d, y: b.y0 + y, holes, vault: !!vault, seed: Math.floor(rnd() * 1e9), th });
  };
  const jarAt = (x, z, k) => {
    const [px, pz] = place(b, x, z);
    b.modules.push({ type: 'jar', x: px, z: pz, y: b.y0, k, yaw: rnd() * TAU });
  };
  if (o.type === 'cell') {
    const w = 5.2 + rnd() * 1.6, d = 4.6 + rnd() * 1.2;
    room(b, b, 0, 0, w, d, { ...base, h: H + 0.55, roofed: o.roof > 0.5, gap: 1 - o.roof, sky: H, op: [DOOR(front, 0.3 + 0.4 * rnd()), WIN(1, 0.5), WIN(front, 0.85), WIN(2, 0.35)] });
    if (o.roof > 0) roof(0, 0, w - 2 * th, d - 2 * th, H, 1 - o.roof);
    b.r = Math.hypot(w, d) / 2;
  } else if (o.type === 'ell') {
    const w = 8.2 + rnd() * 1.6, d = 4.6 + rnd();
    room(b, b, 0, -2.6, w, d, { ...base, h: H + 0.5, roofed: o.roof > 0.5, gap: 1 - o.roof, sky: H, op: [DOOR(0, 0.35), DOOR(0, 0.72, 0.95), WIN(2, 0.25), WIN(2, 0.7), WIN(1, 0.5)] });
    if (o.roof > 0) roof(0, -2.6, w - 2 * th, d - 2 * th, H, 1 - o.roof);
    // A partition and the yard wall.
    const p0 = place(b, 0.3, -2.6 - d / 2 + th), p1 = place(b, 0.3, -2.6 + d / 2 - th);
    b.walls.push({ ax: p0[0], az: p0[1], bx: p1[0], bz: p1[1], th: 0.42, y0: b.y0, h: H, ruin: o.ruin, mat: o.mat, plaster: o.plaster, op: [], seed: Math.floor(rnd() * 1e9), inside: 0, roofed: o.roof > 0.5, gap: 1 - o.roof, sky: H });
    room(b, b, 0, -2.6 + d / 2 + 2.55, w - 0.3, 5.1, { ...base, th: 0.42, h: 1.9, ruin: Math.min(1, o.ruin + 0.15), skip: [2], op: [DOOR(0, 0.6, 1.05)] });
    b.r = 7;
  } else if (o.type === 'tall') {
    const w = 5.4 + rnd() * 0.8, d = 5.2 + rnd() * 0.7;
    const h2 = 6.1 + rnd() * 0.7;
    room(b, b, 0, 0, w, d, { ...base, th: th + 0.12, h: h2, roofed: o.roof > 0.5, gap: 1 - o.roof, sky: 5.55, op: [DOOR(front, 0.35), WIN(1, 0.3), WIN(3, 0.6), { side: 0, at: 0.62, w: 0.5, y0: 4.0, y1: 4.85, kind: 'window' }, { side: 1, at: 0.65, w: 0.4, y0: 4.0, y1: 4.75, kind: 'window' }, { side: 2, at: 0.4, w: 0.4, y0: 4.1, y1: 4.8, kind: 'window' }, { side: 3, at: 0.35, w: 0.45, y0: 4.0, y1: 4.8, kind: 'window' }] });
    roof(0, 0, w - 2 * th - 0.2, d - 2 * th - 0.2, 2.9, o.ruin > 0.4 ? 0.45 : 0.1);
    if (o.roof > 0) roof(0, 0, w - 2 * th - 0.2, d - 2 * th - 0.2, 5.55, 1 - o.roof);
    b.r = 4.2;
  } else if (o.type === 'store') {
    const w = 3.6 + rnd() * 0.5, d = 7.4 + rnd() * 1.6;
    room(b, b, 0, 0, w, d, { ...base, h: 2.35, roofed: true, sky: 2.1, op: [DOOR(front, 0.5), WIN(2, 0.5, 1.3)] });
    roof(0, 0, w - 2 * th + 0.3, d - 2 * th + 0.2, 2.1, o.ruin * 0.6, true);
    b.r = 4.8;
  } else {
    // Court house: two ranges and walls round a yard.
    const w = 13 + rnd() * 2, d = 11.4 + rnd() * 1.4;
    const rd = 4.4;
    room(b, b, 0, -d / 2 + rd / 2, w, rd, { ...base, h: H + 0.5, roofed: o.roof > 0.5, gap: 1 - o.roof, sky: H, op: [DOOR(0, 0.2), DOOR(0, 0.5), DOOR(0, 0.8), WIN(2, 0.3), WIN(2, 0.65)] });
    if (o.roof > 0) roof(0, -d / 2 + rd / 2, w - 2 * th, rd - 2 * th, H, 1 - o.roof);
    for (const px of [-w / 6, w / 6]) {
      const p0 = place(b, px, -d / 2 + th), p1 = place(b, px, -d / 2 + rd - th);
      b.walls.push({ ax: p0[0], az: p0[1], bx: p1[0], bz: p1[1], th: 0.42, y0: b.y0, h: H, ruin: o.ruin, mat: o.mat, plaster: o.plaster, op: [], seed: Math.floor(rnd() * 1e9), inside: 0, roofed: o.roof > 0.5, gap: 1 - o.roof, sky: H });
    }
    const rw = 4.2;
    room(b, b, -w / 2 + rw / 2, (rd) / 2, rw, d - rd, { ...base, h: H + 0.45, skip: [2], roofed: o.roof > 0.5, gap: 1 - o.roof, sky: H, op: [DOOR(1, 0.6), WIN(3, 0.4)] });
    if (o.roof > 0.3) roof(-w / 2 + rw / 2, rd / 2, rw - 2 * th, d - rd - th, H - 0.1, 1 - o.roof * 0.8);
    room(b, b, rw / 2, rd / 2, w - rw, d - rd, { ...base, th: 0.46, h: 2.1, skip: [2, 3], ruin: Math.min(1, o.ruin + 0.1), op: [{ side: 0, at: 0.5, w: 1.5, y0: 0.05, y1: 2.6, kind: 'gate' }] });
    b.r = 9;
    for (let k = 0; k < 3; k++) jarAt(-w / 2 + rw + 0.7 + k * 0.55, -d / 2 + rd + 0.8 + 0.3 * rnd(), k);
  }
  if (o.type === 'cell' || o.type === 'ell') for (let k = 0; k < 2; k++) if (rnd() < 0.55) jarAt(-1.2 + 2.2 * rnd(), -1 + rnd(), k);
  return b;
}

/** A three-sided wind tower: slotted face to the wind, louvres, pegs up one edge. */
function windTower(x, z, y0, h, ruin, seed, mat = MAT.MUD) {
  const rnd = mulberry32(seed >>> 0);
  // One face square to the wind: its outward normal looks upwind.
  return { x, z, yaw: Math.atan2(-WIND.z, -WIND.x) + (rnd() - 0.5) * 0.12, y0, walls: [], roofs: [], modules: [{ type: 'windtower', x, z, y: y0, h, side: 2.5 + 0.4 * rnd(), ruin, seed, mat }], r: 2.2, kind: 'windtower', ruin, seed };
}

/** Loose records: one wall run as a building of its own. */
function wallRun(ax, az, bx, bz, o) {
  return {
    x: (ax + bx) / 2, z: (az + bz) / 2, yaw: 0, y0: o.y0, roofs: [], modules: o.modules ?? [], kind: 'wall', ruin: o.ruin, seed: o.seed, r: Math.hypot(bx - ax, bz - az) / 2,
    walls: [{ ax, az, bx, bz, th: o.th ?? 0.62, y0: o.y0, h: o.h, ruin: o.ruin, mat: o.mat ?? MAT.STONE, plaster: o.plaster ?? 0, op: o.op ?? [], seed: o.seed, inside: 0, roofed: false }],
  };
}

/** The drowned town: lanes across and along the wind, burial growing toward the weather side. */
function planTown(world, site, seed) {
  const rnd = mulberry32((seed ^ 0x70a1) >>> 0);
  const y = world.heightAt(site.x, site.z);
  const wyaw = Math.atan2(WIND.z, WIND.x) + (rnd() - 0.5) * 0.24;
  const c = Math.cos(wyaw), s = Math.sin(wyaw);
  /** Town frame (u downwind, v across) to site-local. */
  const T = (u, v) => [u * c - v * s, u * s + v * c];
  const ground = (x, z) => world.heightAt(site.x + x, site.z + z) - y;
  /** Depth of the old street level under today's sand (m). */
  const burial = (u) => 0.35 + 2.75 * clamp((58 - u) / 116, 0, 1) ** 1.25;
  const buildings = [];
  // Three blocks of lots between two cross lanes; each block two rows back to back.
  const rows = [
    { u: -57, face: -1 }, { u: -45, face: 1 },
    { u: -21, face: -1 }, { u: -9.5, face: 1 },
    { u: 15, face: -1 }, { u: 27, face: 1 },
    { u: 51, face: -1 },
  ];
  const types = ['cell', 'ell', 'cell', 'court', 'store', 'tall', 'ell', 'cell'];
  let id = 0;
  for (let ri = 0; ri < rows.length; ri++) {
    const R = rows[ri];
    const reach = Math.sqrt(Math.max(0, 70 * 70 - R.u * R.u));
    for (const dir of [-1, 1]) {
      let v = dir * (3.6 + rnd() * 0.8);
      while (Math.abs(v) < reach - 4) {
        id++;
        let type = types[Math.floor(rnd() * types.length)];
        const wid = { cell: 7, ell: 10, court: 15.4, store: 4.8, tall: 7 }[type];
        const mid = v + (dir * wid) / 2;
        v += dir * (wid + (rnd() < 0.24 ? 1.4 + rnd() * 1.6 : 0.15));
        if (rnd() < 0.2) continue; // a gap: a yard, or a house wholly gone
        const lu = R.u + (rnd() - 0.5) * 1.6;
        if (type === 'court' && Math.abs(R.u) < 12) type = 'ell';
        const [x, z] = T(lu, mid);
        const y0 = ground(x, z) - burial(lu) * (0.85 + 0.3 * rnd());
        const deep = burial(lu) > 2.1;
        const roof = rnd() < 0.24 ? 0.45 + 0.5 * rnd() : 0;
        // Fronts look on the lane: local +z turned to +-u.
        const yaw = wyaw + (R.face > 0 ? -Math.PI / 2 : Math.PI / 2) + (rnd() - 0.5) * 0.12;
        const stone = rnd() < 0.3;
        buildings.push(buildHouse({
          type, x, z, yaw, y0, seed: (seed + id * 7919) >>> 0, mat: stone ? MAT.STONE : MAT.MUD, plaster: stone ? (rnd() < 0.5 ? 0.35 : 0) : 0.5 + 0.35 * rnd(),
          ruin: clamp(0.35 + 0.5 * rnd() - (deep ? 0.25 : 0) - roof * 0.45, 0.08, 0.95), roof,
        }));
      }
    }
  }
  // The hall: thick dressed walls round one great corbelled arch, the town's landmark.
  {
    const [x, z] = T(39.5, -17);
    const y0 = ground(x, z) - 0.7;
    const hall = { x, z, yaw: wyaw, y0, walls: [], roofs: [], modules: [], kind: 'hall', ruin: 0.4, seed: seed ^ 0x4a11, r: 13 };
    const add = (u0, v0, u1, v1, h, ruin, op = []) => {
      const a = T(39.5 + u0, -17 + v0), b = T(39.5 + u1, -17 + v1);
      hall.walls.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], th: 0.95, y0, h, ruin, mat: MAT.DRESSED, plaster: 0, op, seed: Math.floor(rnd() * 1e9), inside: -1, roofed: false });
    };
    add(-5.5, 8.5, -5.5, -8.5, 7.4, 0.62, [{ s0: 3.4, s1: 4.0, y0: 3.1, y1: 5.2, kind: 'slot' }, { s0: 8.2, s1: 8.8, y0: 3.1, y1: 5.2, kind: 'slot' }, { s0: 13, s1: 13.6, y0: 3.1, y1: 5.2, kind: 'slot' }]);
    add(5.5, -8.5, 5.5, 8.5, 7.4, 0.8, [{ s0: 3.4, s1: 4.0, y0: 3.1, y1: 5.2, kind: 'slot' }, { s0: 8.2, s1: 8.8, y0: 3.1, y1: 5.2, kind: 'slot' }]);
    add(-5.5, -8.5, 5.5, -8.5, 7.8, 0.45, [{ s0: 5.1, s1: 6.1, y0: 0.05, y1: 2.6, kind: 'door' }]);
    const g = T(39.5, -17 + 8.5);
    hall.modules.push({ type: 'corbelarch', x: g[0], z: g[1], y: y0, yaw: wyaw, span: 5.0, h: 6.9, top: 9.4, th: 1.25, wing: 3.2, seed: seed ^ 0x77, ruin: 0.2 });
    buildings.push(hall);
    // Clear the houses the hall stands on.
    for (let i = buildings.length - 2; i >= 0; i--) if (Math.hypot(buildings[i].x - x, buildings[i].z - z) < 12.5 + buildings[i].r * 0.6) buildings.splice(i, 1);
  }
  // Wind towers: one whole, one broken short.
  for (const [u, v, h, ruin] of [[-14.5, 27, 14.5, 0], [21, 34, 9.5, 0.6]]) {
    const [x, z] = T(u, v);
    for (let i = buildings.length - 1; i >= 0; i--) if (buildings[i].kind !== 'hall' && Math.hypot(buildings[i].x - x, buildings[i].z - z) < 3.4 + buildings[i].r * 0.75) buildings.splice(i, 1);
    buildings.push(windTower(x, z, ground(x, z) - burial(u), h + burial(u), ruin, seed ^ Math.round(u * 131)));
  }
  // What is left of the town wall, and a gate on the lee side.
  const RW = 73;
  for (let k = 0; k < 40; k++) {
    const a0 = (k / 40) * TAU, a1 = ((k + 1) / 40) * TAU;
    const lee = Math.cos(a0 + 0.08);
    if (lee > 0.985) continue;
    const keep = hash(seed ^ 0x3a, k >> 1) < (lee > 0 ? 0.62 : 0.4);
    if (!keep) continue;
    const p = T(Math.cos(a0) * RW, Math.sin(a0) * RW), q = T(Math.cos(a1) * RW, Math.sin(a1) * RW);
    const u = Math.cos(a0) * RW;
    buildings.push(wallRun(p[0], p[1], q[0], q[1], { y0: Math.min(ground(p[0], p[1]), ground(q[0], q[1])) - burial(u) * 0.8, h: 3.9 + 0.5 * rnd(), ruin: 0.35 + 0.45 * rnd(), seed: Math.floor(rnd() * 1e9), th: 1.0, plaster: 0.15 }));
  }
  {
    const g = T(RW, 0);
    const y0 = ground(g[0], g[1]) - 0.35;
    buildings.push({ x: g[0], z: g[1], yaw: wyaw + Math.PI / 2, y0, walls: [], roofs: [], kind: 'gate', ruin: 0.2, seed: seed ^ 0x9a7e, r: 5, modules: [{ type: 'corbelarch', x: g[0], z: g[1], y: y0, yaw: wyaw + Math.PI / 2, span: 3.4, h: 4.6, top: 6.2, th: 1.3, wing: 2.0, seed: seed ^ 0x9a7e, ruin: 0.12, leaf: true }] });
  }
  // The street rose with the sand, and people cut their doors higher as it did: every doorway
  // opens at today's level, so no room can be jumped into and not left again. The head goes up
  // a little more, for the sand that settles in the doorway.
  for (const b of buildings) for (const w of b.walls) for (const o of w.op) {
    if (o.kind !== 'door' && o.kind !== 'gate') continue;
    const q = (o.s0 + o.s1) / 2 / wallLength(w);
    const up = ground(w.ax + (w.bx - w.ax) * q, w.az + (w.bz - w.az) * q) - w.y0 - o.y0;
    if (up > 0) {
      o.y0 += up;
      o.y1 += up + 0.3;
    }
  }
  // Roof timbers where they came down: nobody has carried off the long ones.
  const down = { x: 0, z: 0, yaw: 0, y0: 0, walls: [], roofs: [], modules: [], kind: 'yard', ruin: 0, seed, r: 70 };
  for (const b of buildings) {
    if (b.walls.length < 4 || b.kind === 'hall' || b.ruin < 0.3) continue;
    const n = Math.floor(rnd() * 3.4);
    for (let k = 0; k < n; k++) {
      const a = rnd() * TAU, q = b.r * (0.2 + 0.95 * rnd());
      down.modules.push({ type: 'beam', x: b.x + Math.cos(a) * q, z: b.z + Math.sin(a) * q, yaw: b.yaw + (rnd() - 0.5) * 1.6, len: 1.1 + 2.4 * rnd(), seed: Math.floor(rnd() * 1e9) });
    }
  }
  buildings.push(down);
  return { kind: 'town', x: site.x, z: site.z, y, yaw: wyaw, r: RULES.town.r, keep: RULES.town.keep, seed, buildings, burial: true, cell: 1, route: site.route.id, seen: site.seen };
}

/** The caravan way-station: a walled yard with a well, three rooms, a shade roof, a broken gate. */
function planStation(world, site, seed) {
  const rnd = mulberry32((seed ^ 0x57a7) >>> 0);
  const y = world.heightAt(site.x, site.z);
  const ground = (x, z) => world.heightAt(site.x + x, site.z + z) - y;
  // The gate looks at the route.
  const toR = Math.atan2(site.route.z0 + (site.route.z1 - site.route.z0) * 0.5 - site.z, site.route.x0 + (site.route.x1 - site.route.x0) * 0.5 - site.x);
  const rt = site.route;
  const nx = -(rt.z1 - rt.z0) / rt.len, nz = (rt.x1 - rt.x0) / rt.len;
  const sgn = (rt.x0 - site.x) * nx + (rt.z0 - site.z) * nz > 0 ? 1 : -1;
  void toR;
  const yaw = Math.atan2(nz * sgn, nx * sgn) - Math.PI / 2 + (rnd() - 0.5) * 0.2;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const T = (x, z) => [x * c - z * s, x * s + z * c];
  const W = 28, D = 24;
  const buildings = [];
  const fl = (x, z) => {
    const p = T(x, z);
    return ground(p[0], p[1]);
  };
  const run = (x0, z0, x1, z1, h, ruin, extra = {}) => {
    const a = T(x0, z0), b = T(x1, z1);
    buildings.push(wallRun(a[0], a[1], b[0], b[1], { y0: Math.min(ground(a[0], a[1]), ground(b[0], b[1])) - 0.1, h, ruin, seed: Math.floor(rnd() * 1e9), th: 0.66, mat: MAT.STONE, plaster: 0.45, ...extra }));
  };
  // Yard walls (front +z holds the gate; the weather side has fallen).
  run(W / 2, D / 2, 2.6, D / 2, 2.5, 0.18);
  run(-2.6, D / 2, -W / 2, D / 2, 2.5, 0.3);
  run(W / 2, -D / 2, W / 2, D / 2, 2.5, 0.22);
  run(-W / 2, D / 2, -W / 2, -D / 2, 2.5, 0.92);
  run(-W / 2, -D / 2, W / 2, -D / 2, 2.5, 0.12);
  /** Discs where the drift is kept down (x, z, radius, share left). */
  const swept = [{ x: 0, z: 0, r: 9, k: 0.35 }];
  // Rooms along the back.
  const room3 = (x, z, type, roof, ruin, k) => {
    const p = T(x, z);
    const h = buildHouse({ type, x: p[0], z: p[1], yaw, y0: Math.max(fl(x - 2, z + 2.6), fl(x + 2, z + 2.6), fl(x, z + 3)) - 0.02, seed: (seed + k * 131) >>> 0, mat: MAT.MUD, plaster: 0.86, ruin, roof });
    // People still sleep here: lamps at night, and the sand is dug away from the doors.
    h.lit = true;
    for (const w of h.walls) for (const o of w.op) if (o.kind === 'door') {
      const L = wallLength(w), q = (o.s0 + o.s1) / 2 / L;
      swept.push({ x: w.ax + (w.bx - w.ax) * q, z: w.az + (w.bz - w.az) * q, r: 3.2, k: 0.05 });
    }
    buildings.push(h);
    return h;
  };
  room3(-8.7, -8.2, 'cell', 0.98, 0.05, 1);
  room3(-1.7, -8.4, 'cell', 0.98, 0.06, 2);
  room3(9.2, -7.4, 'tall', 0.95, 0.05, 3);
  // The gate, one leaf hanging, one gone.
  const g = T(0, D / 2);
  buildings.push({ x: g[0], z: g[1], yaw, y0: fl(0, D / 2) - 0.05, walls: [], roofs: [], kind: 'gate', ruin: 0.1, seed: seed ^ 0x6a7e, r: 3.6, modules: [{ type: 'corbelarch', x: g[0], z: g[1], y: fl(0, D / 2) - 0.05, yaw, span: 2.9, h: 3.5, top: 4.7, th: 1.0, wing: 1.25, seed: seed ^ 0x6a7e, ruin: 0.06, leaf: true }] });
  // Yard furniture.
  const mods = [];
  const add = (type, x, z, extra = {}) => {
    const p = T(x, z);
    mods.push({ type, x: p[0], z: p[1], y: ground(p[0], p[1]), yaw, seed: Math.floor(rnd() * 1e9), ...extra });
  };
  add('well', 3.6, 1.8);
  add('trough', 6.6, 2.6, { yaw: yaw + 0.2 });
  add('awning', W / 2 - 3.1, 3.4, { w: 4.6, d: 9.5, h: 2.35, yaw, cloth: 1 });
  add('awning', -8.7, -3.7, { w: 5.6, d: 3.2, h: 2.5, yaw, cloth: 0 });
  for (let k = 0; k < 5; k++) add('post', -10.5 + k * 2.6, 7.6 + 0.4 * rnd(), { h: 1.05 + 0.2 * rnd() });
  for (let k = 0; k < 7; k++) add('jar', -5.2 + 0.55 * (k % 4) + 0.1 * rnd(), -4.6 + 0.6 * Math.floor(k / 4), { k: k % 3 });
  add('ladder', 6.05, -6.2, { h: 6.6, yaw: yaw + Math.PI / 2 });
  buildings.push({ x: 0, z: 0, yaw, y0: 0, walls: [], roofs: [], modules: mods, kind: 'yard', ruin: 0, seed, r: 12 });
  const wt = T(-W / 2 + 2.2, -D / 2 - 2.4);
  buildings.push(windTower(wt[0], wt[1], ground(wt[0], wt[1]) - 0.2, 12.5, 0, seed ^ 0x111));
  return { kind: 'station', x: site.x, z: site.z, y, yaw, r: RULES.station.r, keep: RULES.station.keep, seed, buildings, swept, cell: 0.7, route: site.route.id, seen: site.seen };
}

/** Lone works beside the routes. */
function planLone(world, site, type, seed) {
  const rnd = mulberry32((seed ^ 0x10ae) >>> 0);
  const y = world.heightAt(site.x, site.z);
  const ground = (x, z) => world.heightAt(site.x + x, site.z + z) - y;
  const yaw = type === 'windbreak' ? Math.atan2(WIND.z, WIND.x) + Math.PI / 2 + (rnd() - 0.5) * 0.4 : rnd() * TAU;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const buildings = [];
  const run = (x0, z0, x1, z1, h, ruin, extra = {}) => {
    const ax = x0 * c - z0 * s, az = x0 * s + z0 * c, bx = x1 * c - z1 * s, bz = x1 * s + z1 * c;
    buildings.push(wallRun(ax, az, bx, bz, { y0: Math.min(ground(ax, az), ground(bx, bz)) - 0.35, h, ruin, seed: Math.floor(rnd() * 1e9), ...extra }));
  };
  if (type === 'arch') {
    buildings.push({ x: 0, z: 0, yaw, y0: -0.5, walls: [], roofs: [], kind: 'gate', ruin: 0.2, seed, r: 6, modules: [{ type: 'corbelarch', x: 0, z: 0, y: -0.5, yaw, span: 4.2 + rnd(), h: 5.6 + rnd(), top: 7.4 + rnd(), th: 1.3, wing: 2.2, seed, ruin: 0.3 }] });
    run(4.9, 0, 11 + rnd() * 5, 0.4, 3.0, 0.75, { th: 0.9 });
    run(-10 - rnd() * 5, -0.4, -4.9, 0, 3.0, 0.8, { th: 0.9 });
  } else if (type === 'cistern') {
    buildings.push({ x: 0, z: 0, yaw, y0: -1.5, walls: [], roofs: [], kind: 'cistern', ruin: 0.1, seed, r: 6, modules: [{ type: 'cistern', x: 0, z: 0, y: -1.5, yaw, w: 5.4, d: 9.5, h: 3.4, seed }] });
  } else if (type === 'windbreak') {
    const n = 3 + Math.floor(rnd() * 2);
    let x = -n * 4.6;
    let z = 0;
    for (let k = 0; k < n; k++) {
      const z1 = z + (rnd() - 0.5) * 2.4;
      if (rnd() < 0.82) run(x, z, x + 9.2, z1, 1.9 + rnd() * 0.5, 0.45 + 0.4 * rnd(), { th: 0.75 });
      x += 9.2;
      z = z1;
    }
  } else {
    buildings.push(windTower(0, 0, -0.5, 13 + rnd() * 2.5, 0, seed));
    run(1.8, 1.2, 7.5, 3.4, 2.1, 0.7);
    run(7.5, 3.4, 6.4, 8.2, 2.1, 0.8);
  }
  return { kind: 'lone', type, x: site.x, z: site.z, y, yaw, r: RULES.lone.r, keep: RULES.lone.keep, seed, buildings, cell: 0.7, route: site.route.id, seen: site.seen };
}

/**
 * Plan every site. Generator (yields often so boot and tests can time-slice).
 * @param {{ heightAt: Function, surfaceAt: Function, rockDistance: Function }} world bare heightfield
 * @param {{ seed: number, beacons: Array<{x: number, z: number, id?: string}>, camp?: {x: number, z: number},
 *           avoid?: Array<{x: number, z: number, r: number}> }} opts avoid: landmarks already placed
 */
export function* planStructures(world, opts) {
  const camp = opts.camp ?? { x: 0, z: 0 };
  const routes = routesOf(camp, opts.beacons);
  const legs = legsOf(camp, opts.beacons);
  const taken = [...(opts.avoid ?? []), ...FIELD_TABLE].map((a) => ({ x: a.x, z: a.z, r: a.r + RULES.clear }));
  const free = (x, z, r) => {
    if (Math.hypot(x - camp.x, z - camp.z) < RULES.camp + r) return false;
    if (Math.abs(x) > 5700 || Math.abs(z) > 5700) return false;
    // The largest keep-out disc over its building disc is 27 m (the town).
    if (legs.some((q) => routeDistance(q, x, z) < r + 30 + RULES.corridor)) return false;
    for (const b of opts.beacons) if (Math.hypot(x - b.x, z - b.z) < RULES.beacon + r) return false;
    for (const t of taken) if (Math.hypot(x - t.x, z - t.z) < t.r + r) return false;
    return true;
  };
  const claim = (s) => taken.push({ x: s.x, z: s.z, r: s.r + 260 });
  const sites = [];
  const pick = (list, r) => list.find((c) => world.rockDistance(c.x, c.z) > r + 15);
  let townRoute = null;
  const T = pick(yield* searchSites(world, routes, free, { r: RULES.town.r, route: RULES.town.route, t0: 0.25, t1: 0.75, side: [-370, -310, -250, 250, 310, 370], maxRelief: 9.5, relief: 4, step: 90 }), RULES.town.r);
  if (T) {
    townRoute = T.route;
    sites.push(planTown(world, T, (opts.seed ^ 0x70a10001) >>> 0));
    claim(sites[sites.length - 1]);
    yield;
  }
  const S = pick(yield* searchSites(world, routes, free, { r: 21, route: RULES.station.route, t0: 0.35, t1: 0.8, side: [-168, -140, 140, 168], maxRelief: 3, relief: 1, step: 70, skip: (r) => r === townRoute }), 30);
  if (S) {
    sites.push(planStation(world, S, (opts.seed ^ 0x57a70001) >>> 0));
    claim(sites[sites.length - 1]);
    yield;
  }
  // Lone works: at most two a route, so every ride passes something.
  const order = ['arch', 'windtower', 'cistern', 'windbreak', 'arch', 'windbreak', 'windtower', 'cistern', 'windbreak', 'arch', 'cistern', 'windbreak'];
  const used = new Map();
  const L = yield* searchSites(world, routes, free, { r: 14, route: RULES.lone.route, t0: 0.2, t1: 0.88, side: [-150, -108, 108, 150], maxRelief: 4, relief: 1.5, step: 260 });
  let k = 0;
  // Spread over the routes: take the best of each route in turn.
  for (let round = 0; round < 2; round++) {
    for (const rt of routes) {
      if (k >= order.length) break;
      const c = L.find((q) => q.route === rt && !q.used && free(q.x, q.z, 14) && world.rockDistance(q.x, q.z) > 30);
      if (!c) continue;
      c.used = true;
      used.set(rt, (used.get(rt) ?? 0) + 1);
      const site = planLone(world, c, order[k], (opts.seed ^ (0x10ae0000 + k * 977)) >>> 0);
      sites.push(site);
      taken.push({ x: site.x, z: site.z, r: 420 });
      k++;
      yield;
    }
  }
  return sites;
}
