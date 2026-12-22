/**
 * The cliff settlement (v2-structures plan 4.4): three terraces of houses at the foot of a
 * butte, held by rubble walls and joined by stairs, still lived in. Its shape follows the rock:
 * everything is laid out along the outline that `obstaclesNear` reports, on the ground that
 * `groundAt` reports, so it fits whatever formation stands there. Pure, seeded.
 *
 * Frame of the layout: `s` metres along the foot (0 in the middle), `q` metres out from the
 * rock; heights over the site's datum.
 * @module world/structures/cliff
 */
import { mulberry32 } from '../../core/rng.js';
import { buildHouse, routeDistance, RULES, MAT, WIND } from './plan.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Terraces from the lowest up: outer edge (m from the rock), half length along the foot. */
export const TERRACES = Object.freeze([
  Object.freeze({ q: 25, half: 33 }),
  Object.freeze({ q: 15.4, half: 25 }),
  Object.freeze({ q: 6.6, half: 16 }),
]);
/** Stairs: tread width (m), run per metre of rise. */
export const STAIR = Object.freeze({ w: 1.7, run: 1.45 });
const WALL = 0.6;
/** The Waker's keep-out disc round the settlement (m). */
const KEEP = 75;

/**
 * Buttes worth a look, best first (before any rock is measured).
 * @param {Array<{ type: string, x: number, z: number, r: number }>} landmarks
 * @param {{ routes: any[], beacons: any[], avoid: Array<{ x: number, z: number, r: number }>, legs?: any[] }} o
 */
export function cliffCandidates(landmarks, o) {
  const out = [];
  for (const m of landmarks) {
    if (m.type === 'arch' || m.r < 26 || m.r > 190) continue;
    let near = Infinity, route = null;
    for (const r of o.routes) {
      const d = routeDistance(r, m.x, m.z);
      if (d < near) {
        near = d;
        route = r;
      }
    }
    const gap = near - m.r;
    if (gap < 150 || gap > 1300) continue;
    if (Math.hypot(m.x, m.z) < RULES.camp + m.r || o.beacons.some((b) => Math.hypot(b.x - m.x, b.z - m.z) < RULES.beacon * 0.7 + m.r)) continue;
    // Not across the ride from one beacon to the next (the houses stand up to 45 m off the rock).
    if (o.legs?.some((q) => routeDistance(q, m.x, m.z) < m.r + 45 + KEEP + RULES.corridor)) continue;
    if (o.avoid.some((a) => Math.hypot(a.x - m.x, a.z - m.z) < a.r + m.r + 60)) continue;
    out.push({ m, route, score: Math.abs(gap - 330) + (m.r < 40 ? 200 : 0) + Math.abs(m.r - 80) });
  }
  return out.sort((a, b) => a.score - b.score);
}

/**
 * Lay the settlement out at one butte, or null when the ground does not suit.
 * @param {{ m: any, route: any }} cand
 * @param {{ groundAt: (x: number, z: number) => number, radiusAt: (x: number, z: number) => number, sandAt: (x: number, z: number) => number,
 *   blocked: (x: number, z: number, r: number) => boolean, routes: any[], seed: number }} o
 *   radiusAt: outline radius of the butte towards a point; sandAt: height of the plain sand;
 *   blocked: does another rock stand there?
 */
export function planCliff(cand, o) {
  const { m, route } = cand;
  const t = clamp(((m.x - route.x0) * (route.x1 - route.x0) + (m.z - route.z0) * (route.z1 - route.z0)) / route.len ** 2, 0, 1);
  const toRoute = Math.atan2(route.z0 + (route.z1 - route.z0) * t - m.z, route.x0 + (route.x1 - route.x0) * t - m.x);
  let best = null;
  for (let k = -6; k <= 6; k++) {
    const p = placeAt(m, toRoute + k * 0.16, o);
    if (p && (!best || p.cost + Math.abs(k) * 0.35 < best.cost)) best = { ...p, cost: p.cost + Math.abs(k) * 0.35 };
  }
  return best ? layout(m, route, best, o) : null;
}

