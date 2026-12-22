/**
 * Keyboard and pointer-lock mouse input (PLAN 6.2 `ctx.input`), plus touch (docs/specs/mobile.md 2.1).
 *
 * Codes are KeyboardEvent.code values ('KeyW', 'Space', 'ShiftLeft', ...) plus 'Mouse0',
 * 'Mouse1', 'Mouse2' for mouse buttons. `pressed`/`released` are true for exactly one frame:
 * the input system runs first in the frame, so every later system sees the same edges.
 *
 * Touch: on-screen controls feed the same state through `input.virtual` (virtual keys, an
 * analog stick, look deltas), so every system keeps reading input the way it always has.
 * `input.mode` is 'kbm' or 'touch'; it is decided when the game asks for the pointer lock
 * (Begin, Continue, Resume, closing the chart) from the last real gesture. In touch mode the
 * lock is virtual: no Pointer Lock API call is ever made. On a PC with keyboard and mouse the
 * mode is always 'kbm' and this module behaves exactly as it did before touch existed.
 * @module core/input
 */
import { device, tuneForDevice } from './device.js';
import { createTouchRuntime } from '../touch/index.js';

/**
 * @typedef {Object} VirtualInput
 * @property {(code: string) => void} press     same as a real key going down
 * @property {(code: string) => void} release   same as a real key going up
 * @property {(code: string) => void} tap       down now, up at the start of the second update: `pressed` for exactly one frame
 * @property {(x: number, y: number, active: boolean) => void} setStick  analog move, each axis -1..1, length <= 1
 * @property {(dx: number, dy: number) => void} addLook  add to the look, in mouse-pixel units
 * @property {() => void} releaseAll  release every virtual key and zero the stick
 */

/**
 * @typedef {Object} Input
 * @property {(code: string) => boolean} down      key or button currently held
 * @property {(code: string) => boolean} pressed   went down this frame
 * @property {(code: string) => boolean} released  went up this frame
 * @property {(code: string) => number} held      seconds held so far (0 when up)
 * @property {{dx: number, dy: number}} look        mouse movement this frame, pixels (pointer lock only)
 * @property {{x: number, y: number}} move          WASD/arrows: x right, y forward, length <= 1
 * @property {boolean} walk                         walk instead of jogging (C toggles it on foot)
 * @property {boolean} locked                       pointer lock active
 * @property {() => Promise<boolean>} requestLock    ask for pointer lock (call from a user gesture);
 *   resolves true once the canvas holds the lock, false if the browser refuses (for example
 *   a re-lock shortly after an Esc exit). Never rejects.
 * @property {() => void} exitLock
 * @property {'kbm'|'touch'} mode                   read-only; emits `input:mode { mode }` when it changes
 * @property {VirtualInput} virtual                 what the on-screen controls drive
 * @property {(dt: number, t: number) => void} update
 * @property {() => void} dispose
 */

