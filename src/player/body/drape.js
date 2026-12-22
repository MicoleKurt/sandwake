/**
 * Cloak drape (docs/specs/body-realism.md item 1): the fold field laid on the rendered cloak
 * surface, a band-limited hem, a doubled edge and the per-vertex valley amount (`aFold`) the
 * shader reads. Pure maths plus one allocation-free pass per frame over the render grid.
 *
 * The simulated grid (13 to 23 columns) is far too coarse to buckle into real folds, so the
 * render surface is lifted along its normal by five tubular folds: broad round crests and
 * narrow sharp valleys (`foldProfile`), deepening toward the hem (`restDepth`), deeper where
 * the cloth is squeezed (legs, turns) and flattened where the wind stretches it. The fold
 * layout is fixed to the cloth (it never animates by itself); only its depth follows the
 * cloth's compression, low-passed so it never flickers.
 * @module player/body/drape
 */

const TAU = Math.PI * 2;

/** Fold field constants (spec item 1). */
export const DRAPE = {
  /** Primary folds across the cloak. */
  count: 5,
  /** Peak-to-valley depth at the hem at rest, metres (times f^1.25). */
  depthHem: 0.065,
  /** Depth cap when a row is squeezed, metres (times f). */
  depthSqueeze: 0.09,
  /** Gather (cut width over simulated width) at the pin line and at the hem. */
  gatherPin: 1.12,
  gatherHem: 1.6,
  /** Compression low-pass time constant, seconds. */
  tau: 0.12,
  /** Secondary fold: frequency ratio and share of the depth (below f = 0.5). */
  secondF: 2.3,
  secondK: 0.3,
  /** Swags between the shoulder points, metres. */
  swag: 0.01,
  /** Cloth thickness in the body of the cloak and at the doubled hem and free edges, metres. */
  thick: 0.003,
  thickEdge: 0.007,
};

/**
 * Fold cross-section: 1 on a crest, 0 in a valley. `1 - s^2` with `s = (1 - cos) / 2` gives broad
 * rounded crests and narrower valleys that are still round (parabolic): smooth everywhere,
 * so no cusp shows as a hard dark line in the shading or a saw-tooth on the hem.
 * @param {number} phase radians
 */
export function foldProfile(phase) {
  const s = 0.5 - 0.5 * Math.cos(phase);
  return 1 - s * s;
}

/**
 * Peak-to-valley fold depth at rest for a free fraction f (0 at the pin line, 1 at the hem).
 * @param {number} f
 */
export function restDepth(f) {
  const x = f < 0 ? 0 : f > 1 ? 1 : f;
  return DRAPE.depthHem * Math.pow(x, 1.25);
}

/**
 * Hem length variation along the cloak (u 0..1), metres. Band-limited: no term above 2.7
 * cycles across the cloak, so the coarsest simulated grid (13 columns) never aliases it
 * into a random length per column (the paper-zigzag hem).
 * @param {number} u
 */
export function hemJitterBand(u) {
  return 0.022 * Math.sin(TAU * 1.1 * u + 0.4) + 0.012 * Math.sin(TAU * 2.7 * u + 2.0);
}

/**
 * Fold depth for a free fraction and a compression ratio (gather times rest over current
 * segment length). At rest the depth is `restDepth(f)`; squeezed it rises toward 0.09 f;
 * stretched (k toward 1) it flattens.
 * @param {number} f free fraction 0..1
 * @param {number} k compression: gather * rest / current length
 * @param {number} lam fold wavelength, metres
 * @param {number} gather the row's gather at rest
 */
export function foldDepth(f, k, lam, gather) {
  const A = (lam / Math.PI) * Math.sqrt(Math.max(0, k - 1));
  const squeeze = Math.min(1, Math.max(0, (k / gather - 1) / 0.3));
  const cap = restDepth(f) + (DRAPE.depthSqueeze * f - restDepth(f)) * squeeze;
  // At rest the gather alone asks for more than the cap below mid-back, so the cap rules;
  // a row stretched by the wind loses the gather and flattens.
  return Math.min(2 * A, cap);
}

/** Gather for a free fraction (a flared cut: wider at the hem). */
export function gatherAt(f) {
  return DRAPE.gatherPin + (DRAPE.gatherHem - DRAPE.gatherPin) * Math.min(1, Math.max(0, f));
}

const hash = (k) => {
  const h = Math.sin(k * 127.1 + 311.7) * 43758.5453;
  return h - Math.floor(h);
};

/**
 * Per-column fold layout on the render grid (computed once per grid).
 * @param {number} upCols render columns
 * @returns {{ phase: Float32Array, depthK: Float32Array, edge: Float32Array }}
 */