/** The foot of the rock round one bearing: outline, floors, and how well it suits. */
function placeAt(m, a0, o) {
  const R0 = o.radiusAt(m.x + Math.cos(a0) * (m.r + 40), m.z + Math.sin(a0) * (m.r + 40));
  if (!(R0 > 5)) return null;
  const step = 2, n = 21; // samples to either side
  const raw = [];
  for (let i = -n; i <= n; i++) {
    const a = a0 + (i * step) / (R0 + 12);
    raw.push(o.radiusAt(m.x + Math.cos(a) * (m.r + 40), m.z + Math.sin(a) * (m.r + 40)));
  }
  // The outline the terraces follow: smooth, and never outside the rock's own.
  const R = raw.map((_, i) => {
    let s = 0, w = 0, lo = Infinity;
    for (let j = -4; j <= 4; j++) {
      const v = raw[clamp(i + j, 0, raw.length - 1)];
      const g = 5 - Math.abs(j);
      s += v * g;
      w += g;
      lo = Math.min(lo, v);
    }
    return s / w * 0.5 + lo * 0.5;
  });
  const lo = Math.min(...R), hi = Math.max(...R);
  if (hi - lo > 26) return null;
  const at = (s, q) => {
    const u = clamp(s / step + n, 0, 2 * n - 1.001);
    const i = Math.floor(u);
    const a = a0 + s / (R0 + 12);
    const r = R[i] + (R[i + 1] - R[i]) * (u - i) + q;
    return [m.x + Math.cos(a) * r, m.z + Math.sin(a) * r, a];
  };
  // Floors clear the talus; the lowest wall stands on the open sand.
  const floors = [];
  let cost = 0;
  let under = 0;
  for (let i = 0; i < 3; i++) {
    const T = TERRACES[i];
    const inner = i < 2 ? TERRACES[i + 1].q : 1.5;
    const g = [];
    let edgeLo = Infinity;
    for (let s = -T.half; s <= T.half; s += 3) {
      for (let q = inner; q <= T.q; q += 2) {
        const p = at(s, q);
        g.push(o.groundAt(p[0], p[1]));
      }
      const e = at(s, T.q + 0.6);
      const h = o.groundAt(e[0], e[1]);
      edgeLo = Math.min(edgeLo, h);
      if (i === 0) {
        const f = at(s, T.q + 9);
        if (o.blocked(f[0], f[1], 6) || o.blocked(e[0], e[1], 3)) return null;
      }
    }
    g.sort((a, b) => a - b);
    const y = Math.max(g[Math.floor(g.length * 0.93)] + 0.15, i ? floors[i - 1] + 2.7 : edgeLo + 1.3);
    const tall = i ? y - floors[i - 1] : y - edgeLo;
    if (tall > (i ? 5.2 : 6.5)) return null;
    cost += (tall - 2.8) ** 2 * 0.25;
    under = Math.max(under, g[g.length - 1] - y);
    floors.push(y);
  }
  return { a0, at, floors, cost: cost + (hi - lo) * 0.16 + under * 0.4 };
}

