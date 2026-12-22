/**
 * Pure geometry of the on-screen controls (docs/specs/mobile.md 2.2, 2.3, 2.5, 5.3).
 * Everything is measured from the safe box (the viewport minus the safe-area insets), in
 * CSS px. `src/touch/controls.js` positions the DOM from this; `src/ui/mobile.css` places the
 * HUD to the same numbers; `tests/touch-controls.test.js` checks that nothing collides.
 * @module touch/layout
 */

/** @typedef {{ top: number, right: number, bottom: number, left: number }} Insets */
/** @typedef {{ x: number, y: number, w: number, h: number }} Rect */
/** @typedef {{ x: number, y: number, r: number, d: number, hit: number }} Disc centre, drawn radius, drawn diameter, hit radius */

/** Throw radius and knob diameter at u = 1. */
export const STICK_R = 56;
export const STICK_KNOB = 52;

/**
 * Action buttons: drawn diameter and offset of the centre from P, the bottom-right corner
 * of the safe box, both multiplied by `u`.
 */
export const ACTION_BUTTONS = Object.freeze({
  jump: Object.freeze({ d: 68, ox: -62, oy: -58 }),
  breach: Object.freeze({ d: 68, ox: -62, oy: -58 }),
  horn: Object.freeze({ d: 60, ox: -146, oy: -50 }),
  surge: Object.freeze({ d: 60, ox: -146, oy: -50 }),
  use: Object.freeze({ d: 60, ox: -70, oy: -142 }),
  roar: Object.freeze({ d: 52, ox: -154, oy: -124 }), // under the ride prompt of an upright tablet
  view: Object.freeze({ d: 48, ox: -36, oy: -214 }),
});

/** Which buttons show in which game mode (spec 2.5 "Controls by state"). */
export const BUTTONS_BY_MODE = Object.freeze({
  foot: Object.freeze(['jump', 'horn', 'use', 'pause', 'photo', 'map']),
  mounting: Object.freeze(['view', 'pause']),
  riding: Object.freeze(['breach', 'surge', 'roar', 'use', 'view', 'pause', 'photo', 'map']),
});

/** Whether the move stick works in a mode. */
export const STICK_MODES = Object.freeze(['foot', 'riding']);

/** Size unit: 1 on phones, 1.15 on tablets. @param {string} screen */
export const unitFor = (screen) => (screen === 'tablet' ? 1.15 : 1);

/** Minimap edge on touch screens (it is also the Map control). @param {string} screen */
export const minimapSize = (screen) => (screen === 'tablet' ? 148 : 96);

/**
 * Every control rectangle and the HUD keep-out rectangles for a viewport.
 * @param {number} w viewport width @param {number} h viewport height
 * @param {Partial<Insets>} [safe] safe-area insets
 * @param {string} [screen] 'phone' | 'tablet' | 'desktop'
 */
export function layoutControls(w, h, safe = {}, screen = 'phone') {
  const st = safe.top || 0;
  const sr = safe.right || 0;
  const sb = safe.bottom || 0;
  const sl = safe.left || 0;
  const u = unitFor(screen);
  const R = STICK_R * u;
  const box = { x0: sl, y0: st, x1: w - sr, y1: h - sb };
  const P = { x: box.x1, y: box.y1 };

  /** @type {Record<string, Disc>} */
  const buttons = {};
  for (const id of Object.keys(ACTION_BUTTONS)) {
    const b = ACTION_BUTTONS[id];
    const d = b.d * u;
    buttons[id] = { x: P.x + b.ox * u, y: P.y + b.oy * u, r: d / 2, d, hit: Math.max(24, d / 2 + 6) };
  }
  // Pause and Photo: fixed 44 px in the top-left corner of the safe box.
  buttons.pause = { x: sl + 34, y: st + 34, r: 22, d: 44, hit: 26 };
  buttons.photo = { x: sl + 86, y: st + 34, r: 22, d: 44, hit: 26 };

  // The Map control: the minimap itself, 10 px inside the top-right corner of the safe box.
  const ms = minimapSize(screen);
  const map = { x: box.x1 - 10 - ms, y: st + 10, w: ms, h: ms };
  // With the minimap setting off: a 48 px button in the same corner.
  buttons.map = { x: box.x1 - 10 - 24, y: st + 10 + 24, r: 24, d: 48, hit: 30 };

  const zone = { x: 0, y: 0.3 * h, w: 0.42 * w, h: 0.7 * h };
  const stick = {
    x: sl + 28 + R,
    y: h - sb - 24 - R,
    r: R,
    knob: STICK_KNOB * u,
    sprint: 1.4 * R,
    zone,
    // Where a floating origin may sit: the ring stays in the safe box and in the zone.
    origin: {
      x0: sl + R,
      x1: Math.max(sl + R, zone.w),
      y0: Math.max(st + R, zone.y),
      y1: h - sb - R,
    },
  };
  const lookZone = { x: zone.w, y: 0, w: w - zone.w, h };

  return { w, h, u, screen, box, P, stick, lookZone, buttons, map, hud: hudRects(w, h, { st, sr, sb, sl }, screen, stick, buttons) };
}