export function foldColumns(upCols) {
  const phase = new Float32Array(upCols);
  const depthK = new Float32Array(upCols);
  const edge = new Float32Array(upCols);
  for (let q = 0; q < upCols; q++) {
    const u = q / (upCols - 1);
    // Warped so the spacing is uneven; low-frequency warp only (no fold doubles back).
    const ph = TAU * DRAPE.count * u + 0.8 * Math.sin(TAU * 1.3 * u + 1.2) + 0.35 * Math.sin(TAU * 2.9 * u + 0.3);
    phase[q] = ph;
    // Each fold its own depth, 0.6 to 1.0, from a hash of its index, eased from crest to
    // crest (a jump at the valley drew a hard line in the valley shading, review round 2).
    const x = ph / TAU;
    const k = Math.floor(x);
    const t = x - k;
    const ts = t * t * (3 - 2 * t);
    depthK[q] = 0.6 + 0.4 * (hash(k + 3) + (hash(k + 4) - hash(k + 3)) * ts);
    // Eased out toward the free edges (the doubled hem lies flat), smoothly.
    const e = Math.min(1, Math.min(u, 1 - u) / 0.1);
    edge[q] = 0.15 + 0.85 * e * e * (3 - 2 * e);
  }
  return { phase, depthK, edge };
}

/**
 * Build the drape state for a cloak piece.
 * @param {{ upCols: number, upRows: number, rows: number, cols: number, vPin: number }} o
 */
export function createDrape(o) {
  const { upCols, upRows, rows, cols, vPin } = o;
  const colsT = foldColumns(upCols);
  const rowF = new Float32Array(upRows);
  for (let r = 0; r < upRows; r++) {
    const v = r / (upRows - 1);
    rowF[r] = Math.max(0, (v - vPin) / (1 - vPin));
  }
  // The fold profiles depend on the column only: tabled once (no cosine per vertex per frame).
  const prof = new Float32Array(upCols);
  const prof2 = new Float32Array(upCols);
  for (let q = 0; q < upCols; q++) {
    prof[q] = foldProfile(colsT.phase[q]);
    prof2[q] = foldProfile(DRAPE.secondF * colsT.phase[q] + 1.7);
  }
  return {
    ...colsT,
    prof,
    prof2,
    rowF,
    vPin,
    /** Low-passed compression per simulated segment. */
    kLP: new Float32Array(rows * (cols - 1)).fill(-1),
    kNow: new Float32Array(rows * (cols - 1)),
    width: new Float32Array(rows),
    lastT: -1,
    /** Valley amount per render vertex (outer layer), 0..1. */
    fold: new Float32Array(upCols * upRows),
  };
}

/**
 * Lay the fold field on the upsampled cloak surface (outer layer, piece space) along its
 * normals. Outward only, so the relief never pushes the cloth into the body under it.
 * Writes the valley amount per vertex into `D.fold`.
 * @param {ReturnType<typeof createDrape>} D
 * @param {{ cols: number, rows: number, pos: Float32Array, time?: number }} c simulated cloth
 * @param {Float32Array} restSeg rest length per simulated segment (rows x (cols - 1))
 * @param {number} upCols @param {number} upRows
 * @param {Float32Array} out positions @param {Float32Array} nrm normals (of the undisplaced surface)
 * @param {number} [step] write every step-th render vertex (distance bands)
 */