function layout(m, route, P, o) {
  const rnd = mulberry32((o.seed ^ 0xc11f) >>> 0);
  const { at, floors } = P;
  const [X, Z] = at(0, 12);
  if (o.routes.some((r) => routeDistance(r, X, Z) < RULES.corridor + KEEP)) return null;
  const Y = o.sandAt(X, Z);
  const F = floors.map((y) => y - Y);
  /** Layout to site-local. */
  const L = (s, q) => {
    const p = at(s, q);
    return [p[0] - X, p[1] - Z];
  };
  /** Bearing square to the foot at s, away from the rock. */
  const out = (s) => {
    const p = at(s - 1.5, 10), q = at(s + 1.5, 10);
    return Math.atan2(-(q[0] - p[0]), q[1] - p[1]);
  };
  const g = (x, z) => o.groundAt(X + x, Z + z) - Y;
  const buildings = [];
  const mods = [];
  const stairs = [];
  /** Per terrace the line its edge wall really follows: [s, x, z], straight between points. */
  const edges = [];
  // Where the stairs climb: never above one another.
  const gate = [-7.5 + 4 * rnd(), 9 + 4 * rnd(), -4 + 5 * rnd()];
  for (let i = 0; i < 3; i++) {
    const T = TERRACES[i];
    const below = (x, z) => Math.max(g(x, z), i ? F[i - 1] : -1e9);
    const wall = (a, b, ruin, seed, op = []) => {
      const base = Math.min(below(a[0], a[1]), below(b[0], b[1]), below((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) - 0.55;
      const y0 = Math.min(base, F[i] - 0.6);
      buildings.push({
        x: (a[0] + b[0]) / 2, z: (a[1] + b[1]) / 2, yaw: 0, y0, roofs: [], modules: [], kind: 'wall', ruin, seed, r: 4,
        walls: [{ ax: a[0], az: a[1], bx: b[0], bz: b[1], th: WALL, y0, h: F[i] + 0.72 - y0, ruin, mat: MAT.STONE, plaster: 0.12, op: op.map((q) => ({ ...q, y0: F[i] - y0, y1: F[i] - y0 + 3 })), seed, inside: 0, roofed: false }],
      });
    };
    // The retaining wall along the edge, broken at the head of the stair.
    const k = Math.round((2 * T.half) / 5.5);
    const G = clamp(gate[i], -T.half + 4, T.half - 4);
    const cut = [G - STAIR.w / 2 - 0.05, G + STAIR.w / 2 + 0.05];
    const S = [];
    for (let j = 0; j <= k; j++) {
      const s = -T.half + (2 * T.half * j) / k;
      if (s < cut[0] - 1.2 || s > cut[1] + 1.2) S.push(s);
    }
    S.push(cut[0], cut[1]);
    S.sort((a, b) => a - b);
    edges.push(S.map((s) => [s, ...L(s, T.q)]));
    for (let j = 0; j + 1 < S.length; j++) {
      const a = L(S[j], T.q), b = L(S[j + 1], T.q);
      const seed = Math.floor(rnd() * 1e9);
      if (S[j] === cut[0]) {
        // Under the head of the stair the wall stops at the floor.
        const y0 = Math.min(below(a[0], a[1]), below(b[0], b[1])) - 0.55;
        buildings.push({ x: a[0], z: a[1], yaw: 0, y0, roofs: [], modules: [], kind: 'wall', ruin: 0, seed, r: 2, walls: [{ ax: a[0], az: a[1], bx: b[0], bz: b[1], th: WALL, y0, h: F[i] - 0.03 - y0, ruin: 0, mat: MAT.STONE, plaster: 0, op: [], seed, inside: 0, roofed: false }] });
      } else wall(a, b, 0.05 + 0.13 * rnd(), seed);
    }
    // Its ends turn back into the rock.
    for (const e of [-1, 1]) {
      const from = i < 2 ? TERRACES[i + 1].q + (TERRACES[i + 1].half < T.half - 1 ? -TERRACES[i + 1].q - 1 : 0) : -1.5;
      const m2 = (T.q + from) / 2;
      wall(L(e * T.half, T.q), L(e * T.half, m2), 0.12, Math.floor(rnd() * 1e9));
      wall(L(e * T.half, m2), L(e * T.half, from), 0.12, Math.floor(rnd() * 1e9));
    }
    // The floor: beaten earth from the edge back into the rock.
    const line = [];
    for (const s of S) line.push([L(s, T.q), L(s, -2.5)]);
    mods.push({ type: 'terrace', x: L(0, T.q / 2)[0], z: L(0, T.q / 2)[1], y: F[i], line });
    // The stair, straight out from the wall.
    const head = L(G, T.q + WALL / 2);
    const a = out(G);
    let foot = 0;
    // As long as it takes to reach the ground in front of it.
    for (let q = 0.3; q < 13; q += 0.3) {
      const y = F[i] - q / STAIR.run;
      foot = q;
      if (y <= below(head[0] + Math.cos(a) * q, head[1] + Math.sin(a) * q) - 0.05) break;
    }
    const st = { type: 'stair', x: head[0], z: head[1], y: F[i], yaw: a, w: STAIR.w, len: foot, drop: foot / STAIR.run, seed: Math.floor(rnd() * 1e9) };
    stairs.push(st);
    mods.push(st);
    // Houses, their doors on the lane behind the wall.
    const back = i < 2 ? TERRACES[i + 1].q : 1;
    const next = i < 2 ? clamp(gate[i + 1], -TERRACES[i + 1].half + 4, TERRACES[i + 1].half - 4) : 1e9;
    let s = -T.half + 1.2 + rnd() * 1.5;
    while (s < T.half - 6.5) {
      const type = i === 2 && Math.abs(s + 3) < 5 ? 'tall' : i === 0 && rnd() < 0.2 ? 'store' : 'cell';
      const wid = type === 'store' ? 4.6 : 7;
      const mid = s + wid / 2;
      s += wid + (rnd() < 0.4 ? 0.3 : 1.2 + 1.8 * rnd());
      // Room for the stair to the terrace above.
      if (i < 2 && Math.abs(mid - next) < wid / 2 + STAIR.w / 2 + 0.5 && Math.abs(mid) < TERRACES[i + 1].half + 5) continue;
      if (rnd() < 0.09) continue;
      const depth = type === 'store' ? 4.4 : 2.95;
      const q = i === 2 ? 1.0 : Math.max(back + depth - 0.6, T.q - 2.3 - depth);
      const p = L(mid, q);
      const h = buildHouse({ type, x: p[0], z: p[1], yaw: out(mid) - Math.PI / 2 + (rnd() - 0.5) * 0.05, y0: F[i] + 0.03, seed: Math.floor(rnd() * 1e9), mat: MAT.MUD, plaster: 0.84 + 0.14 * rnd(), ruin: 0.03 + 0.05 * rnd(), roof: 0.99 });
      h.lit = rnd() < 0.8;
      h.modules = h.modules.filter((x) => x.type !== 'jar');
      buildings.push(h);
      if (rnd() < 0.5 && type === 'cell') {
        const f = L(mid, q + depth + 1.0);
        mods.push({ type: 'awning', x: f[0], z: f[1], y: F[i], yaw: out(mid) - Math.PI, w: 2.0, d: 4.4, h: 2.45, cloth: rnd() < 0.55 ? 1 : 0, seed: Math.floor(rnd() * 1e9) });
      } else if (rnd() < 0.7) {
        for (let c = 0; c < 3; c++) {
          const j = L(mid - 2.2 + c * 0.6, q + depth + 0.45);
          mods.push({ type: 'jar', x: j[0], z: j[1], y: F[i], k: c % 3, yaw: 0 });
        }
      }
      if (type === 'tall') {
        const l = L(mid + 3.6, q + 1.2);
        mods.push({ type: 'ladder', x: l[0], z: l[1], y: F[i], yaw: out(mid) - Math.PI / 2, h: 6.4, seed: 5 });
      }
    }
  }
  // Two wind towers over the roofs.
  for (const [s, q, i, h] of [[-13.2, 2.2, 2, 11.5], [21.5, 11.5, 1, 13]]) {
    const p = L(s, q);
    for (let k = buildings.length - 1; k >= 0; k--) if (buildings[k].walls.length > 2 && Math.hypot(buildings[k].x - p[0], buildings[k].z - p[1]) < 4.6) buildings.splice(k, 1);
    const seed = Math.floor(rnd() * 1e9);
    buildings.push({ x: p[0], z: p[1], yaw: 0, y0: F[i], walls: [], roofs: [], r: 2.2, kind: 'windtower', ruin: 0, seed, modules: [{ type: 'windtower', x: p[0], z: p[1], y: F[i] - 0.3, h, side: 2.5, ruin: 0, seed, mat: MAT.MUD, yaw: Math.atan2(-WIND.z, -WIND.x) }] });
  }
  // Every door leads out: no house whose door opens on the edge wall, no awning post or jar in a doorway.
  const doorsOf = (b) => b.walls.flatMap((w) => w.op.filter((q) => q.kind === 'door').map((q) => {
    const t = (q.s0 + q.s1) / 2 / Math.hypot(w.bx - w.ax, w.bz - w.az);
    return [w.ax + (w.bx - w.ax) * t, w.az + (w.bz - w.az) * t];
  }));
  const drop = (test) => {
    for (let k = mods.length - 1; k >= 0; k--) if ((mods[k].type === 'awning' || mods[k].type === 'jar') && test(mods[k])) mods.splice(k, 1);
  };
  const edgeWalls = buildings.filter((b) => b.kind === 'wall').map((b) => b.walls[0]);
  for (let k = buildings.length - 1; k >= 0; k--) {
    const b = buildings[k];
    if (b.walls.length < 3) continue;
    const shut = doorsOf(b).some(([x, z]) => edgeWalls.some((w) => {
      const dx = w.bx - w.ax, dz = w.bz - w.az;
      const t = clamp(((x - w.ax) * dx + (z - w.az) * dz) / (dx * dx + dz * dz), 0, 1);
      return Math.hypot(w.ax + dx * t - x, w.az + dz * t - z) < w.th / 2 + 1.1;
    }));
    if (!shut) continue;
    buildings.splice(k, 1);
    drop((q) => Math.hypot(q.x - b.x, q.z - b.z) < 4.8);
  }
  // Where the rock comes within two metres of an open door the lane ends in a pocket: a gap in the
  // nearest edge wall with room on both sides leads down to the terrace below.
  const intoRock = (x, z) => Math.hypot(X + x - m.x, Z + z - m.z) < o.radiusAt(X + x, Z + z);
  const along = (w, x, z) => ((x - w.ax) * (w.bx - w.ax) + (z - w.az) * (w.bz - w.az)) / Math.hypot(w.bx - w.ax, w.bz - w.az);
  const on = (w, s) => {
    const t = s / Math.hypot(w.bx - w.ax, w.bz - w.az);
    return [w.ax + (w.bx - w.ax) * t, w.az + (w.bz - w.az) * t];
  };
  const houseWalls = buildings.filter((b) => b.walls.length > 2).flatMap((b) => b.walls);
  const roomAt = (x, z) => !intoRock(x, z) && houseWalls.every((w) => {
    const [u, v] = on(w, clamp(along(w, x, z), 0, Math.hypot(w.bx - w.ax, w.bz - w.az)));
    return Math.hypot(u - x, v - z) > 1;
  });
  for (const [x, z] of buildings.flatMap(doorsOf)) {
    if (intoRock(x, z) || !Array.from({ length: 24 }, (_, k) => (k / 24) * TAU).some((a) => intoRock(x + 2 * Math.cos(a), z + 2 * Math.sin(a)))) continue;
    let best = null;
    for (const w of edgeWalls) {
      const len = Math.hypot(w.bx - w.ax, w.bz - w.az);
      if (len < 2.6 || w.op.length) continue;
      const nx = (w.bz - w.az) / len, nz = -(w.bx - w.ax) / len;
      for (let s = 1.2; s <= len - 1.2; s += 0.2) {
        const [u, v] = on(w, s);
        const d = Math.hypot(u - x, v - z);
        if (d < 5 && (!best || d < best.d) && [-1.2, 1.2].every((e) => roomAt(u + nx * e, v + nz * e))) best = { w, s, d };
      }
    }
    if (!best) continue;
    const y0 = best.w.h - 0.72;
    best.w.op.push({ s0: best.s - 0.8, s1: best.s + 0.8, y0, y1: y0 + 3, kind: 'gate' });
  }
  const doors = buildings.flatMap(doorsOf);
  drop((q) => {
    const c = Math.cos(q.yaw), n = Math.sin(q.yaw);
    const feet = q.type === 'jar' ? [[q.x, q.z]] : [-1, 1].flatMap((g) => [-1, 1].map((v) => [q.x + (g * q.w * c - v * q.d * n) / 2, q.z + (g * q.w * n + v * q.d * c) / 2]));
    return feet.some(([x, z]) => doors.some((d) => Math.hypot(d[0] - x, d[1] - z) < 1.1));
  });
  // Modules go with the building chunk they stand in.
  for (const q of mods) buildings.push({ x: q.x, z: q.z, yaw: 0, y0: 0, walls: [], roofs: [], modules: [q], kind: 'yard', ruin: 0, seed: q.seed ?? 1, r: 3 });

  const inverse = (x, z) => {
    // Site-local to layout: bearing gives s, radius gives q.
    const wx = X + x - m.x, wz = Z + z - m.z;
    let da = Math.atan2(wz, wx) - P.a0;
    da -= Math.round(da / TAU) * TAU;
    const s = da * P.arc;
    const e = at(s, 0);
    return [s, Math.hypot(wx, wz) - Math.hypot(e[0] - m.x, e[1] - m.z)];
  };
  // Metres of `s` per radian (the same constant `at` divides by).
  P.arc = 1 / (at(1, 0)[2] - at(0, 0)[2]);
  /** Metres that (x, z) lies outside the edge wall of terrace i (walls are straight, the foot is not). */
  const beyond = (i, s, x, z) => {
    const E = edges[i];
    if (s < E[0][0] - 0.12 || s > E[E.length - 1][0] + 0.12) return 1e9; // (the floor runs in under the end walls)
    let j = 0;
    while (j + 2 < E.length && E[j + 1][0] < s) j++;
    const a = E[j], b = E[j + 1];
    const dx = b[1] - a[1], dz = b[2] - a[2];
    return ((x - a[1]) * dz - (z - a[2]) * dx) / Math.hypot(dx, dz);
  };
  const floorAt = (x, z) => {
    let h = -1e9;
    const [s, q] = inverse(x, z);
    if (q > -3.5 && q < 26 && Math.abs(s) < 34) for (let i = 0; i < 3; i++) if (beyond(i, s, x, z) <= 0.12) h = Math.max(h, F[i]);
    for (const t2 of stairs) {
      const dx = x - t2.x, dz = z - t2.z;
      const c = Math.cos(t2.yaw), n = Math.sin(t2.yaw);
      const u = dx * c + dz * n, v = -dx * n + dz * c;
      if (Math.abs(v) <= t2.w / 2 + 0.12 && u > -WALL && u < t2.len) h = Math.max(h, t2.y - Math.max(0, u) / STAIR.run);
    }
    return h;
  };
  return {
    kind: 'cliff', type: 'cliff', x: X, z: Z, y: Y, yaw: P.a0 - Math.PI / 2, r: 42, keep: KEEP, seed: o.seed, buildings, route: route.id, seen: 1, stairs, floors: F, floorAt,
    /** Exact height of the ground and of what is built on it (no blown sand here). */
    ground: (x, z) => Math.max(g(x, z), floorAt(x, z)),
    at: (s, q) => L(s, q),
  };
}