/**
 * Clamp a touch point to where the stick's floating origin may sit.
 * @param {ReturnType<typeof layoutControls>} L @param {number} x @param {number} y
 */
export function stickOrigin(L, x, y) {
  const o = L.stick.origin;
  return { x: Math.min(o.x1, Math.max(o.x0, x)), y: Math.min(o.y1, Math.max(o.y0, y)) };
}

/**
 * HUD rectangles as `src/ui/mobile.css` places them (spec 5.3): the keep-out areas the
 * controls must stay clear of. Tablets keep the desktop HUD layout plus the safe-area terms.
 * @returns {Record<string, Rect>}
 */
function hudRects(w, h, s, screen, stick, buttons) {
  const cw = Math.min(520, 0.44 * w);
  if (screen === 'tablet') {
    const m = Math.min(34, Math.max(16, 0.026 * h));
    return {
      compass: { x: (w - cw) / 2, y: s.st + m, w: cw, h: 52 },
      objective: { x: s.sl + m, y: s.st + 64, w: 190, h: 40 },
      toast: toastRect(w, s, 178, s.st + m + 58, 76),
      gauge: { x: w / 2 - 100, y: h - s.sb - m - 8 - 120, w: 200, h: 120 },
      stamina: { x: w / 2 - 20, y: h - s.sb - m - 28 - 40, w: 40, h: 40 },
      promptFoot: { x: w / 2 - 210, y: h - s.sb - m - 148 - 62, w: 420, h: 62 },
      promptRide: { x: w / 2 - 210, y: h - s.sb - m - 148 - 62, w: 420, h: 62 },
    };
  }
  // Free band for the prompt: between the stick's sprint ring and the left-most button.
  const bandL = stick.x + stick.sprint;
  const bandR = Math.min(buttons.roar.x - buttons.roar.r, buttons.horn.x - buttons.horn.r);
  const pw = Math.max(120, bandR - bandL - 24);
  const px = w / 2 - pw / 2;
  return {
    compass: { x: (w - cw) / 2, y: s.st + 12, w: cw, h: 52 },
    objective: { x: s.sl + 14, y: s.st + 64, w: w < 740 ? 124 : 170, h: 36 },
    toast: toastRect(w, s, 126, s.st + 74, 58),
    gauge: { x: w / 2 - 70, y: h - s.sb - 6 - 84, w: 140, h: 84 },
    stamina: { x: w / 2 - 18, y: h - s.sb - 58 - 36, w: 36, h: 36 },
    promptFoot: { x: px, y: h - s.sb - 14 - 30, w: pw, h: 30 },
    promptRide: { x: px, y: h - s.sb - 98 - 30, w: pw, h: 30 },
  };
}

function toastRect(w, s, side, top, height) {
  const tw = Math.max(160, w - 2 * (Math.max(s.sr, s.sl) + side));
  return { x: w / 2 - tw / 2, y: top, w: tw, h: height };
}

/** @param {Rect} a @param {Rect} b */
export const rectsOverlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Bounding square of a disc (drawn size). @param {{x: number, y: number, r: number}} d @returns {Rect} */
export const discRect = (d) => ({ x: d.x - d.r, y: d.y - d.r, w: 2 * d.r, h: 2 * d.r });

/** @param {{x: number, y: number, r: number}} a @param {{x: number, y: number, r: number}} b gap between two discs, px */
export const discGap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r;
