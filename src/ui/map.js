/**
 * The chart: a full-screen parchment map (M) of the 12 km charted region with fog of war,
 * and the data source of the rotating minimap (`./minimap.js`).
 *
 * The survey itself lives in `./map-survey.js` and runs in a small pool of Web Workers, so
 * readiness does not depend on the frame rate: workers sample heights (1025²) and classes
 * (513²) in row bands, the main thread assembles them and hands the grids back, then the
 * workers shade the sheet in row bands and trace its hachures. The main thread only uploads
 * finished rows (128 per frame), strokes hachures in chunks, bakes the border one element
 * per frame and lays out the lettering. Without workers the same stages run here in time
 * slices.
 *
 * The baked sheet holds paper, washes, relief, contours, hachures, border and folds.
 * Everything that must stay legible or must sit above the fog is drawn as vectors every
 * redraw: region names, rose, scale bar, cartouche, coordinates, legend, symbols, beacons,
 * the Waker and the player. Above 1.3x magnification the chart is re-shaded at screen
 * resolution in world-aligned tiles (from the grids at 5.9 m per pixel, from fresh heights
 * with their own shadows and hachures at 2.9 m per pixel), so contours, crests, shadows and
 * hachures stay crisp at 6x.
 *
 * Fog of war lives in `ctx.state.fog` (`{ w, h, data: Uint8Array(65536), rev }`, one cell is
 * 46.875 m); `encodeFog` / `decodeFog` are the pure persistence pair. The veil is shaded per
 * pixel with a noisy ink-wash edge; its hatching is laid at view time at a constant 6 px
 * pitch so it stays crisp at any zoom.
 *
 * Everything above the "System" section is pure (no DOM, no ctx) and unit-tested.
 * @module ui/map
 */
import './map.css';
import { createMinimap } from './minimap.js';
import { FIRST_CAMP, REGIONS } from '../world/heightfield.js';
import { WORM } from '../worm/wormSim.js';
import { mulberry32 } from '../core/rng.js';
import { device } from '../core/device.js'; // device: fewer workers on phones
import {
  CONV,
  SURFACE,
  PAPER,
  chartPixel,
  hillShade,
  contourAlpha,
  createValueNoise,
  createTexel,
  inkTexel,
  washOf,
  createChartSurvey,
  createGrids,
  computeWaterLevel,
  deriveRows,
  renderTile,
  sheetGeometry,
  hachureStrokes,
  layoutRegionLabels,
  labelLayout,
} from './map-survey.js';

export {
  CONV,
  SURFACE,
  chartPixel,
  hillShade,
  contourAlpha,
  createValueNoise,
  createTexel,
  inkTexel,
  washOf,
  createChartSurvey,
  createGrids,
  renderTile,
  hachureStrokes,
  layoutRegionLabels,
};

/**
 * @typedef {Object} ChartWorld
 * @property {(x: number, z: number) => number} heightAt
 * @property {(x: number, z: number) => 'sand'|'rock'|'salt'|'water'} surfaceAt
 * @property {(x: number, z: number) => {id: string, name: string, index: number, weights?: ArrayLike<number>}} regionAt
 */

/** Relief resolution per quality preset (WP2 spec 12). */
const BUDGET = {
  low: { relief: 1024 },
  medium: { relief: 1024 },
  high: { relief: 2048 },
  ultra: { relief: 2048 },
};

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------------------
// Pure: fog of war

/**
 * Create an empty fog record (`ctx.state.fog`).
 * @returns {{ w: number, h: number, data: Uint8Array, rev: number }}
 */
export function createFog() {
  return { w: CONV.FOG_N, h: CONV.FOG_N, data: new Uint8Array(CONV.FOG_N * CONV.FOG_N), rev: 0 };
}

/**
 * Reveal a soft disc: `value = max(value, 255 * clamp((radius - d) / 93.75, 0, 1))`.
 * @param {Uint8Array} data FOG_N² cells, row-major, north row first
 * @param {number} x metres
 * @param {number} z metres
 * @param {number} radius metres
 * @param {number} [half] charted half size, metres
 * @returns {boolean} whether any cell changed
 */
