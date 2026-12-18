/**
 * Circular minimap, top-right: the chart sheet and its fog, turned so the camera's view
 * direction points up, with a brass rim and a north tick riding it. Redraws at 20 Hz.
 * Scale eases between 4 m per pixel on foot and 9 m per pixel riding.
 *
 * The chart sheet is 11.7 m per pixel, too coarse this close, so the minimap also asks the
 * map's survey workers for a 1.6 km detail tile at 4 m per pixel around the player: fresh
 * heights with their own cast shadows (a 220 m march toward the light), rim light and
 * hachures on steep rock, inked like the sheet and feathered into it. It asks again when
 * the player strays from the tile's centre. Without workers it shows the sheet alone.
 *
 * Mounts inside `#hud-minimap` or `#minimap-slot` when the HUD provides one (filling it, and
 * re-measuring whenever the slot changes size or becomes visible), otherwise it floats 16 px
 * from the top-right corner at 176 px. Hidden while the `minimap` setting is off, outside
 * play, and in photo mode. While riding, the player and the Waker share one rider mark.
 * @module ui/minimap
 */
import { WORM } from '../worm/wormSim.js';

/** Body radius for the true-length Waker band. */
const WAKER_R = WORM.R_TRUNK;
const SIZE = 176;
const NORTH_FONT = '600 11px "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
const FOOT_MPP = 4;
const RIDE_MPP = 9;
const PLAY_MODES = new Set(['foot', 'riding', 'mounting']);
/** Detail tile: pixels per side, metres per pixel, feather width. */
const TILE = 400;
const TILE_MPP = 4;
const FEATHER = 28;
/** Ask for a new tile when the player is this far from the tile centre, metres. */
const RECENTRE_FOOT = 380;
const RECENTRE_RIDE = 220;

/**
 * @typedef {Object} MapCore  what the map system shares with the minimap
 * @property {HTMLCanvasElement} sheet   chart sheet (relief at `margin`, `relief` px square)
 * @property {number} margin
 * @property {number} relief
 * @property {number} half               charted half size, metres
 * @property {HTMLCanvasElement} fogCanvas  veil (alpha = fog)
 * @property {boolean} fogStale          the fog canvas needs `rebuildFog()`
 * @property {boolean} veilAny           some ground is still unseen
 * @property {() => void} rebuildFog
 * @property {(pitch: number, scale?: number) => CanvasPattern} makeHatchPattern
 * @property {() => {x: number, z: number}} playerXZ   player (or saddle) position
 * @property {() => number} playerRot    player arrow rotation on a north-up chart
 * @property {() => boolean} riding      the player is on the Waker
 * @property {(w: any) => number} wakerRot
 * @property {(x: number, z: number) => number} fogAt  0..255
 * @property {typeof import('./map.js').glyphs} glyphs  shared marker painters
 * @property {() => Array<{type: string, x: number, z: number}>} [landmarks]  every charted landmark
 * @property {{ ready: boolean,
 *   request: (opts: import('./map-survey.js').TileOpts, cb: (c: HTMLCanvasElement) => void) => ({cancelled: boolean}|null),
 *   renderSync: (opts: import('./map-survey.js').TileOpts) => HTMLCanvasElement }} tiles
 */

/**
 * @param {import('../main.js').Ctx} ctx
 * @param {MapCore} core
 * @returns {{ update: (dt: number, t: number) => void, dispose: () => void, finishDetail: () => void }}
 */