export function applyDrape(D, c, restSeg, upCols, upRows, out, nrm, step = 1) {
  const { cols, rows, pos } = c;
  const n1 = cols - 1;
  const t = c.time ?? 0;
  const dt = D.lastT < 0 ? 1 : Math.max(0, t - D.lastT);
  D.lastT = t;
  const a = 1 - Math.exp(-dt / DRAPE.tau);
  const kLP = D.kLP;
  const width = D.width;
  for (let r = 0; r < rows; r++) {
    const f = Math.max(0, (r / (rows - 1) - D.vPin) / (1 - D.vPin));
    const G = gatherAt(f);
    let w = 0;
    for (let q = 0; q < n1; q++) {
      const i = (r * cols + q) * 3;
      const d = Math.hypot(pos[i + 3] - pos[i], pos[i + 4] - pos[i + 1], pos[i + 5] - pos[i + 2]);
      const k = (G * restSeg[r * n1 + q]) / Math.max(d, 1e-4);
      const s = r * n1 + q;
      kLP[s] = kLP[s] < 0 ? k : kLP[s] + (k - kLP[s]) * a;
      w += d;
    }
    width[r] = w;
  }
  const N = DRAPE.count;
  const fold = D.fold;
  // A cape filled by the air opens its pleats: the folds fade between 4 and 14 m/s.
  const stream = 1 - smooth(4, 14, D.air ?? 0);
  // Share of the fold field drawn (the rig sets it below 1 where its simulation holds folds of its own).
  const amp = D.amp ?? 1;
  // Clearance to the body per particle (distance, direction away from it), when the rig has it.
  const cl = D.clear ?? null;
  for (let ur = 0; ur < upRows; ur += step) {
    const f = D.rowF[ur];
    const base = ur * upCols;
    if (f <= 0) {
      for (let uq = 0; uq < upCols; uq++) fold[base + uq] = 0;
      continue;
    }
    const v = ur / (upRows - 1);
    const xr = v * (rows - 1);
    const r0 = Math.min(rows - 2, Math.floor(xr));
    // Eased weights (zero slope at the simulated rows and columns): linear ones put a crease in
    // the fold relief at every simulated row, a wavy line across the back in soft light (review round 2).
    const tl = xr - r0;
    const tr = tl * tl * (3 - 2 * tl);
    const lam = (width[r0] * (1 - tr) + width[r0 + 1] * tr) / N;
    const G = gatherAt(f);
    // Fold relief starts below the shoulder blades and clears the horn on the upper back.
    // Long onsets (review round 2): over 0.2 and 0.25 of the length the folds rising and the
    // second set joining drew a wavy line across the back in soft light.
    const start = smooth(0.0, 0.45, f);
    const second = smooth(0.35, 0.95, f) * DRAPE.secondK;
    const swagK = (D.swag ?? DRAPE.swag) * (1 - smooth(0.12, 0.3, f)) * smooth(0.0, 0.06, f);
    for (let uq = 0; uq < upCols; uq += step) {
      const u = uq / (upCols - 1);
      const xc = u * n1;
      const q = Math.min(n1 - 1, Math.floor(xc));
      // Compression bilinear over the segment centres: the nearest segment per column stepped
      // the fold depth every simulated column (vertical streaks in a turn, review round 2).
      const xs = Math.min(n1 - 1, Math.max(0, xc - 0.5));
      const s0 = Math.min(Math.max(0, n1 - 2), Math.floor(xs));
      const s1 = Math.min(n1 - 1, s0 + 1);
      const tsl = xs - s0;
      const ts = tsl * tsl * (3 - 2 * tsl);
      const k =
        (kLP[r0 * n1 + s0] * (1 - ts) + kLP[r0 * n1 + s1] * ts) * (1 - tr) +
        (kLP[(r0 + 1) * n1 + s0] * (1 - ts) + kLP[(r0 + 1) * n1 + s1] * ts) * tr;
      let depth = foldDepth(f, k, lam, G) * D.depthK[uq] * D.edge[uq] * start * stream * amp;
      const o = (base + uq) * 3;
      const tcl = xc - q;
      if (cl) depth *= clearance(cl, cols, r0, tr, q, tcl * tcl * (3 - 2 * tcl), nrm[o], nrm[o + 1], nrm[o + 2]);
      const P = D.prof ? D.prof[uq] : foldProfile(D.phase[uq]);
      let d = depth * P;
      if (second > 0) d += depth * second * (D.prof2 ? D.prof2[uq] : foldProfile(DRAPE.secondF * D.phase[uq] + 1.7));
      // Swags hang between the shoulder points: curved like a smile across the back.
      if (swagK > 0) {
        const ub = 2 * u - 1;
        d += swagK * Math.sin(Math.PI * u) * foldProfile(TAU * (2.2 * f * 3 - 0.35 * ub * ub));
      }
      out[o] += nrm[o] * d;
      out[o + 1] += nrm[o + 1] * d;
      out[o + 2] += nrm[o + 2] * d;
      const fv = ((1 - P) * depth) / DRAPE.depthHem;
      fold[base + uq] = fv > 1 ? 1 : fv;
    }
  }
}

/**
 * Inner-layer thickness per render vertex: thin in the body, doubled over the last two rows
 * and the last two columns at each free edge (a turned hem).
 * @param {number} upCols @param {number} upRows
 */
export function edgeThickness(upCols, upRows) {
  const t = new Float32Array(upCols * upRows);
  for (let r = 0; r < upRows; r++) {
    for (let q = 0; q < upCols; q++) {
      const edge = r >= upRows - 2 || q < 2 || q >= upCols - 2;
      t[r * upCols + q] = edge ? DRAPE.thickEdge : DRAPE.thick;
    }
  }
  return t;
}

/**
 * How much of a fold may bulge along normal n at a render vertex: all of it away from the
 * body; toward a body part (a limb the cloth lies against) only as much as the clearance
 * allows, so a fold ridge never pushes the cloth into a shin or an arm.
 */
function clearance(cl, cols, r0, tr, q, tc, nx, ny, nz) {
  const a = (r0 * cols + q) * 4;
  const b = a + 4;
  const c = a + cols * 4;
  const d = c + 4;
  const w0 = (1 - tr) * (1 - tc), w1 = (1 - tr) * tc, w2 = tr * (1 - tc), w3 = tr * tc;
  const dist = cl[a] * w0 + cl[b] * w1 + cl[c] * w2 + cl[d] * w3;
  const gx = cl[a + 1] * w0 + cl[b + 1] * w1 + cl[c + 1] * w2 + cl[d + 1] * w3;
  const gy = cl[a + 2] * w0 + cl[b + 2] * w1 + cl[c + 2] * w2 + cl[d + 2] * w3;
  const gz = cl[a + 3] * w0 + cl[b + 3] * w1 + cl[c + 3] * w2 + cl[d + 3] * w3;
  const dn = nx * gx + ny * gy + nz * gz;
  if (dn >= 0) return 1;
  const room = smooth(0.0, 0.07, dist);
  const toward = Math.min(1, -dn * 2);
  return 1 - toward * (1 - room);
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
