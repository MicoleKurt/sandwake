/**
 * Solid parts of the buildings for the walking Caller and the camera: walls as capsules (with
 * their doors left open and buried or fallen stretches left out), everything else as discs,
 * in a 32 m grid. World metres. Pure.
 * @module world/structures/collide
 */
import { wallLength, wallTop } from './plan.js';

const CELL = 32;
export const PLAYER_R = 0.35;
/** A stretch lower than this over the sand is stepped over (m). */
export const STEP_OVER = 0.55;
/** An opening is a way through with this much head room and a sill no higher than this (m). */
const HEAD = 1.25;
const SILL = 0.6;

/**
 * @typedef {{ ax: number, az: number, bx: number, bz: number, r: number, top: number }} Solid
 *   capsule from a to b (a disc when they are equal); `top` world height it reaches
 */

/**
 * Solids of one site.
 * @param {any} site @param {(x: number, z: number) => number} sandY local top of the sand
 * @returns {Solid[]}
 */
export function solidsOf(site, sandY) {
  const out = [];
  const X = site.x, Z = site.z, Y = site.y;
  const disc = (x, z, r, top) => out.push({ ax: X + x, az: Z + z, bx: X + x, bz: Z + z, r, top: Y + top });
  for (const b of site.buildings) {
    for (const w of b.walls) {
      const L = wallLength(w);
      const dx = (w.bx - w.ax) / L, dz = (w.bz - w.az) / L;
      const r = w.th / 2;
      let start = -1;
      let top = -Infinity;
      const flush = (end, openA, openB) => {
        if (start < 0) return;
        // Capsule ends are round: pull them back so a door keeps its full width.
        const a = start + (openA ? r : 0), e = end - (openB ? r : 0);
        const p = Math.min(a, (start + end) / 2), q = Math.max(e, (start + end) / 2);
        const s0 = a <= e ? a : (p + q) / 2, s1 = a <= e ? e : s0;
        out.push({ ax: X + w.ax + dx * s0, az: Z + w.az + dz * s0, bx: X + w.ax + dx * s1, bz: Z + w.az + dz * s1, r: a <= e ? r : Math.max(0.12, (end - start) / 2), top: Y + top });
        start = -1;
        top = -Infinity;
      };
      const n = Math.max(1, Math.round(L / 0.25));
      let openA = false;
      for (let i = 0; i <= n; i++) {
        const s = (L * i) / n;
        const sand = sandY(w.ax + dx * s, w.az + dz * s);
        const yt = w.y0 + wallTop(w, s);
        const o = w.op.find((q) => s > q.s0 && s < q.s1);
        // (A wall that ends at a floor is walked over: its top is the ground there.)
        const way = o && w.y0 + o.y1 - sand > HEAD && w.y0 + o.y0 - sand < SILL && o.s1 - o.s0 > 0.8;
        // Lower ground on one side (a terrace edge) makes the wall solid from there.
        const e = r + 0.4;
        const lo = Math.min(sand, sandY(w.ax + dx * s + dz * e, w.az + dz * s - dx * e), sandY(w.ax + dx * s - dz * e, w.az + dz * s + dx * e));
        const solid = !way && yt - lo > STEP_OVER;
        if (solid) {
          if (start < 0) {
            start = s;
            openA = i > 0;
          }
          top = Math.max(top, yt);
        } else flush((L * (i - 1)) / n, openA, true);
      }
      flush(L, openA, false);
    }
    for (const m of b.modules) {
      const c = Math.cos(m.yaw ?? 0), s = Math.sin(m.yaw ?? 0);
      if (m.type === 'windtower') disc(m.x, m.z, m.side * 0.56, m.y + m.h);
      else if (m.type === 'corbelarch') {
        for (const g of [-1, 1]) {
          const u0 = m.span / 2 + m.th / 2, u1 = m.span / 2 + m.wing;
          out.push({ ax: X + m.x + g * u0 * c, az: Z + m.z + g * u0 * s, bx: X + m.x + g * Math.max(u0, u1 - 0.3) * c, bz: Z + m.z + g * Math.max(u0, u1 - 0.3) * s, r: m.th / 2, top: Y + m.y + m.top });
        }
      } else if (m.type === 'cistern') {
        const e = m.d / 2 - m.w / 2;
        out.push({ ax: X + m.x + s * e, az: Z + m.z - c * e, bx: X + m.x - s * e, bz: Z + m.z + c * e, r: m.w / 2 + 0.1, top: Y + m.y + m.h });
      } else if (m.type === 'well') disc(m.x, m.z, 1.15, m.y + 1);
      else if (m.type === 'trough') out.push({ ax: X + m.x - c * 0.9, az: Z + m.z - s * 0.9, bx: X + m.x + c * 0.9, bz: Z + m.z + s * 0.9, r: 0.36, top: Y + m.y + 0.6 });
      else if (m.type === 'jar') disc(m.x, m.z, 0.28, sandY(m.x, m.z) + 0.75);
      else if (m.type === 'post') disc(m.x, m.z, 0.1, m.y + m.h);
      else if (m.type === 'stair') {
        // Its sides, in short pieces that step down with it: he walks on at the foot only.
        const n = Math.ceil(m.len / 0.5), e = m.w / 2 + 0.12 - 0.1;
        for (let i = 0; i < n; i++) {
          const u0 = (m.len * i) / n, u1 = (m.len * (i + 1)) / n;
          const top = m.y - (u1 / m.len) * m.drop;
          for (const g of [-1, 1]) {
            const x0 = m.x + c * u0 - s * g * e, z0 = m.z + s * u0 + c * g * e;
            const x1 = m.x + c * u1 - s * g * e, z1 = m.z + s * u1 + c * g * e;
            const nx = -s * g * 0.5, nz = c * g * 0.5;
            const low = Math.min(sandY(x0 + nx, z0 + nz), sandY(x1 + nx, z1 + nz));
            if (top - low > STEP_OVER) out.push({ ax: X + x0, az: Z + z0, bx: X + x1, bz: Z + z1, r: 0.1, top: Y + top });
          }
        }
      } else if (m.type === 'awning') {
        const nd = Math.max(2, Math.round(m.d / 3.1) + 1);
        for (let i = 0; i < nd; i++) for (const g of [-1, 1]) {
          const v = -m.d / 2 + (m.d * i) / (nd - 1);
          disc(m.x + (g * m.w * c) / 2 - v * s, m.z + (g * m.w * s) / 2 + v * c, 0.09, m.y + m.h);
        }
      }
    }
  }
  return out;
}

