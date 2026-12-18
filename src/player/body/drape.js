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
  thick: 0.0025,
  thickEdge: 0.0065,
};

/**
 * Fold cross-section: 1 on a crest, 0 in a valley. `pow(0.5 + 0.5 cos, 0.6)` gives broad
 * rounded crests and narrow sharp valleys (a tube, not a sine).
 * @param {number} phase radians
 */
export function foldProfile(phase) {
  return Math.pow(0.5 + 0.5 * Math.cos(phase), 0.6);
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
    // Each fold its own fixed depth, 0.6 to 1.0, from a hash of its index.
    const k = Math.floor((ph + Math.PI) / TAU);
    depthK[q] = 0.6 + 0.4 * hash(k + 3);
    // Shallower toward the free edges (a rolled, doubled hem), never flat.
    const e = Math.min(u, 1 - u);
    edge[q] = 0.45 + 0.55 * Math.min(1, e / 0.08);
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
  return {
    ...colsT,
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
 */
export function applyDrape(D, c, restSeg, upCols, upRows, out, nrm) {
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
  for (let ur = 0; ur < upRows; ur++) {
    const f = D.rowF[ur];
    const base = ur * upCols;
    if (f <= 0) {
      for (let uq = 0; uq < upCols; uq++) fold[base + uq] = 0;
      continue;
    }
    const v = ur / (upRows - 1);
    const xr = v * (rows - 1);
    const r0 = Math.min(rows - 2, Math.floor(xr));
    const tr = xr - r0;
    const lam = (width[r0] * (1 - tr) + width[r0 + 1] * tr) / N;
    const G = gatherAt(f);
    // Fold relief starts below the shoulder blades and clears the horn on the upper back.
    const start = smooth(0.0, 0.14, f);
    const second = smooth(0.45, 0.7, f) * DRAPE.secondK;
    const swagK = DRAPE.swag * (1 - smooth(0.12, 0.3, f)) * smooth(0.0, 0.06, f);
    for (let uq = 0; uq < upCols; uq++) {
      const u = uq / (upCols - 1);
      const xc = u * n1;
      const q = Math.min(n1 - 1, Math.floor(xc));
      const k = kLP[r0 * n1 + q] * (1 - tr) + kLP[(r0 + 1) * n1 + q] * tr;
      const depth = foldDepth(f, k, lam, G) * D.depthK[uq] * D.edge[uq] * start;
      const ph = D.phase[uq];
      const P = foldProfile(ph);
      let d = depth * P;
      if (second > 0) d += depth * second * foldProfile(DRAPE.secondF * ph + 1.7);
      // Swags hang between the shoulder points: curved like a smile across the back.
      if (swagK > 0) {
        const ub = 2 * u - 1;
        d += swagK * Math.sin(Math.PI * u) * foldProfile(TAU * (2.2 * f * 3 - 0.35 * ub * ub));
      }
      const o = (base + uq) * 3;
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

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