export function revealFog(data, x, z, radius, half = CONV.HALF) {
  const n = CONV.FOG_N;
  const cell = (2 * half) / n;
  const cx = (x + half) / cell - 0.5;
  const cz = (z + half) / cell - 0.5;
  const rc = radius / cell;
  const i0 = Math.max(0, Math.floor(cx - rc));
  const i1 = Math.min(n - 1, Math.ceil(cx + rc));
  const j0 = Math.max(0, Math.floor(cz - rc));
  const j1 = Math.min(n - 1, Math.ceil(cz + rc));
  let changed = false;
  for (let j = j0; j <= j1; j++) {
    const dz = (j - cz) * cell;
    for (let i = i0; i <= i1; i++) {
      const dx = (i - cx) * cell;
      const d = Math.sqrt(dx * dx + dz * dz);
      const v = Math.round(255 * clamp01((radius - d) / CONV.FOG_RAMP));
      const k = j * n + i;
      if (v > data[k]) {
        data[k] = v;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Encode a fog mask: threshold at 128, row-major runs alternating unseen/seen (starting
 * with an unseen run, possibly empty), each run a LEB128 varint, then `'F1.' + base64`.
 * @param {Uint8Array} data FOG_N² cells
 * @returns {string}
 */
export function encodeFog(data) {
  const bytes = [];
  const push = (len) => {
    let v = len;
    while (v >= 128) {
      bytes.push((v & 127) | 128);
      v >>>= 7;
    }
    bytes.push(v);
  };
  let seen = false;
  let run = 0;
  for (let i = 0; i < data.length; i++) {
    const s = data[i] >= 128;
    if (s === seen) run++;
    else {
      push(run);
      seen = s;
      run = 1;
    }
  }
  push(run);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return 'F1.' + btoa(bin);
}

/**
 * Decode `encodeFog` output into a soft mask (seen cells 255, then one 3×3 box blur).
 * Anything malformed gives an empty mask.
 * @param {string} str
 * @returns {Uint8Array} FOG_N² cells
 */
export function decodeFog(str) {
  const n = CONV.FOG_N * CONV.FOG_N;
  const bits = new Uint8Array(n);
  if (typeof str !== 'string' || !str.startsWith('F1.')) return bits;
  let bin;
  try {
    bin = atob(str.slice(3));
  } catch {
    return bits;
  }
  let pos = 0;
  let seen = false;
  let p = 0;
  while (p < bin.length) {
    let v = 0;
    let shift = 0;
    let byte;
    do {
      if (p >= bin.length || shift > 28) return new Uint8Array(n);
      byte = bin.charCodeAt(p++);
      v |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    if (pos + v > n) return new Uint8Array(n);
    if (seen) bits.fill(1, pos, pos + v);
    pos += v;
    seen = !seen;
  }
  if (pos !== n) return new Uint8Array(n);
  return softenFogBits(bits);
}

/**
 * Turn a 0/1 mask into a fog mask: seen cells 255, then one 3×3 box blur for soft edges.
 * The blur never moves a cell across the 128 threshold, so encoding again is lossless.
 * @param {Uint8Array} bits FOG_N² cells, nonzero = seen
 * @returns {Uint8Array}
 */
export function softenFogBits(bits) {
  const N = CONV.FOG_N;
  const out = new Uint8Array(N * N);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      let sum = 0;
      let cnt = 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= N) continue;
        for (let di = -1; di <= 1; di++) {
          const ii = i + di;
          if (ii < 0 || ii >= N) continue;
          sum += bits[jj * N + ii] ? 255 : 0;
          cnt++;
        }
      }
      const v = Math.round(sum / cnt);
      out[j * N + i] = bits[j * N + i] ? Math.max(128, v) : Math.min(127, v);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Pure: region label layout

// ---------------------------------------------------------------------------------------
// Pure: chart modes (open, close, pause, Tab)

/** Modes in which the player is in the world (PLAN 6). */
export const PLAY_MODES = new Set(['foot', 'riding', 'mounting']);

/**
 * Chart open/close and mode bookkeeping, without DOM.
 *
 * - `key(code, repeat)` handles M and Esc and returns true when it consumed the key.
 * - `update()` toggles the minimap setting on Tab (polled from `ctx.input`, so pointer
 *   lock's `preventDefault` cannot hide it) unless the HUD owns Tab, and keeps the chart in
 *   step with `state.mode`: when something else leaves `'map'` (pause) the chart hides
 *   without touching the mode; when the mode comes back to `'map'` (resume) it reappears,
 *   so M and Esc still work and the game never sticks in `'map'` with no chart.
 * @param {{ state: {mode: string}, input: {pressed: (c: string) => boolean, exitLock: () => void, requestLock: () => void},
 *   settings: {get: (k: string) => any, set: (k: string, v: any) => void}, ownsTab: () => boolean,
 *   show: (fresh: boolean) => void, hide: () => void, emit?: (name: string) => void }} env
 */
export function createChartModes(env) {
  const { state, input, settings } = env;
  let open = false;
  let prevMode = 'foot';
  const api = {
    get isOpen() {
      return open;
    },
    /** the play mode the chart returns to */
    get prevMode() {
      return prevMode;
    },
    /** @returns {boolean} whether the chart opened */
    open() {
      if (open) return false;
      const m = state.mode;
      if (!PLAY_MODES.has(m) || m === 'mounting') return false;
      prevMode = m;
      state.mode = 'map';
      open = true;
      input.exitLock();
      env.show(true);
      env.emit?.('map:open');
      return true;
    },
    /** @param {boolean} [restore] put the previous play mode back @returns {boolean} */
    close(restore = true) {
      if (!open) return false;
      open = false;
      env.hide();
      if (restore && state.mode === 'map') {
        state.mode = prevMode;
        input.requestLock();
      }
      env.emit?.('map:close');
      return true;
    },
    /** @param {string} code KeyboardEvent.code @param {boolean} repeat @returns {boolean} consumed */
    key(code, repeat) {
      if (code !== 'KeyM' && code !== 'Escape') return false;
      if (open) {
        if (!repeat) api.close();
        return true;
      }
      if (code === 'KeyM' && !repeat && PLAY_MODES.has(state.mode)) {
        api.open();
        return true;
      }
      return false;
    },
    update() {
      if (PLAY_MODES.has(state.mode) && input.pressed('Tab') && !env.ownsTab()) settings.set('minimap', !settings.get('minimap'));
      if (open && state.mode !== 'map') {
        // Paused (or otherwise taken over) under the chart: hide, keep prevMode.
        open = false;
        env.hide();
      } else if (!open && state.mode === 'map') {
        // Back in 'map' with no chart (resume after pause): show it again.
        open = true;
        input.exitLock();
        env.show(false);
      }
    },
  };
  return api;
}

// ---------------------------------------------------------------------------------------
// System

const SERIF_FALLBACK = '"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif';
const INK = '#3E2A18';
const INK_RGBA = (a) => `rgba(62, 42, 24, ${a})`;
const PLAYER_RED = '#9E1F22';
const TEAL = '#1F8F84';
const VEIL = [220, 205, 172];
const ZOOM_MIN = 1;
const ZOOM_MAX = 6;
/** Lettering is laid out at this font size and scaled by the draw transform. */
const LABEL_FONT_PX = 40;
/** Zoom tiles: pixels per side (plus one apron pixel each side), cache size. */
const TILE_PX = 256;
const TILE_N = TILE_PX + 2;
const TILE_CACHE = 72;
/** Label placement candidates [along, across] in base sheet px, nearest first. */
/** Label centres stay outside this disc around First Camp. */
const LABEL_AVOID = { x: FIRST_CAMP.x, z: FIRST_CAMP.z, r: 900 };
const LABEL_OFFSETS = (() => {
  const out = [];
  for (const a of [0, 40, -40, 80, -80, 120, -120, 170, -170, 230, -230]) for (const n of [0, 30, -30, 60, -60, 95, -95, 135, -135]) out.push([a, n]);
  return out.sort((p, q) => Math.hypot(p[0], p[1]) - Math.hypot(q[0], q[1]));
})();

/**
 * Glyph painters shared by the chart view and the minimap. All take CSS-pixel positions in
 * an untransformed (DPR-scaled) context and draw at a constant size.
 */
export const glyphs = {
  /**
   * Player arrow, pointing along `rot` (0 = up), 1 px paper outline and a soft drop shadow.
   * @param {CanvasRenderingContext2D} g @param {number} x @param {number} y
   * @param {number} rot radians clockwise @param {number} [size]
   */
  player(g, x, y, rot, size = 14) {
    g.save();
    g.translate(x, y);
    g.rotate(rot);
    const s = size / 14;
    g.beginPath();
    g.moveTo(0, -9 * s);
    g.lineTo(6 * s, 7 * s);
    g.lineTo(0, 3.5 * s);
    g.lineTo(-6 * s, 7 * s);
    g.closePath();
    g.shadowColor = 'rgba(40, 24, 10, 0.45)';
    g.shadowBlur = 3;
    g.shadowOffsetY = 1.5;
    g.fillStyle = PLAYER_RED;
    g.fill();
    g.shadowColor = 'transparent';
    g.lineWidth = 1;
    g.strokeStyle = '#F4EAD2';
    g.stroke();
    g.restore();
  },
  /**
   * Waker body at true length (waker-scale: 420 m): a soft teal band along the spine, drawn
   * under the chevron.
   * @param {CanvasRenderingContext2D} g
   * @param {Float32Array} spine world-space spine (wormSim layout)
   * @param {(x: number, z: number, out: number[]) => number[]} toPx world x, z -> canvas px
   * @param {number} widthPx body width (2 * R_TRUNK) in canvas px
   */
  wakerBody(g, spine, toPx, widthPx) {
    const n = spine.length / 12;
    const q = [0, 0];
    g.save();
    g.strokeStyle = TEAL;
    g.globalAlpha = 0.45;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.lineWidth = Math.max(1.5, widthPx);
    g.beginPath();
    for (let i = 0; i < n; i = i < n - 1 ? Math.min(n - 1, i + 5) : n) {
      toPx(spine[i * 4], spine[i * 4 + 2], q);
      if (i === 0) g.moveTo(q[0], q[1]);
      else g.lineTo(q[0], q[1]);
    }
    g.stroke();
    g.restore();
  },
  /**
   * Waker: a chevron with a two-wave wake behind it, pointing along `rot`.
   * @param {CanvasRenderingContext2D} g @param {number} x @param {number} y @param {number} rot
   */
  waker(g, x, y, rot) {
    g.save();
    g.translate(x, y);
    g.rotate(rot);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = TEAL;
    g.lineWidth = 2.6;
    g.beginPath();
    g.moveTo(-6, 2);
    g.lineTo(0, -5);
    g.lineTo(6, 2);
    g.stroke();
    g.lineWidth = 1.3;
    for (let w = 0; w < 2; w++) {
      const y0 = 6 + w * 4.5;
      g.beginPath();
      g.moveTo(-5 - w, y0);
      g.quadraticCurveTo(-2.5, y0 - 2, 0, y0);
      g.quadraticCurveTo(2.5, y0 + 2, 5 + w, y0);
      g.stroke();
    }
    g.restore();
  },
  /**
   * Beacon spire: hollow ring when unlit, filled teal disc with eight rays when lit.
   * @param {CanvasRenderingContext2D} g @param {number} x @param {number} y
   * @param {boolean} lit @param {number} [r] radius
   */
  beacon(g, x, y, lit, r = 7) {
    g.save();
    g.translate(x, y);
    if (lit) {
      g.strokeStyle = TEAL;
      g.lineWidth = 1.5;
      g.lineCap = 'round';
      g.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        g.moveTo(Math.cos(a) * (r + 2.5), Math.sin(a) * (r + 2.5));
        g.lineTo(Math.cos(a) * (r + 6.5), Math.sin(a) * (r + 6.5));
      }
      g.stroke();
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.fillStyle = TEAL;
      g.fill();
      g.lineWidth = 1.5;
      g.strokeStyle = INK;
      g.stroke();
    } else {
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.fillStyle = 'rgba(244, 234, 210, 0.55)';
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = INK;
      g.stroke();
      g.beginPath();
      g.arc(0, 0, 1.4, 0, Math.PI * 2);
      g.fillStyle = INK;
      g.fill();
    }
    g.restore();
  },
  /**
   * First Camp: a ring of five dots around a small triangle.
   * @param {CanvasRenderingContext2D} g @param {number} x @param {number} y @param {number} [s] scale
   */
  camp(g, x, y, s = 1) {
    g.save();
    g.translate(x, y);
    g.fillStyle = INK;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
      g.beginPath();
      g.arc(Math.cos(a) * 8 * s, Math.sin(a) * 8 * s, 1.5 * s, 0, Math.PI * 2);
      g.fill();
    }
    g.beginPath();
    g.moveTo(0, -4 * s);
    g.lineTo(3.6 * s, 2.6 * s);
    g.lineTo(-3.6 * s, 2.6 * s);
    g.closePath();
    g.fill();
    g.restore();
  },
  /**
   * Pen symbol for a landmark type (ribs, ruin, wreck, cairn, bloom, palms); unknown
   * types draw nothing.
   * @param {CanvasRenderingContext2D} g @param {number} x @param {number} y
   * @param {string} type @param {number} [s] scale (1 = 12 px)
   * @returns {boolean} whether a symbol was drawn
   */
  landmark(g, x, y, type, s = 1) {
    const kind = landmarkKind(type);
    if (!kind) return false;
    g.save();
    g.translate(x, y);
    g.scale(s, s);
    g.strokeStyle = INK;
    g.fillStyle = INK;
    g.lineWidth = 1.2;
    g.lineCap = 'round';
    g.beginPath();
    switch (kind) {
      case 'ribs':
        for (let i = 0; i < 3; i++) {
          const r = 3 + i * 2.2;
          g.moveTo(-r, 4);
          g.arc(0, 4, r, Math.PI, 0);
        }
        break;
      case 'ruin':
        g.rect(-5, -3, 3, 8);
        g.rect(2, 0, 3, 5);
        g.moveTo(-6, 5.5);
        g.lineTo(6, 5.5);
        g.moveTo(-5, -3);
        g.lineTo(-3.5, -4.5);
        g.lineTo(-2, -3);
        break;
      case 'wreck':
        g.moveTo(-6, 1);
        g.quadraticCurveTo(0, 6, 6, -2);
        g.moveTo(-3, 2.8);
        g.lineTo(-4, -2);
        g.moveTo(0, 3.4);
        g.lineTo(0, -2);
        g.moveTo(3, 2);
        g.lineTo(4, -3);
        break;
      // realism hook (v2-structures): a group of dwellings, and a well under its beam.
      case 'dwelling':
        g.rect(-6, 0, 5, 5);
        g.rect(-1, -4, 4, 9);
        g.rect(3, 1.5, 3.5, 3.5);
        break;
      case 'well':
        g.moveTo(3, 4);
        g.arc(0, 4, 3, 0, Math.PI * 2);
        g.rect(-5, -4, 10, 0.01);
        g.moveTo(0, -4);
        g.lineTo(0, 1);
        break;
      case 'cairn':
        g.moveTo(-5, 4);
        g.lineTo(5, 4);
        g.moveTo(-3.5, 0.5);
        g.lineTo(3.5, 0.5);
        g.moveTo(-2, -3);
        g.lineTo(2, -3);
        break;
      case 'bloom':
        for (let i = 0; i < 3; i++) {
          const a = (i / 3) * Math.PI * 2 - Math.PI / 2;
          g.moveTo(0, 0);
          g.quadraticCurveTo(Math.cos(a - 0.6) * 6, Math.sin(a - 0.6) * 6, Math.cos(a) * 6, Math.sin(a) * 6);
          g.quadraticCurveTo(Math.cos(a + 0.6) * 6, Math.sin(a + 0.6) * 6, 0, 0);
        }
        break;
      case 'palms':
        g.moveTo(0, 6);
        g.quadraticCurveTo(0.8, 1, 0, -2);
        for (let i = 0; i < 5; i++) {
          const a = -Math.PI / 2 + (i - 2) * 0.62;
          g.moveTo(0, -2);
          g.quadraticCurveTo(Math.cos(a) * 3, Math.sin(a) * 3 - 2.5, Math.cos(a) * 6, Math.sin(a) * 6 + 0.5);
        }
        break;
    }
    g.stroke();
    g.restore();
    return true;
  },
};

/** Rock formation kinds from `scatter.landmarks`: terrain, drawn by the relief, no pen symbol. */
const FORMATION_KINDS = new Set(['butte', 'spire', 'fin', 'tower', 'arch']);
const landmarkCache = { key: '', list: /** @type {Array<{type: string, x: number, z: number}>} */ ([]) };

/**
 * Integration: every landmark the chart marks, gathered from the packages that own them:
 * set dressing (`dressing.landmarks`, ribs / ruins / cairns / wrecks / oasis, by `symbol`),
 * glassbloom fields (`glassbloom.fields`) and any non-formation `scatter.landmarks`.
 * Cached until one of the source lists changes length.
 * @param {any} systems ctx.systems
 * @returns {Array<{type: string, x: number, z: number}>}
 */
export function mapLandmarks(systems) {
  const sc = systems?.scatter?.landmarks;
  const dr = systems?.dressing?.landmarks;
  const gb = systems?.glassbloom?.fields;
  const key = `${sc?.length ?? -1}/${dr?.length ?? -1}/${gb?.length ?? -1}`;
  if (key === landmarkCache.key) return landmarkCache.list;
  const list = [];
  if (Array.isArray(dr)) for (const l of dr) list.push({ type: l.symbol ?? l.type, x: l.x, z: l.z });
  if (Array.isArray(gb)) for (const f of gb) list.push({ type: 'bloom', x: f.x, z: f.z });
  if (Array.isArray(sc)) for (const l of sc) if (!FORMATION_KINDS.has(l.type)) list.push({ type: l.type, x: l.x, z: l.z });
  landmarkCache.key = key;
  landmarkCache.list = list;
  return list;
}

/** Map a scatter landmark type to one of the six pen symbols. */
function landmarkKind(type) {
  const t = String(type ?? '').toLowerCase();
  if (t.includes('rib') || t.includes('skeleton')) return 'ribs';
  if (t.includes('ruin') || t.includes('arch') || t.includes('column')) return 'ruin';
  if (t.includes('wreck') || t.includes('caravan')) return 'wreck';
  if (t === 'dwelling' || t === 'well') return t; // realism hook (v2-structures)
  if (t.includes('cairn')) return 'cairn';
  if (t.includes('bloom')) return 'bloom';
  if (t.includes('palm') || t.includes('oasis')) return 'palms';
  return null;
}

/**
 * Rider: one mark for the player on the Waker (the two would sit on top of each other).
 * A teal wake chevron and waves behind the red arrow, pointing along `rot`.
 * @param {CanvasRenderingContext2D} g @param {number} x @param {number} y
 * @param {number} rot radians clockwise @param {number} [size]
 */
glyphs.rider = function rider(g, x, y, rot, size = 14) {
  const s = size / 14;
  g.save();
  g.translate(x, y);
  g.rotate(rot);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = 'rgba(244, 234, 210, 0.85)';
  g.lineWidth = 4.4 * s;
  const wake = () => {
    g.beginPath();
    g.moveTo(-8 * s, 4 * s);
    g.lineTo(0, -3.5 * s);
    g.lineTo(8 * s, 4 * s);
    for (let w = 0; w < 2; w++) {
      const y0 = (10 + w * 4.5) * s;
      g.moveTo((-6 - w) * s, y0);
      g.quadraticCurveTo(-3 * s, y0 - 2 * s, 0, y0);
      g.quadraticCurveTo(3 * s, y0 + 2 * s, (6 + w) * s, y0);
    }
  };
  wake();
  g.stroke();
  g.strokeStyle = TEAL;
  g.lineWidth = 2 * s;
  wake();
  g.stroke();
  g.restore();
  glyphs.player(g, x, y, rot, size);
};

/**
 * The map system: surveys the chart, records fog of war, shows the full-screen chart on M
 * and drives the minimap. Public API (on `ctx.systems.map`): `open()`, `close()`,
 * `isOpen`, `progress`, `getFog()`, `setFog(w, h, bits)`, `encodeFog()`, `loadFog(str)`.
 * @param {import('../main.js').Ctx} ctx
 */
export function createMapSystem(ctx) {
  const { state, events, settings } = ctx;
  const half = ctx.world.CHART_HALF ?? CONV.HALF;
  const SERIF = getComputedStyle(document.documentElement).getPropertyValue('--font-serif').trim() || SERIF_FALLBACK;
  /** @type {ChartWorld & { regions: typeof REGIONS }} */
  const world = { heightAt: ctx.world.heightAt, surfaceAt: ctx.world.surfaceAt, regionAt: ctx.world.regionAt, regions: REGIONS };
  const reliefFor = (q) => (BUDGET[q?.level ?? q?.name ?? q?.preset] ?? BUDGET.medium).relief;

  // ---- Grids (main copy) and the worker pool
  /** @type {import('./map-survey.js').Grids} */
  let G = createGrids(half);
  let gridsDone = false;
  let gridGen = 1;
  let sampled = 0;
  /** @type {ReturnType<typeof createChartSurvey>|null} main-thread survey (fallback) */
  let local = null;
  /** @type {ImageData|null} */
  let localImage = null;

  /** @type {Array<{ w: Worker, ready: boolean, busy: number }>} */
  const workers = [];
  try {
    if (typeof Worker === 'undefined') throw new Error('no Worker');
    const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2, device.workers('map')));
    for (let i = 0; i < count; i++) {
      const w = new Worker(new URL('./map-survey.js', import.meta.url), { type: 'module' });
      const rec = { w, ready: false, busy: 0 };
      w.onmessage = (ev) => onWorker(rec, ev.data);
      w.onerror = (err) => {
        err.preventDefault?.();
        console.warn('[map] survey worker failed, surveying on the main thread', err.message ?? err);
        dropWorkers();
      };
      workers.push(rec);
    }
  } catch {
    for (const r of workers) r.w.terminate();
    workers.length = 0;
  }
  /** Workers still waiting for the assembled grids (posted one per frame). */
  let gridPosts = /** @type {typeof workers} */ ([]);
  /** Next height node to send to gridPosts[0]. */
  let gridPostOff = 0;
  /** Height nodes per grid piece (1 MB). */
  const GRID_PIECE = 1 << 18;

  function dropWorkers() {
    for (const r of workers) r.w.terminate();
    workers.length = 0;
    gridPosts = [];
    gridPostOff = 0;
    for (const job of tileInflight.values()) job.failed = true;
    tileInflight.clear();
    tileQueue.length = 0;
    for (const [key, e] of tileCache) if (!e.canvas) tileCache.delete(key);
    // Whatever the workers were doing now happens here.
    const b = building();
    if (!gridsDone) {
      gridGen++;
      local = createChartSurvey(world, { half, relief: (b ?? cur).P });
      localImage = null;
    } else if (b && b.stage === 'shade') {
      local = createChartSurvey(world, { half, relief: b.P, grids: G });
      localImage = null;
    }
  }

  function startSampling() {
    if (!workers.length) return;
    const { NH, NC } = G;
    const n = workers.length;
    sampled = 0;
    workers.forEach((rec, i) => {
      const r0 = Math.floor((NH * i) / n);
      const r1 = Math.floor((NH * (i + 1)) / n);
      const c0 = Math.floor((NC * i) / n);
      const c1 = Math.floor((NC * (i + 1)) / n);
      rec.busy++;
      rec.w.postMessage({ type: 'sample', gen: gridGen, half, h0: r0 * NH, h1: r1 * NH, c0: c0 * NC, c1: c1 * NC });
    });
  }

  function onWorker(rec, m) {
    rec.busy = Math.max(0, rec.busy - 1);
    if (m.type === 'sampled') {
      if (m.gen !== gridGen || gridsDone) return;
      G.H.set(m.H, m.h0);
      G.S.set(m.S, m.c0);
      G.R.set(m.R, m.c0);
      G.WASH.set(m.WASH, m.c0 * 4);
      m.regions.forEach((r, i) => {
        if (r && !G.regions[i]) G.regions[i] = r;
      });
      if (++sampled === workers.length) {
        computeWaterLevel(G);
        gridsDone = true;
        gridGen++;
        gridPosts = workers.slice();
        gridPostOff = 0;
      }
    } else if (m.type === 'ready') {
      if (m.gen === gridGen) {
        rec.ready = true;
        if (m.labels && !G.labelLay) G.labelLay = m.labels;
      }
    } else if (m.type === 'sheet') {
      const b = [cur, next].find((x) => x && x.gen === m.gen);
      if (!b || b.done || b.stage !== 'shade') return;
      b.bands.push({ y0: m.y0, y1: m.y1, row: m.y0, bitmap: m.bitmap ?? null, image: m.bitmap ? null : new ImageData(m.rgba, b.SW, m.y1 - m.y0) });
      b.hach.push(m.hach);
    } else if (m.type === 'tile') {
      const job = tileInflight.get(m.id);
      tileInflight.delete(m.id);
      if (job && !job.cancelled) tileResults.push({ job, rgba: m.bitmap ?? m.rgba, hach: m.hach });
      else m.bitmap?.close?.();
    } else if (m.type === 'error') {
      console.warn('[map] survey worker:', m.message);
      if (m.id !== undefined) {
        const job = tileInflight.get(m.id);
        tileInflight.delete(m.id);
        if (job) job.failed = true;
      } else dropWorkers();
    }
  }

  // ---- Sheet builds (one per relief size; a quality change builds a new one behind the old)
  let buildGen = 0;
  /**
   * @param {number} relief
   */
  function createBuild(relief) {
    const geo = sheetGeometry(relief, half);
    const canvas = document.createElement('canvas');
    canvas.width = geo.SW;
    canvas.height = geo.SW;
    const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    g.fillStyle = '#E9DCC0';
    g.fillRect(0, 0, geo.SW, geo.SW);
    return {
      ...geo,
      gen: ++buildGen,
      canvas,
      g,
      /** @type {Array<{y0: number, y1: number, hj0: number, hj1: number, posted: boolean}>} */
      jobs: [],
      planned: false,
      /** @type {Array<{y0: number, y1: number, row: number, bitmap: ImageBitmap|null, image: ImageData|null}>} */
      bands: [],
      rowsPut: 0,
      /** @type {Float32Array[]} */
      hach: [],
      hachList: 0,
      hachPos: 0,
      /** 'shade' | 'hach' | 'deco' | 'labels' | 'done' */
      stage: 'shade',
      deco: 0,
      /** @type {Array<{name: string, x: number, y: number, glyphs: Array<{ch: string, dx: number, dy: number, rr: number, rot: number, sc: number}>}>} */
      labels: [],
      /** @type {any} label layout in progress */
      labelJob: null,
      done: false,
    };
  }
  /** @typedef {ReturnType<typeof createBuild>} Build */

  /** @type {Build} the sheet on display */
  let cur = createBuild(reliefFor(ctx.quality));
  /** @type {Build|null} a sheet being built for a new relief size */
  let next = null;
  let pendingRelief = 0;
  const building = () => next ?? (cur.done ? null : cur);

  // Geometry of the build being drawn (the view uses `cur`; baking uses its own build).
  let M = cur.M;
  let P = cur.P;
  let SW = cur.SW;
  let k = cur.k;
  /** @param {Build} b */
  function useGeo(b) {
    M = b.M;
    P = b.P;
    SW = b.SW;
    k = b.k;
  }

  if (workers.length) startSampling();
  else local = createChartSurvey(world, { half, relief: cur.P });

  /** @param {number} relief */
  function requestRelief(relief) {
    if (!cur.done) {
      pendingRelief = relief;
      return;
    }
    if ((next ?? cur).P === relief) return;
    next = createBuild(relief);
    if (!workers.length) {
      local = createChartSurvey(world, { half, relief, grids: G });
      localImage = null;
    }
  }
  const offQuality = events.on('quality:change', (v) => requestRelief(reliefFor(v)));

  /** Split a build's sheet into worker jobs (two per worker, for balance). */
  function planBands(b) {
    const n = Math.max(2, workers.length * 2);
    const NH = G.NH;
    for (let i = 0; i < n; i++) {
      b.jobs.push({
        y0: Math.floor((b.SW * i) / n),
        y1: Math.floor((b.SW * (i + 1)) / n),
        hj0: Math.floor(((NH - 1) * i) / n),
        hj1: Math.floor(((NH - 1) * (i + 1)) / n),
        posted: false,
      });
    }
    b.planned = true;
  }

  /**
   * Advance the build by at most one bounded piece of main-thread work per call.
   * @param {Build} b @param {() => boolean} timeUp
   */
  function pumpBuild(b, timeUp) {
    useGeo(b);
    if (b.stage === 'shade') {
      if (local) {
        local.step(timeUp);
        const d = local.dirty;
        if (d.y1 > d.y0) {
          localImage ??= new ImageData(local.sheet, b.SW, b.SW);
          b.g.putImageData(localImage, 0, 0, 0, d.y0, b.SW, d.y1 - d.y0);
          d.y0 = b.SW;
          d.y1 = 0;
        }
        if (local.done) {
          if (!gridsDone) {
            G = local.grids;
            gridsDone = true;
          }
          b.hach = local.hachures ? [local.hachures] : [];
          b.rowsPut = b.SW;
          local = null;
          localImage = null;
          b.stage = 'hach';
        }
      } else if (b.bands.length) {
        // Upload finished rows: a decoded band whole, raw pixels at most 64 rows per frame.
        const band = b.bands[0];
        const rows = band.bitmap ? band.y1 - band.row : Math.min(64, band.y1 - band.row);
        if (band.bitmap) {
          b.g.drawImage(band.bitmap, 0, band.y0);
          band.bitmap.close?.();
        } else b.g.putImageData(band.image, 0, band.y0, 0, band.row - band.y0, b.SW, rows);
        band.row += rows;
        b.rowsPut += rows;
        if (band.row >= band.y1) b.bands.shift();
        if (b.rowsPut >= b.SW) b.stage = 'hach';
      }
    } else if (b.stage === 'hach') {
      // Stroke hachures in chunks.
      while (b.hachList < b.hach.length && !timeUp()) {
        const arr = b.hach[b.hachList];
        const n = arr.length / 5;
        const end = Math.min(n, b.hachPos + 2500);
        strokeHachures(b.g, arr, b.hachPos, end);
        b.hachPos = end;
        if (end >= n) {
          b.hachList++;
          b.hachPos = 0;
        }
      }
      if (b.hachList >= b.hach.length) {
        b.hach = [];
        b.stage = 'deco';
      }
    } else if (b.stage === 'deco') {
      // One baked element per frame.
      const steps = [drawStains, drawGraticule, drawBorder, drawFolds];
      b.g.save();
      steps[b.deco++](b.g);
      b.g.restore();
      if (b.deco >= steps.length) b.stage = 'labels';
    } else if (b.stage === 'labels') {
      if (!stepLabels(b)) {
        useGeo(cur);
        return;
      }
      b.stage = 'done';
      b.done = true;
      if (b === next) {
        const f = next.SW / cur.SW;
        cx *= f;
        cy *= f;
        cur = next;
        next = null;
      } else if (pendingRelief && pendingRelief !== cur.P) {
        const r = pendingRelief;
        pendingRelief = 0;
        useGeo(cur);
        requestRelief(r);
      }
      dirtyView = true;
    }
    useGeo(cur);
  }

  /** Main-thread survey work for this frame: grids out, sheet jobs out, rows in. */
  function pump(budgetMs) {
    const deadline = performance.now() + budgetMs;
    const timeUp = () => performance.now() > deadline;
    if (gridPosts.length) {
      // Grids go to each worker in pieces of about 1 MB, one piece per frame: cloning all
      // 5.5 MB at once costs 4-6 ms of this thread.
      const rec = gridPosts[0];
      const NN = G.NH * G.NH;
      const off = gridPostOff;
      if (off === 0) rec.ready = false;
      if (off < NN) {
        const end = Math.min(NN, off + GRID_PIECE);
        const H = G.H.slice(off, end);
        rec.w.postMessage({ type: 'gridsH', gen: gridGen, half, off, H }, [H.buffer]);
        gridPostOff = end;
      } else {
        gridPosts.shift();
        gridPostOff = 0;
        rec.busy++;
        // The first worker to get the grids also lays out the region names.
        const labels = gridPosts.length === workers.length - 1;
        const S = G.S.slice();
        const R = G.R.slice();
        const WASH = G.WASH.slice();
        rec.w.postMessage({ type: 'grids', gen: gridGen, half, S, R, WASH, regions: G.regions, waterLevel: G.waterLevel, labels, avoid: LABEL_AVOID }, [S.buffer, R.buffer, WASH.buffer]);
      }
    }
    const b = building();
    if (b && gridsDone && workers.length && !b.planned && b.stage === 'shade' && !local) planBands(b);
    if (b && b.planned) {
      for (const rec of workers) {
        if (!rec.ready || rec.busy) continue;
        const job = b.jobs.find((j) => !j.posted);
        if (!job) break;
        job.posted = true;
        rec.busy++;
        rec.w.postMessage({ type: 'sheet', gen: b.gen, relief: b.P, y0: job.y0, y1: job.y1, hj0: job.hj0, hj1: job.hj1 });
      }
    }
    if (b) {
      const stage0 = b.stage;
      pumpBuild(b, timeUp);
      // Cheap stage changes may continue in the same frame; uploads and baking do not.
      if (b.stage !== stage0 && b.stage === 'hach' && !timeUp()) pumpBuild(b, timeUp);
      if (isOpen()) dirtyView = true;
    }
    pumpTiles();
  }

  /** Finish everything synchronously on this thread (debug, captures). */
  function finishSync() {
    let b = building();
    while (b) {
      if (b.stage === 'shade') {
        let s;
        if (!gridsDone) {
          gridGen++;
          s = createChartSurvey(world, { half, relief: b.P });
          s.step(() => false);
          G = s.grids;
          gridsDone = true;
          if (workers.length) {
            for (const r of workers) r.ready = false;
            gridGen++;
            gridPosts = workers.slice();
            gridPostOff = 0;
          }
        } else {
          s = createChartSurvey(world, { half, relief: b.P, grids: G });
          s.step(() => false);
        }
        local = null;
        localImage = null;
        b.gen = ++buildGen;
        b.jobs = [];
        b.bands = [];
        b.g.putImageData(new ImageData(s.sheet, b.SW, b.SW), 0, 0);
        b.hach = s.hachures ? [s.hachures] : [];
        b.rowsPut = b.SW;
        b.stage = 'hach';
      }
      while (!b.done) pumpBuild(b, () => false);
      b = building();
    }
  }

  // ---- Tiles (zoomed chart, minimap detail), rendered by the workers
  let tileId = 0;
  /** @typedef {{ id: number, opts: import('./map-survey.js').TileOpts, prio: number, key: string|null, cb: (c: HTMLCanvasElement) => void, cancelled: boolean, failed: boolean }} TileJob */
  /** @type {TileJob[]} */
  const tileQueue = [];
  /** @type {Map<number, TileJob>} */
  const tileInflight = new Map();
  /** @type {Array<{job: TileJob, rgba: Uint8ClampedArray|ImageBitmap, hach: Float32Array}>} */
  const tileResults = [];

  /**
   * @param {import('./map-survey.js').TileOpts} opts @param {number} prio lower first
   * @param {string|null} key @param {(c: HTMLCanvasElement) => void} cb
   * @returns {TileJob|null} null when there are no workers
   */
  function requestTile(opts, prio, key, cb) {
    if (!workers.length) return null;
    const job = { id: ++tileId, opts, prio, key, cb, cancelled: false, failed: false };
    tileQueue.push(job);
    return job;
  }

  function pumpTiles() {
    // The sheet comes first: no tile takes a worker while sheet bands are still unposted.
    const b = building();
    const sheetWaiting = !!b && b.stage === 'shade' && !local && (!b.planned || b.jobs.some((j) => !j.posted));
    if (workers.length && tileQueue.length && !sheetWaiting) {
      for (const rec of workers) {
        if (!rec.ready || rec.busy) continue;
        let bi = -1;
        for (let i = tileQueue.length - 1; i >= 0; i--) {
          if (tileQueue[i].cancelled) {
            tileQueue.splice(i, 1);
            if (bi > i) bi--;
            continue;
          }
          if (bi < 0 || tileQueue[i].prio < tileQueue[bi].prio) bi = i;
        }
        if (bi < 0) break;
        const job = tileQueue.splice(bi, 1)[0];
        tileInflight.set(job.id, job);
        rec.busy++;
        rec.w.postMessage({ type: 'tile', id: job.id, opts: job.opts });
      }
    }
    const t0 = performance.now();
    while (tileResults.length && performance.now() - t0 < 3) {
      const r = /** @type {(typeof tileResults)[number]} */ (tileResults.shift());
      if (!r.job.cancelled) r.job.cb(tileCanvas(r.job.opts.n, r.rgba, r.hach));
    }
  }

  /** @param {number} n @param {Uint8ClampedArray|ImageBitmap} rgba pixels or a decoded bitmap @param {Float32Array} hach */
  function tileCanvas(n, rgba, hach) {
    const c = document.createElement('canvas');
    c.width = n;
    c.height = n;
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
    if (rgba instanceof Uint8ClampedArray) g.putImageData(new ImageData(rgba, n, n), 0, 0);
    else {
      g.drawImage(rgba, 0, 0);
      rgba.close?.();
    }
    strokeHachures(g, hach, 0, hach.length / 5);
    return c;
  }

  /** Render a tile on this thread (debug and captures). */
  function renderTileSync(opts) {
    if (!gridsDone) finishSync();
    if (!G.derived) {
      deriveRows(G, 0, G.NH);
      G.derived = true;
    }
    const r = renderTile(world, G, opts);
    return tileCanvas(opts.n, r.rgba, r.hach);
  }

  /**
   * Stroke hachures `[x0, y0, x1, y1, heavy]` with index range [i0, i1).
   * @param {CanvasRenderingContext2D} g @param {Float32Array} h @param {number} i0 @param {number} i1
   */
  function strokeHachures(g, h, i0, i1) {
    if (i1 <= i0) return;
    const light = new Path2D();
    const heavy = new Path2D();
    for (let i = i0; i < i1; i++) {
      const o = i * 5;
      const p = h[o + 4] ? heavy : light;
      p.moveTo(h[o], h[o + 1]);
      p.lineTo(h[o + 2], h[o + 3]);
    }
    g.save();
    g.lineCap = 'round';
    g.strokeStyle = INK_RGBA(0.5);
    g.lineWidth = 0.75;
    g.stroke(light);
    g.strokeStyle = INK_RGBA(0.7);
    g.lineWidth = 1.15;
    g.stroke(heavy);
    g.restore();
  }

  // Zoom tiles: world-aligned, two levels (5.9 m per pixel from the grids; 2.9 m per pixel
  // from fresh heights with their own shadows and hachures).
  const LEVELS = [
    { mpp: (2 * half) / 2048, fine: false },
    { mpp: (2 * half) / 4096, fine: true },
  ];
  /** @type {Map<string, { canvas: HTMLCanvasElement|null, job: TileJob|null, used: number, L: number, ti: number, tj: number }>} */
  const tileCache = new Map();
  let tileFrame = 0;

  /**
   * Which tiles the view wants at this scale (coarse fallback level first), or null when
   * the sheet is sharp enough.
   * @param {number} s sheet-to-CSS scale @param {number} ox @param {number} oy
   * @returns {Array<{L: number, ti: number, tj: number, key: string}>|null}
   */
  function viewTiles(s, ox, oy) {
    const ppm = ((s * cur.P) / (2 * half)) * dpr;
    const sheetPpm = cur.P / (2 * half);
    if (ppm < sheetPpm * 1.3) return null;
    const desired = 1 / ppm;
    let L = desired * 1.4 >= LEVELS[0].mpp ? 0 : 1;
    if (L === 0 && LEVELS[0].mpp >= cur.mpp * 0.99) return null;
    const x0 = Math.max(-half, ((0 - ox) / s - cur.M) * cur.mpp - half);
    const x1 = Math.min(half, ((cssW - ox) / s - cur.M) * cur.mpp - half);
    const z0 = Math.max(-half, ((0 - oy) / s - cur.M) * cur.mpp - half);
    const z1 = Math.min(half, ((cssH - oy) / s - cur.M) * cur.mpp - half);
    if (x1 <= x0 || z1 <= z0) return [];
    const out = [];
    const levels = L === 1 && LEVELS[0].mpp < cur.mpp * 0.99 ? [0, 1] : [L];
    const midX = (x0 + x1) / 2;
    const midZ = (z0 + z1) / 2;
    for (const lv of levels) {
      const tw = TILE_PX * LEVELS[lv].mpp;
      const per = Math.round((2 * half) / tw);
      const i0 = Math.max(0, Math.floor((x0 + half) / tw));
      const i1 = Math.min(per - 1, Math.floor((x1 + half) / tw));
      const j0 = Math.max(0, Math.floor((z0 + half) / tw));
      const j1 = Math.min(per - 1, Math.floor((z1 + half) / tw));
      const list = [];
      for (let tj = j0; tj <= j1; tj++) {
        for (let ti = i0; ti <= i1; ti++) {
          // Ground nobody has seen stays under the veil: no need to re-shade it.
          if (!seenIn(-half + ti * tw, -half + tj * tw, tw)) continue;
          const d = Math.hypot(-half + (ti + 0.5) * tw - midX, -half + (tj + 0.5) * tw - midZ);
          list.push({ L: lv, ti, tj, key: `${lv}:${ti}:${tj}`, d });
        }
      }
      list.sort((a, b2) => a.d - b2.d);
      out.push(...list);
    }
    return out;
  }

  /** Whether any fog cell over a square of ground (plus one cell) has been seen. */
  function seenIn(x0, z0, size) {
    const cell = (2 * half) / FN;
    const i0 = Math.max(0, Math.floor((x0 + half) / cell) - 1);
    const j0 = Math.max(0, Math.floor((z0 + half) / cell) - 1);
    const i1 = Math.min(FN - 1, Math.ceil((x0 + size + half) / cell) + 1);
    const j1 = Math.min(FN - 1, Math.ceil((z0 + size + half) / cell) + 1);
    const d = state.fog.data;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (d[j * FN + i] > 0) return true;
    return false;
  }

  /** Tile render options for a zoom tile. */
  function zoomTileOpts(L, ti, tj) {
    const { mpp, fine } = LEVELS[L];
    const tw = TILE_PX * mpp;
    return { x0: -half + ti * tw - mpp, z0: -half + tj * tw - mpp, mpp, n: TILE_N, fine, stride: 2 };
  }

  /** Request what the view needs; cancel queued tiles it no longer needs; trim the cache. */
  function syncTiles(list) {
    tileFrame++;
    const wanted = new Set();
    list.forEach((t, i) => {
      wanted.add(t.key);
      let e = tileCache.get(t.key);
      if (!e) {
        e = { canvas: null, job: null, used: tileFrame, L: t.L, ti: t.ti, tj: t.tj };
        tileCache.set(t.key, e);
      }
      e.used = tileFrame;
      if (!e.canvas && (!e.job || e.job.cancelled || e.job.failed)) {
        const entry = e;
        e.job = requestTile(zoomTileOpts(t.L, t.ti, t.tj), t.L * 1000 + i, t.key, (c) => {
          entry.canvas = c;
          entry.job = null;
          dirtyView = true;
        });
      }
    });
    for (const job of tileQueue) {
      if (job.key && !wanted.has(job.key)) {
        job.cancelled = true;
        const e = tileCache.get(job.key);
        if (e && !e.canvas) tileCache.delete(job.key);
      }
    }
    if (tileCache.size > TILE_CACHE) {
      const old = [...tileCache.entries()].filter(([, e]) => e.used !== tileFrame).sort((a, b) => a[1].used - b[1].used);
      for (let i = 0; i < old.length && tileCache.size > TILE_CACHE; i++) {
        old[i][1].job && (old[i][1].job.cancelled = true);
        tileCache.delete(old[i][0]);
      }
    }
  }

  // ---- Fog
  if (!state.fog || !(state.fog.data instanceof Uint8Array) || state.fog.data.length !== CONV.FOG_N * CONV.FOG_N) {
    state.fog = createFog();
    revealFog(state.fog.data, FIRST_CAMP.x, FIRST_CAMP.z, CONV.CAMP_SEEN + CONV.FOG_RAMP, half);
  }
  const FN = CONV.FOG_N;
  const FOG_PX = 1024;
  const FS = FOG_PX / FN;
  const VEIL_A = Math.round(0.86 * 255);
  const fogCanvas = document.createElement('canvas');
  fogCanvas.width = FOG_PX;
  fogCanvas.height = FOG_PX;
  const fg = /** @type {CanvasRenderingContext2D} */ (fogCanvas.getContext('2d'));
  const fogImage = fg.createImageData(FOG_PX, FOG_PX);
  const fogPix = fogImage.data;
  for (let i = 0; i < fogPix.length; i += 4) {
    fogPix[i] = VEIL[0];
    fogPix[i + 1] = VEIL[1];
    fogPix[i + 2] = VEIL[2];
  }
  const fogEdgeNoise = new Float32Array(FN * FN);
  {
    const vn = createValueNoise(0x0f06e);
    for (let j = 0; j < FN; j++) {
      for (let i = 0; i < FN; i++) fogEdgeNoise[j * FN + i] = 0.7 * vn(i / 5, j / 5) + 0.3 * vn(i / 1.7 + 20, j / 1.7);
    }
  }
  const fineNoise = createValueNoise(0x2f0a5);
  let veilAny = true;
  let fogRev = -1;
  let fogVersion = 0;
  let lastStampX = NaN;
  let lastStampZ = NaN;
  /** @type {{ w: number, h: number, bits: Uint8Array, version: number } | null} */
  let fogExport = null;

  /** Cells changed through this system since the last rebuild: [i0, j0, i1, j1]. */
  const fogBox = new Int32Array([FN, FN, -1, -1]);
  let fogBoxFull = true;
  let fogExpectRev = -1;
  /** Next cell row of a progressive full veil rebuild, -1 when none is running. */
  let fogFullRow = -1;

  /**
   * Bring the veil up to date, per pixel: the fog field (bilinear), broken up by coarse and
   * fine noise into a ragged ink-wash edge, then tightened. Only changed cells are redone;
   * cells whose whole neighbourhood is unseen or seen are filled flat; a full rebuild runs
   * over several calls (128 pixel rows each) so no frame pays for all of it.
   */
  function rebuildFog() {
    if (fogBoxFull || fogExpectRev !== state.fog.rev) {
      // Everything may have changed: redo the whole veil, 32 cell rows per call.
      fogBoxFull = false;
      fogFullRow = 0;
      fogBox[0] = FN;
      fogBox[1] = FN;
      fogBox[2] = -1;
      fogBox[3] = -1;
      fogExpectRev = state.fog.rev;
    }
    if (fogFullRow >= 0) {
      const j1 = Math.min(FN - 1, fogFullRow + 31);
      shadeFogCells(0, fogFullRow, FN - 1, j1);
      fogFullRow = j1 + 1 < FN ? j1 + 1 : -1;
      if (fogFullRow >= 0) return;
    }
    if (fogBox[2] >= fogBox[0]) {
      shadeFogCells(Math.max(0, fogBox[0] - 2), Math.max(0, fogBox[1] - 2), Math.min(FN - 1, fogBox[2] + 2), Math.min(FN - 1, fogBox[3] + 2));
      fogBox[0] = FN;
      fogBox[1] = FN;
      fogBox[2] = -1;
      fogBox[3] = -1;
    }
    const data = state.fog.data;
    veilAny = false;
    for (let c = 0; c < data.length; c++) {
      if (data[c] < 250) {
        veilAny = true;
        break;
      }
    }
    fogRev = state.fog.rev;
    fogExpectRev = fogRev;
  }

  /** Shade the veil over fog cells [i0, i1] × [j0, j1] and upload them. */
  function shadeFogCells(i0, j0, i1, j1) {
    const data = state.fog.data;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        let mn = 255;
        let mx = 0;
        for (let dj = -1; dj <= 1; dj++) {
          const jj = Math.min(FN - 1, Math.max(0, j + dj));
          for (let di = -1; di <= 1; di++) {
            const v = data[jj * FN + Math.min(FN - 1, Math.max(0, i + di))];
            if (v < mn) mn = v;
            if (v > mx) mx = v;
          }
        }
        if (mx === 0 || mn === 255) {
          const a = mx === 0 ? VEIL_A : 0;
          for (let y = j * FS; y < (j + 1) * FS; y++) for (let x = i * FS; x < (i + 1) * FS; x++) fogPix[(y * FOG_PX + x) * 4 + 3] = a;
          continue;
        }
        for (let y = j * FS; y < (j + 1) * FS; y++) {
          const fz = Math.min(FN - 1.0001, Math.max(0, (y + 0.5) / FS - 0.5));
          const z0 = fz | 0;
          const tz = fz - z0;
          for (let x = i * FS; x < (i + 1) * FS; x++) {
            const fx = Math.min(FN - 1.0001, Math.max(0, (x + 0.5) / FS - 0.5));
            const x0 = fx | 0;
            const tx = fx - x0;
            const c = z0 * FN + x0;
            const F = (data[c] * (1 - tx) + data[c + 1] * tx) * (1 - tz) + (data[c + FN] * (1 - tx) + data[c + FN + 1] * tx) * tz;
            const cn = (fogEdgeNoise[c] * (1 - tx) + fogEdgeNoise[c + 1] * tx) * (1 - tz) + (fogEdgeNoise[c + FN] * (1 - tx) + fogEdgeNoise[c + FN + 1] * tx) * tz;
            const fnz = 0.6 * fineNoise(x / 7, y / 7) + 0.4 * fineNoise(x / 2.7 + 40.3, y / 2.7 + 9.1);
            let a = 1 - F / 255;
            a = clamp01(a + (0.75 * cn + 0.55 * fnz) * a * (1 - a) * 1.6);
            a = smoothstep(0.1, 0.9, a);
            fogPix[(y * FOG_PX + x) * 4 + 3] = a * VEIL_A;
          }
        }
      }
    }
    fg.putImageData(fogImage, 0, 0, i0 * FS, j0 * FS, (i1 - i0 + 1) * FS, (j1 - j0 + 1) * FS);
  }

  /**
   * Record a fog change. Pass the changed world disc to allow a partial veil rebuild;
   * no arguments means anything may have changed.
   * @param {number} [x] @param {number} [z] @param {number} [radius]
   */
  function bumpFog(x, z, radius) {
    state.fog.rev++;
    fogVersion++;
    if (x === undefined || radius === undefined || fogExpectRev !== state.fog.rev - 1) fogBoxFull = true;
    else {
      const cell = (2 * half) / FN;
      fogBox[0] = Math.min(fogBox[0], Math.floor((x - radius + half) / cell));
      fogBox[1] = Math.min(fogBox[1], Math.floor(((z ?? 0) - radius + half) / cell));
      fogBox[2] = Math.max(fogBox[2], Math.ceil((x + radius + half) / cell));
      fogBox[3] = Math.max(fogBox[3], Math.ceil(((z ?? 0) + radius + half) / cell));
    }
    fogExpectRev = state.fog.rev;
  }

  function resetFog() {
    state.fog.data.fill(0);
    revealFog(state.fog.data, FIRST_CAMP.x, FIRST_CAMP.z, CONV.CAMP_SEEN + CONV.FOG_RAMP, half);
    lastStampX = NaN;
    bumpFog();
  }

  // ---- Region lettering (laid out once per build)
  /** @type {Map<string, number>} glyph advance at LABEL_FONT_PX */
  const glyphWidth = new Map();
  const measurer = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));

  measurer.font = `${LABEL_FONT_PX}px ${SERIF}`;
  // Measure the capitals now, while the game boots: the first measureText resolves the font
  // list (10-17 ms), which must not land in a survey frame later.
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') glyphWidth.set(ch, measurer.measureText(ch).width);

  /** @param {string} ch */
  function advance(ch) {
    let w = glyphWidth.get(ch);
    if (w === undefined) {
      w = measurer.measureText(ch).width;
      glyphWidth.set(ch, w);
    }
    return w;
  }

  /**
   * Lay out the region names in the geometry of the build in `useGeo`, one region per call.
   * @param {Build} b @returns {boolean} done
   */
  function stepLabels(b) {
    if (!b.labelJob) {
      b.labelJob = startLabels();
      return false;
    }
    const job = b.labelJob;
    if (job.i < job.lay.length) placeRegionLabel(job, job.lay[job.i++]);
    if (job.i < job.lay.length) return false;
    b.labels = job.out;
    b.labelJob = null;
    return true;
  }

  function startLabels() {
    // Laid out by a survey worker when there is one (G.labelLay), else here.
    const L = G.labelLay ?? labelLayout(G, LABEL_AVOID);
    G.labelLay = L;
    return { lay: L.lay, i: 0, R2: L.R2, n2: L.n2, rng: mulberry32(0x1abe1), obstacles: labelObstacles(), out: [] };
  }

  function placeRegionLabel(job, l) {
    const { R2, n2, rng, obstacles, out } = job;
    {
      const name = G.regions[l.index]?.name;
      if (!name) return;
      const km2 = l.area / 1e6;
      const size = (22 + 12 * clamp01((Math.sqrt(km2) - 3) / 4)) * k;
      const upper = name.toUpperCase();
      // Fake small caps: word initials full size, the rest at 78 %.
      const parts = [];
      let total = 0;
      const track = 0.28 * size;
      for (let i = 0; i < upper.length; i++) {
        const initial = i === 0 || upper[i - 1] === ' ';
        const sz = size * (initial ? 1 : 0.78) * (1 + (rng() - 0.5) * 0.04);
        const w = upper[i] === ' ' ? size * 0.42 : (advance(upper[i]) * sz) / LABEL_FONT_PX;
        parts.push({ ch: upper[i], w, sz });
        total += w + track;
      }
      total -= track;
      const sag = total * 0.06;
      const radius = (total * total) / (8 * sag) + sag / 2;
      const ca = Math.cos(l.angle);
      const sa = Math.sin(l.angle);
      const local = [];
      let x = -total / 2;
      for (const part of parts) {
        const mid = x + part.w / 2;
        x += part.w + track;
        if (part.ch === ' ') continue;
        const phi = mid / radius;
        const lx = radius * Math.sin(phi);
        const ly = radius * (1 - Math.cos(phi)) - sag * 0.5 + (rng() - 0.5) * 1.2 * k;
        local.push({
          ch: part.ch,
          dx: lx * ca - ly * sa,
          dy: lx * sa + ly * ca,
          rr: part.sz * 0.42,
          rot: l.angle + phi + ((rng() - 0.5) * 3 * Math.PI) / 180,
          sc: part.sz / LABEL_FONT_PX,
        });
      }
      const p = chartPixel(l.x, l.z, P, half, { u: 0, v: 0 });
      const best = placeLabel(M + p.u, M + p.v, ca, sa, local, obstacles, l.index, R2, n2);
      for (const gl of local) obstacles.push({ x: best.x + gl.dx, y: best.y + gl.dy, r: gl.rr });
      out.push({ name, x: best.x, y: best.y, glyphs: local });
    }
  }

  /** Discs and boxes (sheet px) that lettering should keep clear of. */
  function labelObstacles() {
    const unit = SW / (0.94 * Math.max(1, Math.min(window.innerWidth, window.innerHeight)));
    const list = [];
    const marker = (x, z, name, below) => {
      const uv = sheetUV(x, z);
      list.push({ x: uv.u, y: uv.v, r: 14 * unit });
      const w = (name.length * 6.6 + 6) * unit;
      if (below) list.push({ x0: uv.u + 8 * unit, y0: uv.v + 3 * unit, x1: uv.u + 12 * unit + w, y1: uv.v + 21 * unit });
      else list.push({ x0: uv.u + 8 * unit, y0: uv.v - 20 * unit, x1: uv.u + 12 * unit + w, y1: uv.v - 2 * unit });
    };
    for (const b of state.objectives?.beacons ?? []) marker(b.x, b.z, b.name, false);
    marker(FIRST_CAMP.x, FIRST_CAMP.z, 'First Camp', true);
    list.push({ x: M + 92 * k, y: M + P - 96 * k, r: 84 * k });
    const c = cartoucheBox();
    list.push({ x0: c.x - 8 * k, y0: c.y - 8 * k, x1: c.x + c.w + 8 * k, y1: c.y + c.h + 8 * k });
    const sx = M + P - 40 * k - (2000 / (2 * half)) * P;
    list.push({ x0: sx - 20 * k, y0: M + P - 82 * k, x1: M + P - 20 * k, y1: M + P - 18 * k });
    return list;
  }

  /** Nearest offset from (x, y) where the glyphs overlap the fewest obstacles. */
  function placeLabel(x, y, ca, sa, local, obstacles, region, R2, n2) {
    let best = { x, y };
    let bestCost = Infinity;
    for (const [a, n] of LABEL_OFFSETS) {
      const px = x + (a * ca - n * sa) * k;
      const py = y + (a * sa + n * ca) * k;
      let cost = 0;
      for (const gl of local) {
        if (cost >= bestCost) break;
        const gx = px + gl.dx;
        const gy = py + gl.dy;
        if (gx < M + gl.rr || gy < M + gl.rr || gx > M + P - gl.rr || gy > M + P - gl.rr) cost += 3;
        for (const o of obstacles) {
          if (o.r !== undefined) {
            const dx = gx - o.x;
            const dy = gy - o.y;
            const rr = o.r + gl.rr;
            if (dx * dx + dy * dy < rr * rr) cost++;
          } else {
            const dx = Math.max(o.x0 - gx, 0, gx - o.x1);
            const dy = Math.max(o.y0 - gy, 0, gy - o.y1);
            if (dx * dx + dy * dy < gl.rr * gl.rr) cost++;
          }
        }
      }
      const ci = Math.round(((px - M) / P) * (n2 - 1));
      const cj = Math.round(((py - M) / P) * (n2 - 1));
      if (R2[Math.min(n2 - 1, Math.max(0, cj)) * n2 + Math.min(n2 - 1, Math.max(0, ci))] !== region) cost += 2;
      cost += Math.hypot(a, n) / 400;
      if (cost < bestCost) {
        bestCost = cost;
        best = { x: px, y: py };
        // Offsets are tried nearest first and the distance term is below 1, so the first
        // spot with no overlaps is the best one.
        if (bestCost < 1) break;
      }
    }
    return best;
  }

  /**
   * Letter the region names of the displayed sheet.
   * @param {CanvasRenderingContext2D} g
   * @param {number} s sheet-to-CSS scale
   * @param {number} ox screen x of the sheet origin
   * @param {number} oy screen y of the sheet origin
   */
  function drawLabels(g, s, ox, oy) {
    // Lettering grows more slowly than the chart when zooming in.
    const f = Math.max(0.55, Math.min(1, 1 / Math.sqrt(viewZoom)));
    const ls = s * f;
    g.font = `${LABEL_FONT_PX}px ${SERIF}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.strokeStyle = '#EEE3C9';
    g.fillStyle = INK;
    for (const l of cur.labels) {
      for (const gl of l.glyphs) {
        const sc = ls * dpr * gl.sc;
        const a = Math.cos(gl.rot) * sc;
        const b = Math.sin(gl.rot) * sc;
        g.setTransform(a, b, -b, a, (ox + (l.x + gl.dx * f) * s) * dpr, (oy + (l.y + gl.dy * f) * s) * dpr);
        g.globalAlpha = 0.6;
        g.lineWidth = 3.2 / gl.sc;
        g.strokeText(gl.ch, 0, 0);
        g.globalAlpha = 0.85;
        g.fillText(gl.ch, 0, 0);
        g.globalAlpha = 0.25;
        g.fillText(gl.ch, 0.4 / gl.sc, 0.3 / gl.sc);
      }
    }
    g.globalAlpha = 1;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ---- Baked decoration (one element per frame)
  /** @param {CanvasRenderingContext2D} g */
  function drawStains(g) {
    const rng = mulberry32(0xdec0);
    g.save();
    for (let i = 0; i < 5; i++) {
      const x = rng() * SW;
      const y = rng() * SW;
      const r = (80 + rng() * 120) * k;
      const grad = g.createRadialGradient(x, y, r * 0.2, x, y, r);
      grad.addColorStop(0, 'rgba(201, 183, 143, 0.12)');
      grad.addColorStop(0.85, 'rgba(201, 183, 143, 0.09)');
      grad.addColorStop(0.93, 'rgba(170, 140, 96, 0.1)');
      grad.addColorStop(1, 'rgba(201, 183, 143, 0)');
      g.fillStyle = grad;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    g.fillStyle = 'rgba(138, 115, 80, 0.2)';
    g.beginPath();
    for (let i = 0; i < 300; i++) {
      const x = rng() * SW;
      const y = rng() * SW;
      const r = (0.4 + rng() * 0.9) * k;
      g.moveTo(x + r, y);
      g.arc(x, y, r, 0, Math.PI * 2);
    }
    g.fill();
    g.restore();
  }

  /** Faint graticule every 2 km. @param {CanvasRenderingContext2D} g */
  function drawGraticule(g) {
    g.save();
    g.strokeStyle = INK_RGBA(0.08);
    g.lineWidth = 1;
    g.beginPath();
    for (let km = 2; km < 12; km += 2) {
      const p = M + (km / 12) * P;
      g.moveTo(p, M);
      g.lineTo(p, M + P);
      g.moveTo(M, p);
      g.lineTo(M + P, p);
    }
    g.stroke();
    g.restore();
  }

  function drawBorder(g) {
    const ink = INK;
    g.strokeStyle = ink;
    // Inner rule on the chart edge, kilometre ticks outward.
    g.lineWidth = 1 * k;
    g.strokeRect(M - 0.5 * k, M - 0.5 * k, P + k, P + k);
    g.beginPath();
    for (let km = 0; km <= 12; km++) {
      const p = M + (km / 12) * P;
      const t = (km % 6 === 0 ? 7 : 4) * k;
      g.moveTo(p, M);
      g.lineTo(p, M - t);
      g.moveTo(p, M + P);
      g.lineTo(p, M + P + t);
      g.moveTo(M, p);
      g.lineTo(M - t, p);
      g.moveTo(M + P, p);
      g.lineTo(M + P + t, p);
    }
    g.stroke();
    // Dash band.
    const b0 = M - 16 * k;
    const bw = 6 * k;
    g.lineWidth = 0.8 * k;
    g.strokeRect(b0, b0, SW - 2 * b0, SW - 2 * b0);
    g.strokeRect(b0 - bw, b0 - bw, SW - 2 * (b0 - bw), SW - 2 * (b0 - bw));
    g.fillStyle = 'rgba(62, 42, 24, 0.82)';
    const dash = 8 * k;
    const lenBand = SW - 2 * (b0 - bw);
    for (let d = 0, n = 0; d < lenBand; d += dash, n++) {
      if (n % 2) continue;
      const w = Math.min(dash, lenBand - d);
      g.fillRect(b0 - bw + d, b0 - bw, w, bw);
      g.fillRect(b0 - bw + d, SW - b0, w, bw);
      g.fillRect(b0 - bw, b0 - bw + d, bw, w);
      g.fillRect(SW - b0, b0 - bw + d, bw, w);
    }
    // Outer rule.
    const o = b0 - bw - 6 * k;
    g.lineWidth = 2 * k;
    g.strokeRect(o, o, SW - 2 * o, SW - 2 * o);
    // Seven rings in an arc at each corner: one per spire.
    g.lineWidth = 1 * k;
    for (let c = 0; c < 4; c++) {
      const sx = c % 2 ? SW - o : o;
      const sy = c < 2 ? o : SW - o;
      const dirx = c % 2 ? -1 : 1;
      const diry = c < 2 ? 1 : -1;
      for (let i = 0; i < 7; i++) {
        const a = (i / 6) * (Math.PI / 2);
        const rr = 30 * k;
        const x = sx + dirx * (rr * Math.cos(a) * 0.9 + 9 * k) - dirx * 18 * k;
        const y = sy + diry * (rr * Math.sin(a) * 0.9 + 9 * k) - diry * 18 * k;
        g.beginPath();
        g.arc(x, y, (i === 3 ? 3.2 : 2.3) * k, 0, Math.PI * 2);
        g.stroke();
      }
      g.beginPath();
      g.arc(sx + dirx * 9 * k, sy + diry * 9 * k, 1.6 * k, 0, Math.PI * 2);
      g.fillStyle = ink;
      g.fill();
    }
  }

  /** Original compass rose: a horn for north, hatched alternate points, an open ring. */
  function drawRose(g, x, y, R, sc = 1) {
    g.save();
    g.translate(x, y);
    const disc = g.createRadialGradient(0, 0, R * 0.2, 0, 0, R * 1.3);
    disc.addColorStop(0, 'rgba(240, 230, 205, 0.7)');
    disc.addColorStop(1, 'rgba(240, 230, 205, 0)');
    g.fillStyle = disc;
    g.beginPath();
    g.arc(0, 0, R * 1.3, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = INK;
    g.lineWidth = 0.8 * k;
    g.beginPath();
    g.arc(0, 0, R * 0.78, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([2 * k, 3 * k]);
    g.beginPath();
    g.arc(0, 0, R * 0.86, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const len = i % 2 ? R * 0.62 : R;
      const w = i % 2 ? R * 0.09 : R * 0.13;
      g.save();
      g.rotate(a);
      if (i === 0) {
        // North: a curved horn, wide at the bell, tapering to a point.
        g.beginPath();
        g.moveTo(-w * 1.25, -R * 0.2);
        g.bezierCurveTo(-w * 1.6, -R * 0.55, -w * 0.4, -R * 0.82, w * 0.55, -len * 1.04);
        g.bezierCurveTo(-w * 0.05, -R * 0.74, w * 0.9, -R * 0.5, w * 1.25, -R * 0.2);
        g.closePath();
        g.fillStyle = INK;
        g.fill();
        g.beginPath();
        g.ellipse(0, -R * 0.2, w * 1.25, w * 0.42, 0, 0, Math.PI * 2);
        g.fillStyle = '#EEE3C9';
        g.fill();
        g.stroke();
        g.lineWidth = 0.6 * k;
        g.beginPath();
        for (let b = 1; b < 4; b++) {
          const t = b / 4;
          g.moveTo(-w * 1.2 * (1 - t) - w * 0.2 * t, -R * (0.2 + 0.55 * t));
          g.lineTo(w * 1.2 * (1 - t) + w * 0.5 * t, -R * (0.2 + 0.55 * t) - w * 0.2);
        }
        g.stroke();
      } else {
        // Slim point: one half solid, the other half solid or hatched in turn.
        g.beginPath();
        g.moveTo(0, -len);
        g.lineTo(w, -R * 0.18);
        g.lineTo(0, 0);
        g.closePath();
        g.fillStyle = INK;
        g.fill();
        g.beginPath();
        g.moveTo(0, -len);
        g.lineTo(-w, -R * 0.18);
        g.lineTo(0, 0);
        g.closePath();
        g.lineWidth = 0.7 * k;
        g.stroke();
        if (i % 2 === 0) {
          g.save();
          g.clip();
          g.beginPath();
          for (let h = 0; h < len; h += 2.4 * k) {
            g.moveTo(-w, -h);
            g.lineTo(0, -h - w * 0.6);
          }
          g.lineWidth = 0.6 * k;
          g.stroke();
          g.restore();
        }
      }
      g.restore();
    }
    // Open centre ring, tilted like an unlit spire's ring.
    g.lineWidth = 1.4 * k;
    g.beginPath();
    g.arc(0, 0, R * 0.17, 0, Math.PI * 2);
    g.fillStyle = '#EEE3C9';
    g.fill();
    g.stroke();
    g.lineWidth = 0.8 * k;
    g.beginPath();
    g.ellipse(0, 0, R * 0.11, R * 0.05, -0.5, 0, Math.PI * 2);
    g.stroke();
    // Letters.
    g.fillStyle = INK;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${Math.max(15 * k, 12 / sc)}px ${SERIF}`;
    g.fillText('N', 0, -R * 1.2);
    g.font = `${Math.max(12 * k, 10.5 / sc)}px ${SERIF}`;
    g.fillText('S', 0, R * 1.14);
    g.fillText('E', R * 1.14, 0);
    g.fillText('W', -R * 1.16, 0);
    g.restore();
  }

  function drawScaleBar(g, x, y, sc = 1) {
    const len = (2000 / (2 * half)) * P;
    const seg = len / 4;
    const h = 5 * k;
    g.save();
    g.fillStyle = 'rgba(240, 230, 205, 0.6)';
    g.fillRect(x - 14 * k, y - 22 * k, len + 28 * k, 50 * k);
    g.strokeStyle = INK;
    g.lineWidth = 0.9 * k;
    for (let i = 0; i < 4; i++) {
      if (i % 2 === 0) {
        g.fillStyle = INK;
        g.fillRect(x + i * seg, y, seg, h);
      }
      g.strokeRect(x + i * seg, y, seg, h);
    }
    g.beginPath();
    for (let km = 0; km <= 2; km++) {
      g.moveTo(x + km * seg * 2, y);
      g.lineTo(x + km * seg * 2, y - 5 * k);
    }
    g.stroke();
    g.fillStyle = INK;
    g.font = `${Math.max(11 * k, 11 / sc)}px ${SERIF}`;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    for (let km = 0; km <= 2; km++) g.fillText(String(km), x + km * seg * 2, y - 8 * k);
    g.font = `italic ${Math.max(11 * k, 11 / sc)}px ${SERIF}`;
    g.textBaseline = 'top';
    g.fillText('kilometres', x + len / 2, y + h + 5 * k);
    g.restore();
  }

  /** Fold creases at thirds with gently tented panels, so the sheet reads as paper. */
  function drawFolds(g) {
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        const x0 = (a / 3) * SW;
        const y0 = (b / 3) * SW;
        const w = SW / 3;
        const flip = (a + b) % 2;
        const grad = g.createLinearGradient(x0, y0, x0 + w, y0 + w * 0.35);
        grad.addColorStop(0, flip ? 'rgba(255, 250, 235, 0.07)' : 'rgba(90, 60, 30, 0.06)');
        grad.addColorStop(0.5, 'rgba(0, 0, 0, 0)');
        grad.addColorStop(1, flip ? 'rgba(90, 60, 30, 0.07)' : 'rgba(255, 250, 235, 0.06)');
        g.fillStyle = grad;
        g.fillRect(x0, y0, w, w);
      }
    }
    for (let t = 1; t < 3; t++) {
      const p = Math.round((t / 3) * SW);
      g.fillStyle = 'rgba(70, 48, 26, 0.1)';
      g.fillRect(p - k, 0, k, SW);
      g.fillRect(0, p - k, SW, k);
      g.fillStyle = 'rgba(255, 250, 235, 0.18)';
      g.fillRect(p, 0, k, SW);
      g.fillRect(0, p, SW, k);
    }
  }

  // ---- Vector overlay (drawn every redraw, above the fog)
  /** Cartouche rectangle, sheet px of the build in `useGeo`. */
  function cartoucheBox() {
    const w = 336 * k;
    const h = 128 * k;
    return { x: M + P - w - 22 * k, y: M + 22 * k, w, h };
  }

  /** Per-character advances for spaced capitals, cached per font. */
  const spacedCache = new Map();
  function letterSpaced(g, text, cx, cy, font, track) {
    g.font = font;
    let widths = spacedCache.get(font + text);
    if (!widths) {
      widths = [...text].map((ch) => g.measureText(ch).width);
      spacedCache.set(font + text, widths);
    }
    let total = -track;
    for (const w of widths) total += w + track;
    let x = cx - total / 2;
    g.textAlign = 'left';
    let i = 0;
    for (const ch of text) {
      g.fillText(ch, x, cy);
      x += widths[i++] + track;
    }
    g.textAlign = 'center';
  }

  /**
   * Cartouche in sheet px (the context maps sheet px to the screen). The subtitle never
   * drops below 12 CSS px.
   * @param {CanvasRenderingContext2D} g @param {number} s sheet-to-CSS scale
   */
  function drawCartouche(g, s) {
    const { x, y, w, h } = cartoucheBox();
    g.save();
    g.shadowColor = 'rgba(60, 40, 20, 0.25)';
    g.shadowBlur = 8 * k * s * dpr;
    g.shadowOffsetY = 2 * k * s * dpr;
    g.fillStyle = '#EDE2C8';
    g.fillRect(x, y, w, h);
    g.shadowColor = 'transparent';
    g.strokeStyle = INK;
    g.lineWidth = 1.6 * k;
    g.strokeRect(x, y, w, h);
    g.lineWidth = 0.7 * k;
    g.strokeRect(x + 4 * k, y + 4 * k, w - 8 * k, h - 8 * k);
    g.fillStyle = INK;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const tf = 16 * k;
    letterSpaced(g, 'A CHART OF THE VAEL ERG', x + w / 2, y + 25 * k, `${tf}px ${SERIF}`, 0.18 * tf);
    letterSpaced(g, 'AND ITS MARCHES', x + w / 2, y + 46 * k, `${tf}px ${SERIF}`, 0.18 * tf);
    g.beginPath();
    g.moveTo(x + w / 2 - 60 * k, y + 62 * k);
    g.lineTo(x + w / 2 + 60 * k, y + 62 * k);
    g.stroke();
    for (let i = 0; i < 7; i++) {
      g.beginPath();
      g.arc(x + w / 2 + (i - 3) * 9 * k, y + 62 * k, 2.1 * k, 0, Math.PI * 2);
      g.fillStyle = '#EDE2C8';
      g.fill();
      g.stroke();
    }
    g.fillStyle = INK;
    const sf = Math.min(19 * k, Math.max(16 * k, 12 / s));
    g.font = `italic ${sf}px ${SERIF}`;
    g.fillText('surveyed on foot and from the saddle,', x + w / 2, y + 85 * k, w - 16 * k);
    g.fillText('twelve kilometres about First Camp', x + w / 2, y + 85 * k + sf * 1.15, w - 16 * k);
    g.restore();
  }

  /**
   * Margin coordinates every 2 km (distance from camp), at a fixed 12 CSS px.
   * @param {CanvasRenderingContext2D} g CSS-px context @param {number} s @param {number} ox @param {number} oy
   */
  function drawCoordinates(g, s, ox, oy) {
    g.save();
    g.font = `italic 12px ${SERIF}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = INK_RGBA(0.82);
    const off = 40 * k;
    for (let km = -6; km <= 6; km += 2) {
      const p = M + ((km + 6) / 12) * P;
      const ew = km === 0 ? '0' : `${Math.abs(km)} ${km < 0 ? 'W' : 'E'}`;
      const ns = km === 0 ? '0' : `${Math.abs(km)} ${km < 0 ? 'N' : 'S'}`;
      g.fillText(ew, ox + p * s, oy + (M - off) * s);
      g.fillText(ew, ox + p * s, oy + (M + P + off) * s);
      for (const [sx, rot] of [
        [M - off, -Math.PI / 2],
        [M + P + off, Math.PI / 2],
      ]) {
        g.save();
        g.translate(ox + sx * s, oy + p * s);
        g.rotate(rot);
        g.fillText(ns, 0, 0);
        g.restore();
      }
    }
    g.restore();
  }

  /**
   * Legend under the chart at a fixed 12.5 CSS px; fades out when zoomed in.
   * @param {CanvasRenderingContext2D} g CSS-px context @param {number} s @param {number} ox @param {number} oy
   */
  function drawLegend(g, s, ox, oy) {
    const alpha = 1 - smoothstep(1.4, 2.1, viewZoom);
    if (alpha <= 0) return;
    const y = oy + (M + P + 60 * k) * s;
    if (y > cssH + 20) return;
    g.save();
    g.globalAlpha = alpha;
    g.font = `italic 12.5px ${SERIF}`;
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    const ring = (x, lit) => {
      g.beginPath();
      g.arc(x, y, 5, 0, Math.PI * 2);
      if (lit) {
        g.fillStyle = TEAL;
        g.fill();
      }
      g.lineWidth = 1.5;
      g.strokeStyle = INK;
      g.stroke();
    };
    const items = [
      ['spire, silent', (x) => ring(x, false)],
      ['spire, singing', (x) => ring(x, true)],
      ['First Camp', (x) => glyphs.camp(g, x, y, 0.75)],
      [
        'rock face',
        (x) => {
          g.beginPath();
          for (let i = -2; i <= 2; i++) {
            g.moveTo(x + i * 3, y - 6);
            g.lineTo(x + i * 3 + 1, y + 5);
          }
          g.lineWidth = 1;
          g.strokeStyle = INK;
          g.stroke();
        },
      ],
    ];
    const gap = 26;
    const widths = items.map(([label]) => g.measureText(/** @type {string} */ (label)).width + 18);
    const legendW = widths.reduce((a, b) => a + b, 0) + gap * (items.length - 1);
    // A phone's sheet is narrower than the legend: leave it out rather than run off the paper.
    if (legendW > P * s) {
      g.restore();
      return;
    }
    let x = ox + (M + P / 2) * s - legendW / 2 + 6;
    items.forEach(([label, draw], i) => {
      /** @type {(x: number) => void} */ (draw)(x);
      g.fillStyle = INK;
      g.fillText(/** @type {string} */ (label), x + 12, y);
      x += widths[i] + gap;
    });
    g.restore();
  }

  // ---- Chart view
  const root = document.getElementById('map-root') ?? document.body;
  const view = document.createElement('div');
  view.className = 'sw-map';
  view.hidden = true;
  const canvas = document.createElement('canvas');
  canvas.className = 'sw-map__canvas';
  const hint = document.createElement('div');
  hint.className = 'sw-map__hint';
  for (const [key, text] of [
    ['M / Esc', 'close'],
    ['Drag', 'pan'],
    ['Wheel', 'zoom'],
    ['C', 'centre on you'],
  ]) {
    const item = document.createElement('span');
    const kbd = document.createElement('kbd');
    kbd.textContent = key;
    item.append(kbd, document.createTextNode(text));
    hint.append(item);
  }
  view.append(canvas, hint);
  root.appendChild(view);
  const vg = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const shadow = makeSheetShadow();
  /** View-sized scratch for the hatching (masked by the veil). */
  const hatchView = document.createElement('canvas');
  const hvg = /** @type {CanvasRenderingContext2D} */ (hatchView.getContext('2d'));
  let hatchPat = /** @type {CanvasPattern|null} */ (null);
  let hatchPatDpr = 0;

  let viewZoom = 1;
  let cx = SW / 2;
  let cy = SW / 2;
  let openT = 1;
  let dirtyView = true;
  let cssW = 1;
  let cssH = 1;
  let dpr = 1;
  let dragging = false;
  let dragX = 0;
  let dragY = 0;
  let hintTimer = 0;
  const tmpUV = { u: 0, v: 0 };
  const lastWorm = { x: NaN, z: NaN, rot: 0 };

  function resizeView() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    cssW = Math.max(1, window.innerWidth);
    cssH = Math.max(1, window.innerHeight);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    hatchView.width = canvas.width;
    hatchView.height = canvas.height;
    if (hatchPatDpr !== dpr) {
      hatchPat = makeHatchPattern(Math.round(6 * dpr), dpr);
      hatchPatDpr = dpr;
    }
    dirtyView = true;
  }

  /** Pan keys that were already down when the chart opened. @type {Set<string>} */
  const heldAtOpen = new Set();
  const PAN_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

  /** CSS px kept free under the sheet for the key-hint bar (so it never covers the legend). */
  const HINT_RESERVE = 52;
  /** Height of the area the sheet is fitted and centred in. */
  function viewH() {
    return Math.max(120, cssH - HINT_RESERVE);
  }

  function fitScale() {
    return (0.94 * Math.min(cssW, viewH())) / SW;
  }

  /**
   * Keep the sheet on screen: centred on an axis where it fits, otherwise never showing
   * more than the sheet's own edge (no empty third of the screen at a far spire).
   */
  function clampCentre() {
    const s = fitScale() * viewZoom;
    const vh = viewH();
    const hw = cssW / (2 * s);
    const hh = vh / (2 * s);
    cx = SW * s <= cssW ? SW / 2 : Math.min(SW - hw, Math.max(hw, cx));
    cy = SW * s <= vh ? SW / 2 : Math.min(SW - hh, Math.max(hh, cy));
  }

  /** World to sheet pixel of the geometry in `useGeo` (writes tmpUV). */
  function sheetUV(x, z) {
    chartPixel(x, z, P, half, tmpUV);
    tmpUV.u += M;
    tmpUV.v += M;
    return tmpUV;
  }

  const riding = () => state.mode === 'riding' || (modes.isOpen && modes.prevMode === 'riding') || (state.mode === 'map' && modes.prevMode === 'riding');

  function playerXZ() {
    const w = state.worm;
    if (riding() && w.present) return w.saddle;
    return state.player.position;
  }

  const modes = createChartModes({
    state,
    input: ctx.input,
    settings,
    ownsTab: () => ctx.systems?.hud?.ownsTab === true || !!document.getElementById('hud-minimap'),
    show(fresh) {
      resizeView();
      // Mode 'map' is a pause: the day clock stops with the Waker, ride and storm.
      ctx.world.time.paused = true;
      heldAtOpen.clear();
      for (const code of PAN_KEYS) if (ctx.input.down(code)) heldAtOpen.add(code);
      if (fresh) {
        const p = playerXZ();
        const uv = sheetUV(p.x, p.z);
        cx = uv.u;
        cy = uv.v;
        clampCentre();
        openT = 0;
      }
      view.hidden = false;
      view.classList.remove('is-open');
      void view.offsetWidth;
      view.classList.add('is-open');
      hint.classList.remove('is-quiet');
      hintTimer = 3;
      dirtyView = true;
    },
    hide() {
      // Closing back to play restarts the clock; a pause or the title taking over keeps it.
      if (state.mode === 'map') ctx.world.time.paused = false;
      dragging = false;
      view.classList.remove('is-open', 'is-dragging');
      view.hidden = true;
    },
    emit: (name) => events.emit(name),
  });
  const isOpen = () => modes.isOpen;

  /** Sheet-to-CSS scale and the screen position of the sheet origin. */
  function viewParams() {
    const ease = 1 - Math.pow(1 - openT, 3);
    const s = fitScale() * viewZoom * (0.94 + 0.06 * ease);
    return { s, ox: cssW / 2 - cx * s, oy: viewH() / 2 - cy * s };
  }

  function drawView() {
    const g = vg;
    useGeo(cur);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    const { s, ox, oy } = viewParams();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    // Soft shadow under the sheet, then the sheet itself.
    g.globalAlpha = 0.85;
    g.drawImage(shadow, ox - SW * s * 0.06, oy - SW * s * 0.04, SW * s * 1.12, SW * s * 1.14);
    g.globalAlpha = 1;
    g.drawImage(cur.canvas, ox, oy, SW * s, SW * s);
    const rx = ox + M * s;
    const ry = oy + M * s;
    const rw = P * s;

    // Screen-resolution re-shading when magnified.
    if (cur.done) {
      const want = viewTiles(s, ox, oy);
      if (want) {
        syncTiles(want);
        g.save();
        g.beginPath();
        g.rect(rx, ry, rw, rw);
        g.clip();
        for (const t of want) {
          const e = tileCache.get(t.key);
          if (!e?.canvas) continue;
          const tw = TILE_PX * LEVELS[t.L].mpp;
          const sx = ox + (M + ((-half + t.ti * tw + half) / (2 * half)) * P) * s;
          const sy = oy + (M + ((-half + t.tj * tw + half) / (2 * half)) * P) * s;
          const sw = (tw / (2 * half)) * P * s;
          const hp = (0.5 * sw) / TILE_PX;
          g.drawImage(e.canvas, 0.5, 0.5, TILE_PX + 1, TILE_PX + 1, sx - hp, sy - hp, sw + 2 * hp, sw + 2 * hp);
        }
        g.restore();
      }
    }

    // Fog: the veil tone, then hatching at a constant screen pitch masked by the veil.
    if (fogRev !== state.fog.rev) rebuildFog();
    if (veilAny) {
      g.drawImage(fogCanvas, rx, ry, rw, rw);
      hvg.setTransform(1, 0, 0, 1, 0, 0);
      hvg.globalCompositeOperation = 'source-over';
      hvg.clearRect(0, 0, hatchView.width, hatchView.height);
      hvg.imageSmoothingEnabled = true;
      hvg.drawImage(fogCanvas, rx * dpr, ry * dpr, rw * dpr, rw * dpr);
      hvg.globalCompositeOperation = 'source-in';
      if (hatchPat) {
        hatchPat.setTransform(new DOMMatrix([1, 0, 0, 1, Math.round(ox * dpr), Math.round(oy * dpr)]));
        hvg.fillStyle = hatchPat;
        hvg.fillRect(0, 0, hatchView.width, hatchView.height);
      }
      hvg.globalCompositeOperation = 'source-over';
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(hatchView, 0, 0);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    if (cur.done) drawLabels(g, s, ox, oy);

    // Sheet furniture above the veil: rose, scale bar, cartouche (sheet scale), then
    // coordinates and legend (fixed screen size).
    g.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
    drawRose(g, M + 92 * k, M + P - 96 * k, 58 * k, s);
    drawScaleBar(g, M + P - 40 * k - (2000 / (2 * half)) * P, M + P - 54 * k, s);
    drawCartouche(g, s);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Landmark symbols, found by exploring: above the rose and scale bar so a Ribs or
    // glassbloom glyph in the south-west corner is never hidden under the rose.
    const lm = mapLandmarks(ctx.systems);
    if (lm.length) {
      const ss = Math.min(1.25, 0.8 + viewZoom * 0.1);
      for (let i = 0; i < lm.length; i++) {
        const l = lm[i];
        if (fogAt(l.x, l.z) < 128) continue;
        const uv = sheetUV(l.x, l.z);
        glyphs.landmark(g, ox + uv.u * s, oy + uv.v * s, l.type, ss);
      }
    }

    drawCoordinates(g, s, ox, oy);
    drawLegend(g, s, ox, oy);

    // First Camp.
    let uv = sheetUV(FIRST_CAMP.x, FIRST_CAMP.z);
    const campX = ox + uv.u * s;
    const campY = oy + uv.v * s;
    glyphs.camp(g, campX, campY, 1);
    inkText(g, 'First Camp', campX + 13, campY + 12, `italic 13px ${SERIF}`, 'left');

    // Beacons.
    const beacons = state.objectives?.beacons ?? [];
    for (let i = 0; i < beacons.length; i++) {
      const b = beacons[i];
      if (!b.known && !b.lit) continue;
      uv = sheetUV(b.x, b.z);
      const bx = ox + uv.u * s;
      const by = oy + uv.v * s;
      glyphs.beacon(g, bx, by, !!b.lit);
      inkText(g, b.name, bx + 12, by - 11, `italic 12px ${SERIF}`, 'left');
    }

    // The Waker, and the player (one rider mark while riding).
    const w = state.worm;
    const p = playerXZ();
    const onWorm = riding() && w.present;
    const spine = ctx.systems.worm?.spine;
    if (w.present && spine) {
      const u0 = sheetUV(0, 0).u;
      const pxm = ((sheetUV(100, 0).u - u0) / 100) * s;
      const toPx = (x, z, out) => {
        const q = sheetUV(x, z);
        out[0] = ox + q.u * s;
        out[1] = oy + q.v * s;
        return out;
      };
      glyphs.wakerBody(g, spine, toPx, 2 * WORM.R_TRUNK * pxm);
    }
    if (w.present && !onWorm) {
      uv = sheetUV(w.position.x, w.position.z);
      glyphs.waker(g, ox + uv.u * s, oy + uv.v * s, wakerRot(w));
    }
    uv = sheetUV(p.x, p.z);
    (onWorm ? glyphs.rider : glyphs.player)(g, ox + uv.u * s, oy + uv.v * s, playerRot());

    if (!cur.done) {
      // Surveying stamp where the cartouche will be.
      const pct = Math.floor(progress() * 100);
      const tx = ox + (M + P - 172 * k) * s;
      const ty = oy + (M + 70 * k) * s;
      g.save();
      g.translate(tx, ty);
      g.rotate(-0.06);
      g.strokeStyle = 'rgba(158, 31, 34, 0.75)';
      g.lineWidth = 2;
      g.strokeRect(-110, -22, 220, 44);
      g.fillStyle = 'rgba(158, 31, 34, 0.8)';
      g.font = `20px ${SERIF}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(`Surveying… ${pct}%`, 0, 1);
      g.restore();
    }
  }

  function inkText(g, text, x, y, font, align) {
    g.font = font;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(238, 227, 201, 0.75)';
    g.strokeText(text, x, y);
    g.fillStyle = INK;
    g.fillText(text, x, y);
  }

  function fogAt(x, z) {
    const i = Math.floor(((x + half) / (2 * half)) * FN);
    const j = Math.floor(((z + half) / (2 * half)) * FN);
    if (i < 0 || j < 0 || i >= FN || j >= FN) return 0;
    return state.fog.data[j * FN + i];
  }

  /** Screen rotation (clockwise from up) of the player arrow on a north-up chart. */
  function playerRot() {
    if (riding() && state.worm.present) return wakerRot(state.worm);
    return -state.player.yaw;
  }

  /** Waker direction from its motion, falling back to its heading (forward = sin h, cos h). */
  function wakerRot(w) {
    const dx = w.position.x - lastWorm.x;
    const dz = w.position.z - lastWorm.z;
    if (dx * dx + dz * dz > 0.25) {
      lastWorm.rot = Math.atan2(dx, -dz);
      lastWorm.x = w.position.x;
      lastWorm.z = w.position.z;
    } else if (!(dx * dx + dz * dz >= 0)) {
      lastWorm.x = w.position.x;
      lastWorm.z = w.position.z;
      lastWorm.rot = Math.atan2(Math.sin(w.heading), -Math.cos(w.heading));
    }
    return lastWorm.rot;
  }

  function zoomAt(sx, sy, factor) {
    const s0 = fitScale() * viewZoom;
    const nz = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, viewZoom * factor));
    if (nz === viewZoom) return;
    const s1 = fitScale() * nz;
    // Keep the sheet point under the cursor fixed.
    const px = cx + (sx - cssW / 2) / s0;
    const py = cy + (sy - viewH() / 2) / s0;
    cx = px - (sx - cssW / 2) / s1;
    cy = py - (sy - viewH() / 2) / s1;
    viewZoom = nz;
    clampCentre();
    dirtyView = true;
  }

  // ---- Input
  function onKey(e) {
    if (e.code === 'Tab') {
      // Keep Tab from moving focus in play when the minimap owns it (toggled in update()).
      if (PLAY_MODES.has(state.mode) && !(ctx.systems?.hud?.ownsTab === true || document.getElementById('hud-minimap'))) e.preventDefault();
      return;
    }
    if (modes.key(e.code, e.repeat)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }
  function onWheel(e) {
    if (!modes.isOpen) return;
    e.preventDefault();
    const notches = Math.max(-3, Math.min(3, -e.deltaY / (e.deltaMode === 1 ? 3 : 100)));
    zoomAt(e.clientX, e.clientY, Math.pow(1.15, notches));
  }
  function onDown(e) {
    if (!modes.isOpen || e.button !== 0) return;
    dragging = true;
    dragX = e.clientX;
    dragY = e.clientY;
    view.classList.add('is-dragging');
  }
  function onMove(e) {
    if (!dragging) return;
    const s = fitScale() * viewZoom;
    cx -= (e.clientX - dragX) / s;
    cy -= (e.clientY - dragY) / s;
    dragX = e.clientX;
    dragY = e.clientY;
    clampCentre();
    dirtyView = true;
  }
  function onUp() {
    dragging = false;
    view.classList.remove('is-dragging');
  }
  function onResize() {
    if (modes.isOpen) resizeView();
  }
  window.addEventListener('keydown', onKey, true);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  window.addEventListener('resize', onResize);
  const offTurn = device.mobile ? device.onChange(onResize) : () => {}; // device: a turned phone sizes late
  const offStart = events.on('game:start', (e) => {
    if (!e?.continued) resetFog();
  });

  /** Survey progress 0..1 of the first sheet. */
  function progress() {
    if (cur.done) return 1;
    if (local) return local.progress * 0.97;
    const grid = gridsDone ? 1 : sampled / Math.max(1, workers.length);
    const sheet = cur.rowsPut / cur.SW;
    const after = cur.stage === 'hach' ? 0.3 : cur.stage === 'deco' ? 0.6 : cur.stage === 'labels' ? 0.9 : 0;
    return Math.min(0.99, 0.6 * grid + 0.3 * sheet + 0.09 * after);
  }

  // ---- Minimap
  const core = {
    get sheet() {
      return cur.canvas;
    },
    get margin() {
      return cur.M;
    },
    get relief() {
      return cur.P;
    },
    half,
    fogCanvas,
    get fogStale() {
      return fogRev !== state.fog.rev;
    },
    get veilAny() {
      return veilAny;
    },
    rebuildFog,
    makeHatchPattern,
    playerXZ,
    wakerRot,
    fogAt,
    playerRot,
    riding,
    glyphs,
    landmarks: () => mapLandmarks(ctx.systems),
    tiles: {
      /** a worker can render tiles */
      get ready() {
        return cur.done && workers.some((r) => r.ready);
      },
      /**
       * @param {import('./map-survey.js').TileOpts} opts
       * @param {(c: HTMLCanvasElement) => void} cb
       * @returns {{cancelled: boolean}|null}
       */
      request: (opts, cb) => requestTile(opts, -1, null, cb),
      /** @param {import('./map-survey.js').TileOpts} opts */
      renderSync: renderTileSync,
    },
  };
  const minimap = createMinimap(ctx, core);

  // ---- Debug hooks (shots and reviewers)
  if (ctx.debug) {
    ctx.debug.map = {
      open: () => modes.open(),
      close: () => modes.close(),
      /** Where the sheet sits on screen (CSS px) and the view it is fitted in. */
      sheetRect() {
        const { s, ox, oy } = viewParams();
        return { x: ox, y: oy, w: SW * s, h: SW * s, viewW: cssW, viewH: cssH, fitH: viewH() };
      },
      /** Finish the chart survey, the minimap's detail tile and the visible zoom tiles synchronously. */
      finish() {
        finishSync();
        minimap.finishDetail();
      },
      /** Render the zoom tiles the open chart needs now, synchronously. */
      finishTiles() {
        finishSync();
        if (!modes.isOpen) return;
        resizeView();
        const { s, ox, oy } = viewParams();
        const want = viewTiles(s, ox, oy) ?? [];
        syncTiles(want);
        for (const t of want) {
          const e = tileCache.get(t.key);
          if (!e || e.canvas) continue;
          if (e.job) e.job.cancelled = true;
          e.job = null;
          e.canvas = renderTileSync(zoomTileOpts(t.L, t.ti, t.tj));
        }
        dirtyView = true;
      },
      /** Rebuild the sheet for a quality preset ('medium', 'high', ...). */
      quality(name) {
        requestRelief((BUDGET[name] ?? BUDGET.medium).relief);
      },
      /** Back to a fresh game's fog (only the camp disc seen). */
      resetFog,
      /** Reveal the whole chart. */
      revealAll() {
        state.fog.data.fill(255);
        bumpFog();
      },
      /**
       * Reveal along a route as if travelled: `[[x, z, riding], ...]`.
       * @param {Array<[number, number, boolean?]>} route
       */
      journey(route) {
        for (let i = 1; i < route.length; i++) {
          const [x0, z0] = route[i - 1];
          const [x1, z1, ride] = route[i];
          const len = Math.hypot(x1 - x0, z1 - z0);
          const n = Math.max(1, Math.ceil(len / CONV.STAMP_STEP));
          for (let s = 0; s <= n; s++) {
            const t = s / n;
            revealFog(state.fog.data, x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, ride ? CONV.REVEAL_RIDE : CONV.REVEAL_FOOT, half);
          }
        }
        bumpFog();
      },
      /**
       * Centre the open chart on a world point at a zoom.
       * @param {number} x @param {number} z @param {number} zoom
       */
      focus(x, z, zoom) {
        useGeo(cur);
        const uv = sheetUV(x, z);
        cx = uv.u;
        cy = uv.v;
        viewZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
        openT = 1;
        clampCentre();
        dirtyView = true;
      },
      /**
       * Centre the open chart on a region's lettering.
       * @param {string} name region name as lettered @param {number} zoom
       */
      focusRegion(name, zoom) {
        const l = cur.labels.find((x) => x.name === name);
        if (!l || !l.glyphs.length) return;
        cx = l.x;
        cy = l.y;
        viewZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
        openT = 1;
        clampCentre();
        dirtyView = true;
      },
      /** Survey state for perf scripts. */
      get stats() {
        const b = building();
        return { stage: b ? b.stage + (b.stage === 'deco' ? b.deco : '') : 'done', gridPosts: gridPosts.length, gridsDone, progress: progress(), relief: cur.P, done: cur.done, workers: workers.length, ready: workers.filter((r) => r.ready).length, tiles: tileCache.size, queued: tileQueue.length };
      },
    };
  }

  return {
    /** Survey progress 0..1. */
    get progress() {
      return progress();
    },
    get isOpen() {
      return modes.isOpen;
    },
    open: () => modes.open(),
    close: () => modes.close(),
    /**
     * Fog for the save system (WP3 contract): thresholded bits, cached per version.
     * @returns {{ w: number, h: number, bits: Uint8Array, version: number }}
     */
    getFog() {
      if (!fogExport || fogExport.version !== fogVersion) {
        const bits = new Uint8Array(state.fog.data.length);
        for (let i = 0; i < bits.length; i++) bits[i] = state.fog.data[i] >= 128 ? 1 : 0;
        fogExport = { w: FN, h: FN, bits, version: fogVersion };
      }
      return fogExport;
    },
    /**
     * Restore fog from 0/1 bits (WP3 contract). Wrong sizes are ignored.
     * @param {number} w @param {number} h @param {Uint8Array} bits
     */
    setFog(w, h, bits) {
      if (w !== FN || h !== FN || !bits || bits.length !== w * h) return;
      state.fog.data.set(softenFogBits(bits));
      lastStampX = NaN;
      bumpFog();
    },
    /** @returns {string} the fog as an `encodeFog` string */
    encodeFog: () => encodeFog(state.fog.data),
    /** @param {string} str an `encodeFog` string; malformed input clears the fog */
    loadFog(str) {
      state.fog.data.set(decodeFog(str));
      lastStampX = NaN;
      bumpFog();
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      pump(state.mode === 'title' ? 5 : 3);

      // Adopt a fog record replaced by another system (e.g. a restored save).
      const fog = state.fog;
      if (!fog || !(fog.data instanceof Uint8Array) || fog.data.length !== FN * FN) {
        state.fog = createFog();
        resetFog();
      }

      // Reveal around the player.
      const m = state.mode;
      if (PLAY_MODES.has(m)) {
        const p = playerXZ();
        const dx = p.x - lastStampX;
        const dz = p.z - lastStampZ;
        if (!(dx * dx + dz * dz < CONV.STAMP_STEP * CONV.STAMP_STEP)) {
          const r = m === 'riding' ? CONV.REVEAL_RIDE : CONV.REVEAL_FOOT;
          if (revealFog(state.fog.data, p.x, p.z, r, half)) bumpFog(p.x, p.z, r);
          lastStampX = p.x;
          lastStampZ = p.z;
        }
      }

      // Tab, and keeping the chart in step with pause / resume.
      modes.update();

      if (modes.isOpen) {
        if (openT < 1) {
          openT = Math.min(1, openT + dt / 0.25);
          dirtyView = true;
        }
        if (hintTimer > 0) {
          hintTimer -= dt;
          if (hintTimer <= 0) hint.classList.add('is-quiet');
        }
        const inp = ctx.input;
        // A key still held from play (W while walking, say) does not pan until released.
        const pan = (code) => {
          if (!inp.down(code)) {
            heldAtOpen.delete(code);
            return false;
          }
          return !heldAtOpen.has(code);
        };
        const right = (pan('KeyD') || pan('ArrowRight') ? 1 : 0) - (pan('KeyA') || pan('ArrowLeft') ? 1 : 0);
        const down = (pan('KeyS') || pan('ArrowDown') ? 1 : 0) - (pan('KeyW') || pan('ArrowUp') ? 1 : 0);
        if (right || down) {
          const s = fitScale() * viewZoom;
          cx += (right * 600 * dt) / s;
          cy += (down * 600 * dt) / s;
          clampCentre();
          dirtyView = true;
        }
        if (inp.pressed('KeyC')) {
          const p = playerXZ();
          const uv = sheetUV(p.x, p.z);
          cx = uv.u;
          cy = uv.v;
          clampCentre();
          dirtyView = true;
        }
        if (state.fog.rev !== fogRev) dirtyView = true;
        // The chart is a full pause of the world (PLAN 6.2): nothing on it moves, so it
        // only redraws when the view or the fog changes.
        if (dirtyView) {
          dirtyView = false;
          drawView();
        }
      }

      minimap.update(dt, t);
    },
    dispose() {
      modes.close(false);
      minimap.dispose();
      offStart();
      offQuality();
      for (const r of workers) r.w.terminate();
      workers.length = 0;
      window.removeEventListener('keydown', onKey, true);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      offTurn();
      window.removeEventListener('resize', onResize);
      view.remove();
      if (ctx.debug) delete ctx.debug.map;
    },
  };
}

/** Diagonal hatch tile for unvisited ground, `pitch` device px. */
function makeHatchPattern(pitch, scale = 1) {
  const c = document.createElement('canvas');
  c.width = pitch;
  c.height = pitch;
  const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  g.strokeStyle = 'rgba(62, 42, 24, 0.2)';
  g.lineWidth = Math.max(1, scale);
  g.beginPath();
  g.moveTo(-1, pitch + 1);
  g.lineTo(pitch + 1, -1);
  g.moveTo(-1, 1);
  g.lineTo(1, -1);
  g.moveTo(pitch - 1, pitch + 1);
  g.lineTo(pitch + 1, pitch - 1);
  g.stroke();
  return /** @type {CanvasPattern} */ (g.createPattern(c, 'repeat'));
}

/** A soft, pre-blurred drop shadow for the sheet. */
function makeSheetShadow() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  g.filter = 'blur(9px)';
  g.fillStyle = 'rgba(0, 0, 0, 0.75)';
  g.fillRect(26, 30, 204, 204);
  g.filter = 'none';
  return c;
}
