/**
 * Can a rider get the Waker to a beacon and away again? (docs/notes/v2-play.md, "What was built".)
 * It cannot turn in less than 95 m, so a pocket it can enter may be one it cannot leave. This is a
 * search over position and heading: every 40 m the head goes straight on or bends left or right on
 * a 102 m circle, always `CLEAR` metres from rock. "In" are the states beside the spire that can
 * be reached from the open sand towards the camp, "away" those of them that get back there.
 *
 *   node tools/ride-room.mjs [beacon id]
 */
const CELL = 20; // m, position
const HEADS = 32; // headings; a bend is two of them in one step: radius 40 / 0.393 = 102 m
const STEP = 40; // m
const REACH = 1100; // m round the spire
const CLEAR = 35; // m from rock (it collides at 21 m)
const GRID = 40; // m, rock distance samples (interpolated)

/**
 * @param {{ rockDistance: (x: number, z: number) => number }} HF
 * @param {{ x: number, z: number }} site
 * @returns {{ in: number, away: number, far: number }} states beside the spire that can be reached,
 *   those that can leave, and the longest way out in metres
 */
export function rideRoom(HF, site) {
  const gn = Math.ceil(REACH / GRID) * 2 + 3;
  const g0 = -((gn - 1) / 2) * GRID;
  const rock = new Float32Array(gn * gn);
  for (let i = 0; i < gn; i++) for (let j = 0; j < gn; j++) rock[i * gn + j] = HF.rockDistance(site.x + g0 + i * GRID, site.z + g0 + j * GRID);
  const clear = (x, z) => {
    const u = (x - g0) / GRID;
    const v = (z - g0) / GRID;
    const i = Math.floor(u);
    const j = Math.floor(v);
    const a = rock[i * gn + j] + (rock[(i + 1) * gn + j] - rock[i * gn + j]) * (u - i);
    const b = rock[i * gn + j + 1] + (rock[(i + 1) * gn + j + 1] - rock[i * gn + j + 1]) * (u - i);
    return a + (b - a) * (v - j);
  };
  const n = 2 * Math.floor(REACH / CELL) + 1;
  const half = (n - 1) / 2;
  const free = new Uint8Array(n * n);
  const gate = new Uint8Array(n * n);
  const camp = Math.hypot(site.x, site.z);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = (i - half) * CELL;
      const z = (j - half) * CELL;
      const c = clear(x, z);
      free[i * n + j] = c >= CLEAR ? 1 : 0;
      if (c >= 100 && Math.hypot(site.x + x, site.z + z) < camp - 850) gate[i * n + j] = 1;
    }
  }
  // The three moves from a heading, as cell offsets.
  const moves = [];
  for (let h = 0; h < HEADS; h++) {
    for (const b of [-2, 0, 2]) {
      const mid = ((h + b / 2) / HEADS) * Math.PI * 2;
      const chord = b ? STEP * 0.9936 : STEP;
      moves.push({ dx: Math.sin(mid) * chord, dz: Math.cos(mid) * chord, h: (h + b + HEADS) % HEADS });
    }
  }
  const size = n * n * HEADS;
  // next[3 s + m]: the state after move m, -1 where rock or the edge is in the way.
  const next = new Int32Array(size * 3).fill(-1);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (!free[i * n + j]) continue;
      for (let h = 0; h < HEADS; h++) {
        for (let m = 0; m < 3; m++) {
          const v = moves[h * 3 + m];
          const fi = i + v.dx / CELL;
          const fj = j + v.dz / CELL;
          const a = Math.round(fi);
          const b = Math.round(fj);
          if (a < 0 || b < 0 || a >= n || b >= n || !free[a * n + b]) continue;
          if (clear((i - half) * CELL + v.dx / 2, (j - half) * CELL + v.dz / 2) < CLEAR) continue;
          next[((i * n + j) * HEADS + h) * 3 + m] = (a * n + b) * HEADS + v.h;
        }
      }
    }
  }
  const inn = new Uint8Array(size);
  let queue = [];
  for (let c = 0; c < n * n; c++) if (gate[c]) for (let h = 0; h < HEADS; h++) queue.push(c * HEADS + h);
  for (const s of queue) inn[s] = 1;
  while (queue.length) {
    const s = queue.pop();
    for (let m = 0; m < 3; m++) {
      const t = next[s * 3 + m];
      if (t >= 0 && !inn[t]) {
        inn[t] = 1;
        queue.push(t);
      }
    }
  }
  // Steps to the open sand, by sweeps until nothing changes.
  const out = new Int32Array(size).fill(1e9);
  for (let c = 0; c < n * n; c++) if (gate[c]) for (let h = 0; h < HEADS; h++) out[c * HEADS + h] = 0;
  for (let changed = true; changed; ) {
    changed = false;
    for (let s = 0; s < size; s++) {
      for (let m = 0; m < 3; m++) {
        const t = next[s * 3 + m];
        if (t >= 0 && out[t] + 1 < out[s]) {
          out[s] = out[t] + 1;
          changed = true;
        }
      }
    }
  }
  const res = { in: 0, away: 0, far: 0 };
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const d = Math.hypot(i - half, j - half) * CELL;
      if (d < 60 || d > 200) continue;
      for (let h = 0; h < HEADS; h++) {
        const s = (i * n + j) * HEADS + h;
        if (!inn[s]) continue;
        res.in++;
        if (out[s] < 1e9) {
          res.away++;
          res.far = Math.max(res.far, out[s] * STEP);
        }
      }
    }
  }
  return res;
}