const GAME_KEYS = new Set(['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/** Stick deflection beyond which `down()` answers for the matching W, A, S or D. */
const AXIS_THRESHOLD = 0.3;

/**
 * Key and stick state with frame edges, free of the DOM (unit tested in Node).
 * `update(t)` starts a frame: it swaps the edge sets, ends finished taps and computes `move`.
 */
export function createKeyState() {
  /** @type {Map<string, number>} code -> time (s) it went down */
  const downAt = new Map();
  let pressedNow = new Set();
  let releasedNow = new Set();
  let pressedNext = new Set();
  let releasedNext = new Set();
  /** Virtual keys held by the on-screen controls. @type {Set<string>} */
  const virtualDown = new Set();
  /** Taps waiting to end: code -> updates left. @type {Map<string, number>} */
  const taps = new Map();
  let now = 0;
  const move = { x: 0, y: 0 };
  const stick = { x: 0, y: 0, active: false };

  function press(code) {
    if (downAt.has(code)) return;
    downAt.set(code, now);
    pressedNext.add(code);
  }

  function release(code) {
    if (!downAt.has(code)) return;
    downAt.delete(code);
    releasedNext.add(code);
  }

  /** @param {string} code */
  function axisDown(code) {
    if (!stick.active) return false;
    if (code === 'KeyD') return stick.x > AXIS_THRESHOLD;
    if (code === 'KeyA') return stick.x < -AXIS_THRESHOLD;
    if (code === 'KeyW') return stick.y > AXIS_THRESHOLD;
    if (code === 'KeyS') return stick.y < -AXIS_THRESHOLD;
    return false;
  }

  const virtual = {
    press(code) {
      virtualDown.add(code);
      press(code);
    },
    release(code) {
      if (!virtualDown.delete(code)) return;
      taps.delete(code);
      release(code);
    },
    tap(code) {
      virtualDown.add(code);
      press(code);
      taps.set(code, 2);
    },
    setStick(x, y, active) {
      if (!active) {
        stick.x = 0;
        stick.y = 0;
        stick.active = false;
        return;
      }
      const len = Math.hypot(x, y);
      stick.x = len > 1 ? x / len : x;
      stick.y = len > 1 ? y / len : y;
      stick.active = true;
    },
    releaseAll() {
      for (const code of [...virtualDown]) virtual.release(code);
      taps.clear();
      virtual.setStick(0, 0, false);
    },
  };

  return {
    press,
    release,
    virtual,
    move,
    stick,
    down: (code) => downAt.has(code) || axisDown(code),
    pressed: (code) => pressedNow.has(code),
    released: (code) => releasedNow.has(code),
    held: (code) => {
      const t0 = downAt.get(code);
      return t0 === undefined ? 0 : now - t0;
    },
    /** Codes currently down (real and virtual). */
    keys: () => [...downAt.keys()],
    /** Virtual codes currently down. */
    virtualKeys: () => [...virtualDown],
    /** Release every key, real or virtual (window blur). */
    releaseEverything() {
      for (const code of [...downAt.keys()]) release(code);
      virtualDown.clear();
      taps.clear();
      virtual.setStick(0, 0, false);
    },
    /** @param {number} t seconds */
    update(t) {
      now = t;
      // A tap ends at the start of the second update after it: `pressed` for one frame.
      if (taps.size) {
        for (const [code, left] of [...taps]) {
          if (left <= 1) {
            taps.delete(code);
            virtualDown.delete(code);
            release(code);
          } else taps.set(code, left - 1);
        }
      }
      // Swap edge sets so this frame sees events gathered since the previous frame.
      const p = pressedNow;
      pressedNow = pressedNext;
      pressedNext = p;
      pressedNext.clear();
      const r = releasedNow;
      releasedNow = releasedNext;
      releasedNext = r;
      releasedNext.clear();
      const right = (downAt.has('KeyD') || downAt.has('ArrowRight') ? 1 : 0) - (downAt.has('KeyA') || downAt.has('ArrowLeft') ? 1 : 0);
      const fwd = (downAt.has('KeyW') || downAt.has('ArrowUp') ? 1 : 0) - (downAt.has('KeyS') || downAt.has('ArrowDown') ? 1 : 0);
      const len = Math.hypot(right, fwd);
      move.x = len > 1 ? right / len : right;
      move.y = len > 1 ? fwd / len : fwd;
      if (stick.active) {
        // Keyboard plus stick, clamped to length 1 (the consumers read the values as analog).
        const sx = move.x + stick.x;
        const sy = move.y + stick.y;
        const sl = Math.hypot(sx, sy);
        move.x = sl > 1 ? sx / sl : sx;
        move.y = sl > 1 ? sy / sl : sy;
      }
    },
  };
}

/**
 * Which input mode a lock request should use (spec 2.1 "Which mode").
 * A touch screen without pointer lock (iPhone, iPad) is always touch: a keyboard or a trackpad
 * there could neither lock the pointer nor resume from pause.
 * @param {{ touchFlag: boolean|null, lastGesture: string, touchFirst: boolean, touch?: boolean, canLock?: boolean }} s
 * @returns {'kbm'|'touch'}
 */
export function decideInputMode(s) {
  if (s.touchFlag === false) return 'kbm';
  if (s.touchFlag === true) return 'touch';
  if (s.canLock === false && s.touch) return 'touch';
  if (s.lastGesture === 'touch') return 'touch';
  if (s.lastGesture === 'pen' && s.touchFirst) return 'touch';
  if (!s.lastGesture && s.touchFirst) return 'touch';
  return 'kbm';
}

/**
 * @param {import('../main.js').Ctx} ctx
 * @returns {Input}
 */
export function createInputSystem(ctx) {
  const canvas = ctx.renderer.domElement;
  const keys = createKeyState();
  const { press, release } = keys;
  let accDx = 0;
  let accDy = 0;

  const look = { dx: 0, dy: 0 };
  const move = keys.move;

  // ---- Device profile and input mode (touch) ---------------------------------------------
  /** @type {any} */ (ctx).device = device;
  const tierGuess = device.tier;
  device.probe(ctx.renderer);
  if (device.mobile && (device.tier !== tierGuess || device.force.size > 0)) {
    // The GPU is known now: the tier (and with it the low-tier clamps and the pixel budget)
    // may differ from the first guess the quality preset was tuned with.
    tuneForDevice(ctx.quality);
    ctx.events.emit('quality:change', ctx.quality);
  }
  const touchFlag = device.flags.touch;
  /** @type {'kbm'|'touch'} */
  let mode = 'kbm';
  /** Last trusted gesture: a pointer type ('mouse', 'touch', 'pen'), 'key', or '' for none yet. */
  let lastGesture = '';
  /** @type {ReturnType<typeof createTouchRuntime>|null} */
  let touch = null;

  /** Read once, before the shim below hides the method. */
  const canLock = typeof canvas.requestPointerLock === 'function';
  const wantMode = () => decideInputMode({ touchFlag, lastGesture, touchFirst: device.touchFirst, touch: device.touch, canLock });

  /** @param {'kbm'|'touch'} m */
  function setMode(m) {
    if (m === 'touch' && !touch) m = 'kbm'; // no touch runtime (no touch screen): never
    if (m === mode) return;
    mode = m;
    if (m === 'touch') document.documentElement.setAttribute('data-touch', '1');
    else {
      document.documentElement.removeAttribute('data-touch');
      keys.virtual.releaseAll();
      touch?.dropPointers();
      api.locked = document.pointerLockElement === canvas;
    }
    ctx.events.emit('input:mode', { mode });
  }

  function onGesturePointer(e) {
    if (e.isTrusted) lastGesture = e.pointerType || 'mouse';
  }
  function onGestureKey(e) {
    if (e.isTrusted) lastGesture = 'key';
  }

  function onKeyDown(e) {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (GAME_KEYS.has(e.code) && api.locked) e.preventDefault();
    if (e.repeat) return;
    press(e.code);
  }

  function onKeyUp(e) {
    release(e.code);
  }

  function onMouseDown(e) {
    press(`Mouse${e.button}`);
  }

  function onMouseUp(e) {
    release(`Mouse${e.button}`);
  }

  function onMouseMove(e) {
    if (!api.locked) return;
    // Touch mode: browsers send compatibility mouse events after a tap; they must not turn the camera.
    if (mode === 'touch') return;
    // Guard against the occasional huge spike some browsers emit on lock changes.
    if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
    accDx += e.movementX;
    accDy += e.movementY;
  }

  function onLockChange() {
    if (mode === 'touch') return; // the lock is virtual in touch mode
    api.locked = document.pointerLockElement === canvas;
  }

  function onBlur() {
    keys.releaseEverything();
    touch?.dropPointers();
  }

  function onContextMenu(e) {
    if (api.locked) e.preventDefault();
    else if (mode === 'touch' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault(); // long-press menu
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('blur', onBlur);
  window.addEventListener('contextmenu', onContextMenu);
  document.addEventListener('pointerlockchange', onLockChange);
  window.addEventListener('pointerdown', onGesturePointer, true);
  window.addEventListener('keydown', onGestureKey, true);

  /** The pointer-lock request of keyboard-and-mouse play (unchanged). @returns {Promise<boolean>} */
  function requestNativeLock() {
    if (document.pointerLockElement === canvas) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      let timer = 0;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        document.removeEventListener('pointerlockchange', onChange);
        document.removeEventListener('pointerlockerror', onError);
        resolve(ok);
      };
      const onChange = () => {
        if (document.pointerLockElement === canvas) finish(true);
      };
      const onError = () => finish(false);
      document.addEventListener('pointerlockchange', onChange);
      document.addEventListener('pointerlockerror', onError);
      timer = setTimeout(() => finish(document.pointerLockElement === canvas), 2000);
      try {
        const p = canvas.requestPointerLock();
        if (p && typeof p.catch === 'function') p.catch(() => finish(false));
      } catch {
        // Pointer lock unavailable (e.g. iframe sandbox): mouse look simply stays off.
        finish(false);
      }
    });
  }

  const virtual = {
    press: keys.virtual.press,
    release: keys.virtual.release,
    tap: keys.virtual.tap,
    setStick: keys.virtual.setStick,
    /** @param {number} dx @param {number} dy mouse-pixel units */
    addLook(dx, dy) {
      accDx += dx;
      accDy += dy;
    },
    releaseAll: keys.virtual.releaseAll,
  };

  const api = {
    down: keys.down,
    pressed: keys.pressed,
    released: keys.released,
    held: keys.held,
    look,
    move,
    walk: false,
    locked: false,
    get mode() {
      return mode;
    },
    virtual,
    requestLock() {
      setMode(wantMode());
      if (mode === 'touch') {
        // Virtual lock: never touch the Pointer Lock API (on Android it exists, and a later
        // pointerlockchange would read as "pause").
        api.locked = true;
        touch?.enterPlay();
        return Promise.resolve(true);
      }
      return requestNativeLock();
    },
    exitLock() {
      if (mode === 'touch') {
        api.locked = false;
        return;
      }
      if (document.pointerLockElement === canvas) document.exitPointerLock();
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      // Touch first, so its keys, stick and look are folded in before any system reads them.
      if (touch) touch.update(dt, t);
      keys.update(t);
      // v2-play: C walks or jogs (on foot only: the map reads C itself while it is open).
      if (keys.pressed('KeyC') && ctx.state?.mode === 'foot') api.walk = !api.walk;
      look.dx = accDx;
      look.dy = accDy;
      accDx = 0;
      accDy = 0;
    },
    dispose() {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('pointerlockchange', onLockChange);
      window.removeEventListener('pointerdown', onGesturePointer, true);
      window.removeEventListener('keydown', onGestureKey, true);
      if (touch) {
        touch.dispose();
        delete (/** @type {any} */ (canvas).requestPointerLock); // the shim: back to the prototype's method
        document.documentElement.removeAttribute('data-touch');
      }
    },
  };

  // ---- Touch runtime: only where there is a touch screen, or with ?touch=1 ------------------
  if ((device.touch || touchFlag === true) && touchFlag !== false) {
    touch = createTouchRuntime(ctx, /** @type {any} */ (api), {
      state: () => ({ mode, stick: { x: keys.stick.x, y: keys.stick.y, active: keys.stick.active }, held: keys.virtualKeys() }),
      setMode,
    });
    // The pointer-lock shim: menus.js calls canvas.requestPointerLock() itself on Resume and
    // treats "not a function" as success. While the next lock would be a touch one the page
    // sees no such method, so the native call is never reached from a tap.
    const nativeLock = typeof canvas.requestPointerLock === 'function' ? canvas.requestPointerLock.bind(canvas) : undefined;
    try {
      Object.defineProperty(canvas, 'requestPointerLock', {
        configurable: true,
        get: () => (wantMode() === 'touch' ? undefined : nativeLock),
      });
    } catch {
      /* a canvas that refuses the property: the Resume button then needs a second tap at worst */
    }
  }

  if (ctx.debug) {
    /** `?debug=1`: the device profile and capability report (spec 1.5, 7.1). */
    /** @type {any} */ (ctx.debug).device = {
      profile: device,
      report: () => device.report(ctx.renderer, ctx.scene),
      /** Force a renderer fallback flag: rewrites `?caps=` and reloads. */
      force(flag, on = true) {
        const url = new URL(window.location.href);
        const set = new Set((url.searchParams.get('caps') || '').split(',').filter(Boolean));
        if (on) set.add(flag);
        else set.delete(flag);
        if (set.size) url.searchParams.set('caps', [...set].join(','));
        else url.searchParams.delete('caps');
        window.location.href = url.toString();
      },
    };
  }

  return api;
}
