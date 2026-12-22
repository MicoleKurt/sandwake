/**
 * Keyboard and pointer-lock mouse input (PLAN 6.2 `ctx.input`).
 *
 * Codes are KeyboardEvent.code values ('KeyW', 'Space', 'ShiftLeft', ...) plus 'Mouse0',
 * 'Mouse1', 'Mouse2' for mouse buttons. `pressed`/`released` are true for exactly one frame:
 * the input system runs first in the frame, so every later system sees the same edges.
 * @module core/input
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
 * @property {(dt: number, t: number) => void} update
 * @property {() => void} dispose
 */

const GAME_KEYS = new Set(['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/**
 * @param {import('../main.js').Ctx} ctx
 * @returns {Input}
 */
export function createInputSystem(ctx) {
  const canvas = ctx.renderer.domElement;
  /** @type {Map<string, number>} code -> time (s) it went down */
  const downAt = new Map();
  let pressedNow = new Set();
  let releasedNow = new Set();
  let pressedNext = new Set();
  let releasedNext = new Set();
  let accDx = 0;
  let accDy = 0;
  let now = 0;

  const look = { dx: 0, dy: 0 };
  const move = { x: 0, y: 0 };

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
    // Guard against the occasional huge spike some browsers emit on lock changes.
    if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
    accDx += e.movementX;
    accDy += e.movementY;
  }

  function onLockChange() {
    api.locked = document.pointerLockElement === canvas;
  }

  function onBlur() {
    for (const code of [...downAt.keys()]) release(code);
  }

  function onContextMenu(e) {
    if (api.locked) e.preventDefault();
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('blur', onBlur);
  window.addEventListener('contextmenu', onContextMenu);
  document.addEventListener('pointerlockchange', onLockChange);

  const api = {
    down: (code) => downAt.has(code),
    pressed: (code) => pressedNow.has(code),
    released: (code) => releasedNow.has(code),
    held: (code) => {
      const t0 = downAt.get(code);
      return t0 === undefined ? 0 : now - t0;
    },
    look,
    move,
    walk: false,
    locked: false,
    requestLock() {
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
    },
    exitLock() {
      if (document.pointerLockElement === canvas) document.exitPointerLock();
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      now = t;
      // Swap edge sets so this frame sees events gathered since the previous frame.
      const p = pressedNow;
      pressedNow = pressedNext;
      pressedNext = p;
      pressedNext.clear();
      const r = releasedNow;
      releasedNow = releasedNext;
      releasedNext = r;
      releasedNext.clear();
      // v2-play: C walks or jogs (on foot only: the map reads C itself while it is open).
      if (pressedNow.has('KeyC') && ctx.state?.mode === 'foot') api.walk = !api.walk;
      look.dx = accDx;
      look.dy = accDy;
      accDx = 0;
      accDy = 0;
      const right = (downAt.has('KeyD') || downAt.has('ArrowRight') ? 1 : 0) - (downAt.has('KeyA') || downAt.has('ArrowLeft') ? 1 : 0);
      const fwd = (downAt.has('KeyW') || downAt.has('ArrowUp') ? 1 : 0) - (downAt.has('KeyS') || downAt.has('ArrowDown') ? 1 : 0);
      const len = Math.hypot(right, fwd);
      move.x = len > 1 ? right / len : right;
      move.y = len > 1 ? fwd / len : fwd;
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
    },
  };
  return api;
}