/**
 * The way a rider who looks where he goes would take from one point to another: short, but wide
 * of rock (a cell within 60 m of it costs six times one in the open).
 * @returns {number[][]} points 40 m apart, the last one `to`; just [to] when there is no way
 */
export function widestWay(HF, from, to) {
  const G = 40;
  const key = (i, j) => i * 10000 + j;
  const gi = Math.round(from.x / G);
  const gj = Math.round(from.z / G);
  const span = Math.hypot(to.x - from.x, to.z - from.z) + 1600; // an ellipse round the two
  const cost = new Map([[key(Math.round(to.x / G), Math.round(to.z / G)), 0]]);
  const clear = new Map();
  const buckets = [[[0, Math.round(to.x / G), Math.round(to.z / G)]]];
  search: for (let b = 0; b < buckets.length; b++) {
    const list = buckets[b];
    for (let n = 0; list && n < list.length; n++) {
      const [d, i, j] = list[n];
      if (d > cost.get(key(i, j))) continue;
      if (i === gi && j === gj) break search;
      for (let a = -1; a <= 1; a++) {
        for (let c = -1; c <= 1; c++) {
          if (!a && !c) continue;
          const x = (i + a) * G;
          const z = (j + c) * G;
          const dt = Math.hypot(x - to.x, z - to.z);
          const df = Math.hypot(x - from.x, z - from.z);
          if (dt + df > span) continue;
          const k = key(i + a, j + c);
          let r = clear.get(k);
          if (r === undefined) clear.set(k, (r = HF.rockDistance(x, z)));
          if (r < 40 && Math.min(dt, df) > 120) continue;
          const m = d + G * Math.hypot(a, c) * (r > 140 ? 1 : r > 90 ? 1.4 : r > 60 ? 2.5 : 6);
          if (m >= (cost.get(k) ?? Infinity) - 1e-6) continue;
          cost.set(k, m);
          (buckets[Math.floor(m / 20)] ??= []).push([m, i + a, j + c]);
        }
      }
    }
  }
  const way = [];
  let i = gi;
  let j = gj;
  while (cost.has(key(i, j)) && way.length < 1000) {
    let best = cost.get(key(i, j));
    let bi = i;
    let bj = j;
    for (let a = -1; a <= 1; a++) {
      for (let c = -1; c <= 1; c++) {
        const d = cost.get(key(i + a, j + c));
        if (d !== undefined && d < best) {
          best = d;
          bi = i + a;
          bj = j + c;
        }
      }
    }
    if (bi === i && bj === j) break;
    i = bi;
    j = bj;
    way.push([i * G, j * G]);
  }
  way.push([to.x, to.z]);
  return way;
}

if (process.argv[1] && process.argv[1].endsWith('ride-room.mjs')) {
  const HF = await import('../src/world/heightfield.js');
  for (const s of HF.BEACON_SITES) {
    if (process.argv[2] && process.argv[2] !== s.id) continue;
    const r = rideRoom(HF, s);
    console.log(`${s.id.padEnd(13)} in ${r.in}  away ${r.away} (${((100 * r.away) / (r.in || 1)).toFixed(0)} %)  longest way out ${r.far} m`);
  }
}