export function createMinimap(ctx, core) {
  const { state, settings, events } = ctx;
  const { glyphs } = core;
  const slot = document.getElementById('hud-minimap') ?? document.getElementById('minimap-slot');
  const el = document.createElement('div');
  el.className = slot ? 'sw-minimap sw-minimap--slotted' : 'sw-minimap';
  const canvas = document.createElement('canvas');
  canvas.className = 'sw-minimap__canvas';
  el.appendChild(canvas);
  (slot ?? document.body).appendChild(el);
  const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  // Resolve the north letter's font now, at boot: the first use of a font list costs
  // 5-15 ms, which must not land in the first frame of play.
  g.font = NORTH_FONT;
  g.measureText('N');
  const scratch = document.createElement('canvas');
  const sg = /** @type {CanvasRenderingContext2D} */ (scratch.getContext('2d'));

  // Size: the slot's, measured lazily (it may be hidden when systems are created).
  let size = 0;
  let dpr = 1;
  let r = 0;
  /** @type {CanvasGradient|null} */
  let vignette = null;
  /** @type {CanvasPattern|null} */
  let hatch = null;
  let measured = false;
  const ro = slot && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => (measured = false)) : null;
  ro?.observe(slot);

  /** @returns {boolean} there is room to draw */
  function measure() {
    if (measured && size > 0) return true;
    const want = slot ? Math.floor(Math.min(slot.clientWidth, slot.clientHeight)) : SIZE;
    const d = Math.min(2, window.devicePixelRatio || 1);
    measured = !!ro || !slot;
    if (!(want > 0)) {
      measured = false;
      return false;
    }
    if (want === size && d === dpr) return true;
    size = want;
    dpr = d;
    if (!slot) {
      el.style.width = `${size}px`;
      el.style.height = `${size}px`;
    }
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    scratch.width = canvas.width;
    scratch.height = canvas.height;
    r = size / 2;
    vignette = g.createRadialGradient(r, r, r * 0.55, r, r, r);
    vignette.addColorStop(0, 'rgba(40, 26, 12, 0)');
    vignette.addColorStop(0.8, 'rgba(40, 26, 12, 0.12)');
    vignette.addColorStop(1, 'rgba(30, 18, 8, 0.42)');
    hatch = core.makeHatchPattern(Math.round(5 * dpr), dpr);
    return true;
  }

  let mpp = FOOT_MPP;
  let timer = 0;
  let shown = null;
  let photo = false;
  const offPhoto = events.on('ui:photo', (e) => {
    photo = !!e?.on;
  });

  // Detail tile (from the survey workers).
  /** @type {HTMLCanvasElement|null} */
  let tile = null;
  let tileX = 0;
  let tileZ = 0;
  /** @type {{cancelled: boolean}|null} */
  let pending = null;
  let pendX = 0;
  let pendZ = 0;

  /** Tile options centred on a world point (snapped to the tile pixel grid). */
  function tileOpts(x, z) {
    const cxs = Math.round(x / TILE_MPP) * TILE_MPP;
    const czs = Math.round(z / TILE_MPP) * TILE_MPP;
    return { x0: cxs - (TILE / 2) * TILE_MPP, z0: czs - (TILE / 2) * TILE_MPP, mpp: TILE_MPP, n: TILE, fine: true, stride: 1, feather: FEATHER, hach: { pitch: 2.8, maxLen: 5, dhPx: 4 }, cx: cxs, cz: czs };
  }

  function requestDetail(x, z) {
    const o = tileOpts(x, z);
    pendX = o.cx;
    pendZ = o.cz;
    pending = core.tiles.request(o, (c) => {
      tile = c;
      tileX = pendX;
      tileZ = pendZ;
      pending = null;
      timer = 0;
    });
  }

  const sheetPerMetre = () => core.relief / (2 * core.half);

  function draw() {
    const p = core.playerXZ();
    const yaw = ctx.systems.camera?.yaw ?? state.player.yaw;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const spm = sheetPerMetre();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size, size);
    g.save();
    g.beginPath();
    g.arc(r, r, r, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#D6C6A2';
    g.fillRect(0, 0, size, size);

    // Chart, rotated so the view direction is up.
    const s = 1 / mpp / spm;
    const u = core.margin + ((p.x + core.half) / (2 * core.half)) * core.relief;
    const v = core.margin + ((p.z + core.half) / (2 * core.half)) * core.relief;
    const toSheet = () => {
      g.translate(r, r);
      g.rotate(yaw);
      g.scale(s, s);
      g.translate(-u, -v);
    };
    toSheet();
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(core.sheet, 0, 0);
    if (tile) {
      const span = TILE * TILE_MPP * spm;
      const tu = core.margin + ((tileX + core.half) / (2 * core.half)) * core.relief;
      const tv = core.margin + ((tileZ + core.half) / (2 * core.half)) * core.relief;
      g.drawImage(tile, tu - span / 2, tv - span / 2, span, span);
    }
    if (core.fogStale) core.rebuildFog();
    if (core.veilAny) {
      g.drawImage(core.fogCanvas, core.margin, core.margin, core.relief, core.relief);
      // Hatching at a constant screen pitch, masked by the veil.
      sg.setTransform(dpr, 0, 0, dpr, 0, 0);
      sg.globalCompositeOperation = 'source-over';
      sg.clearRect(0, 0, size, size);
      sg.translate(r, r);
      sg.rotate(yaw);
      sg.scale(s, s);
      sg.translate(-u, -v);
      sg.drawImage(core.fogCanvas, core.margin, core.margin, core.relief, core.relief);
      sg.setTransform(1, 0, 0, 1, 0, 0);
      sg.globalCompositeOperation = 'source-in';
      if (hatch) {
        sg.fillStyle = hatch;
        sg.fillRect(0, 0, scratch.width, scratch.height);
      }
      sg.globalCompositeOperation = 'source-over';
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(scratch, 0, 0);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Landmarks that have been seen.
    const lm = core.landmarks ? core.landmarks() : ctx.systems.scatter?.landmarks ?? [];
    if (lm.length) {
      for (let i = 0; i < lm.length; i++) {
        const l = lm[i];
        const dx = (l.x - p.x) / mpp;
        const dz = (l.z - p.z) / mpp;
        if (dx * dx + dz * dz > (r - 6) * (r - 6) || core.fogAt(l.x, l.z) < 128) continue;
        glyphs.landmark(g, r + dx * cos - dz * sin, r + dx * sin + dz * cos, l.type, 0.75);
      }
    }

    // First Camp.
    {
      const dx = -p.x / mpp;
      const dz = -p.z / mpp;
      if (dx * dx + dz * dz < (r - 8) * (r - 8)) glyphs.camp(g, r + dx * cos - dz * sin, r + dx * sin + dz * cos, 0.7);
    }

    // Beacons: inside the disc as glyphs, beyond it pinned to the rim.
    const beacons = state.objectives?.beacons ?? [];
    for (let i = 0; i < beacons.length; i++) {
      const b = beacons[i];
      if (!b.known && !b.lit) continue;
      const dx = (b.x - p.x) / mpp;
      const dz = (b.z - p.z) / mpp;
      let sx = dx * cos - dz * sin;
      let sy = dx * sin + dz * cos;
      const d = Math.sqrt(sx * sx + sy * sy);
      const pinned = d > r - 13;
      if (pinned) {
        sx *= (r - 13) / d;
        sy *= (r - 13) / d;
        g.globalAlpha = 0.85;
      }
      glyphs.beacon(g, r + sx, r + sy, !!b.lit, pinned ? 4 : 5.5);
      g.globalAlpha = 1;
    }

    // The Waker (not while riding it: the rider mark stands for both).
    const w = state.worm;
    const onWorm = core.riding() && w.present;
    const spine = ctx.systems?.worm?.spine;
    if (w.present && spine) {
      const toPx = (x, z, out) => {
        const dx = (x - p.x) / mpp;
        const dz = (z - p.z) / mpp;
        out[0] = r + dx * cos - dz * sin;
        out[1] = r + dx * sin + dz * cos;
        return out;
      };
      glyphs.wakerBody?.(g, spine, toPx, (2 * WAKER_R) / mpp);
    }
    if (w.present && !onWorm) {
      const dx = (w.position.x - p.x) / mpp;
      const dz = (w.position.z - p.z) / mpp;
      if (dx * dx + dz * dz < (r - 6) * (r - 6)) glyphs.waker(g, r + dx * cos - dz * sin, r + dx * sin + dz * cos, core.wakerRot(w) + yaw);
    }

    (onWorm ? glyphs.rider : glyphs.player)(g, r, r, core.playerRot() + yaw, 13);

    if (vignette) {
      g.fillStyle = vignette;
      g.fillRect(0, 0, size, size);
    }
    g.restore();

    // North tick riding the rim.
    const nx = r + sin * (r - 10);
    const ny = r - cos * (r - 10);
    g.save();
    g.translate(nx, ny);
    g.rotate(yaw);
    g.fillStyle = '#9E1F22';
    g.beginPath();
    g.moveTo(0, -9);
    g.lineTo(4, -3);
    g.lineTo(-4, -3);
    g.closePath();
    g.fill();
    g.font = NORTH_FONT;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(238, 227, 201, 0.9)';
    g.strokeText('N', 0, 4);
    g.fillStyle = '#3E2A18';
    g.fillText('N', 0, 4);
    g.restore();
  }

  return {
    /** @param {number} dt @param {number} _t */
    update(dt, _t) {
      const visible = !!settings.get('minimap') && PLAY_MODES.has(state.mode) && !photo;
      if (visible !== shown) {
        shown = visible;
        el.style.display = visible ? '' : 'none';
        measured = false;
        timer = 0;
      }
      if (!visible) return;
      if (core.tiles.ready) {
        const p = core.playerXZ();
        const lim = state.mode === 'riding' ? RECENTRE_RIDE : RECENTRE_FOOT;
        const far = !tile || Math.abs(p.x - tileX) > lim || Math.abs(p.z - tileZ) > lim;
        if (far && (!pending || pending.cancelled)) requestDetail(p.x, p.z);
      }
      const target = state.mode === 'riding' ? RIDE_MPP : FOOT_MPP;
      mpp += (target - mpp) * (1 - Math.exp(-dt * 3));
      timer -= dt;
      if (timer > 0) return;
      timer = 0.05;
      if (measure()) draw();
    },
    /** Render the detail tile around the player synchronously (debug and captures). */
    finishDetail() {
      const p = core.playerXZ();
      const o = tileOpts(p.x, p.z);
      if (pending) pending.cancelled = true;
      pending = null;
      tile = core.tiles.renderSync(o);
      tileX = o.cx;
      tileZ = o.cz;
      timer = 0;
    },
    dispose() {
      offPhoto();
      ro?.disconnect();
      if (pending) pending.cancelled = true;
      el.remove();
    },
  };
}