/** A grid over many solids. */
export function createSolidGrid() {
  /** @type {Solid[]} */
  const list = [];
  /** @type {Map<number, number[]>} */
  const grid = new Map();
  const key = (i, j) => i * 100003 + j;
  /** Nearest point on a solid's axis to (x, z), into `q`. */
  const q = { x: 0, z: 0 };
  const nearest = (s, x, z) => {
    const dx = s.bx - s.ax, dz = s.bz - s.az;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 1e-9 ? Math.min(1, Math.max(0, ((x - s.ax) * dx + (z - s.az) * dz) / l2)) : 0;
    q.x = s.ax + dx * t;
    q.z = s.az + dz * t;
    return q;
  };
  return {
    list,
    add(s) {
      const id = list.push(s) - 1;
      const R = s.r + PLAYER_R + 0.1;
      for (let i = Math.floor((Math.min(s.ax, s.bx) - R) / CELL); i <= Math.floor((Math.max(s.ax, s.bx) + R) / CELL); i++) {
        for (let j = Math.floor((Math.min(s.az, s.bz) - R) / CELL); j <= Math.floor((Math.max(s.az, s.bz) + R) / CELL); j++) {
          let c = grid.get(key(i, j));
          if (!c) grid.set(key(i, j), (c = []));
          c.push(id);
        }
      }
    },
    /**
     * Push a walker out of every solid he stands in. No allocation.
     * @param {{x: number, y: number, z: number}} p @param {{x: number, z: number}} v velocity, its inward part is removed
     */
    push(p, v) {
      const c = grid.get(key(Math.floor(p.x / CELL), Math.floor(p.z / CELL)));
      if (!c) return;
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < c.length; k++) {
          const s = list[c[k]];
          if (p.y > s.top - 0.35) continue; // standing on the drift that buried it
          const n = nearest(s, p.x, p.z);
          let dx = p.x - n.x, dz = p.z - n.z;
          const R = s.r + PLAYER_R;
          const d2 = dx * dx + dz * dz;
          if (d2 >= R * R) continue;
          let d = Math.sqrt(d2);
          if (d < 1e-4) {
            // Exactly on the axis: leave across the wall.
            dx = -(s.bz - s.az) || 1;
            dz = s.bx - s.ax;
            d = Math.hypot(dx, dz);
          }
          const nx = dx / d, nz = dz / d;
          p.x = n.x + nx * R;
          p.z = n.z + nz * R;
          const vn = v.x * nx + v.z * nz;
          if (vn < 0) {
            v.x -= nx * vn;
            v.z -= nz * vn;
          }
        }
      }
    },
    /** Free length of a ray from (x, y, z) along a unit direction, up to `len` (camera arm). */
    clearLength(x, y, z, dx, dy, dz, len, pad = 0.18) {
      const c = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
      const e = grid.get(key(Math.floor((x + dx * len) / CELL), Math.floor((z + dz * len) / CELL)));
      if (!c && !e) return len;
      for (let i = 1; i <= 12; i++) {
        const s = (len * i) / 12;
        const px = x + dx * s, py = y + dy * s, pz = z + dz * s;
        const cell = grid.get(key(Math.floor(px / CELL), Math.floor(pz / CELL)));
        if (!cell) continue;
        for (let k = 0; k < cell.length; k++) {
          const w = list[cell[k]];
          if (py > w.top + pad || w.r < 0.15) continue;
          const n = nearest(w, px, pz);
          if ((px - n.x) ** 2 + (pz - n.z) ** 2 < (w.r + pad) ** 2) return Math.max(0.6, s - len / 12);
        }
      }
      return len;
    },
    /** Solids within r of a point as x, z, radius triples (nearest point of each). */
    near(x, z, r, out) {
      for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i++) {
        for (let j = Math.floor((z - r) / CELL); j <= Math.floor((z + r) / CELL); j++) {
          const c = grid.get(key(i, j));
          if (!c) continue;
          for (const id of c) {
            const n = nearest(list[id], x, z);
            if (Math.hypot(n.x - x, n.z - z) < list[id].r + r) out.push(n.x, n.z, list[id].r);
          }
        }
      }
    },
  };
}
