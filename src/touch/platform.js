/**
 * Running on a phone (docs/specs/mobile.md sections 3 and 4): fullscreen and the landscape
 * lock, the screen wake lock, pause when the page is hidden, sound that comes back on a
 * touch, the browser gestures that must not fire during play, the history guard for the back
 * gesture, the portrait guard, and a lost WebGL context.
 *
 * Every platform call is tried and its failure ignored: each of these is missing somewhere
 * (iPhone Safari has no element fullscreen and no orientation lock; desktop has no wake lock
 * need), and none of them is required to play.
 * @module touch/platform
 */
import { device } from '../core/device.js';
import { iconEl } from './icons.js';

const PLAY = new Set(['foot', 'mounting', 'riding']);
const LOST_KEY = 'sandwake.lost';
const LOST_RELOAD_KEY = 'sandwake.lostReload';
/** An automatic reload after a lost context is allowed at most this often (ms). */
export const RELOAD_GAP = 60000;
/** How long a visible page waits for its graphics context to come back (ms). */
export const LOST_WAIT = 4000;

/**
 * What to do about a lost graphics context (3.7). Pure.
 *
 * The world cannot simply go on when the context returns: textures that were drawn on the
 * graphics chip itself (rock, hide, props) are gone. So the page saves, waits until the
 * browser hands out contexts again, and loads afresh.
 * @param {{ hidden: boolean, restored: boolean, waited: number, loaded: boolean, sinceReload: number }} s
 *   `waited`: ms the page has been visible since the loss; `loaded`: the loading screen had
 *   finished; `sinceReload`: ms since the last automatic reload (Infinity for none)
 * @returns {'wait'|'reload'|'message'}
 */
export function lostStep({ hidden, restored, waited, loaded, sinceReload }) {
  if (hidden) return 'wait';
  if (!restored && waited < LOST_WAIT) return 'wait';
  // Lost while loading, or again soon after a reload: another try would only go round in circles.
  if (!loaded || sinceReload < RELOAD_GAP) return 'message';
  return 'reload';
}

/**
 * @param {import('../main.js').Ctx} ctx
 * @param {import('../core/input.js').Input} input
 * @param {{ dropPointers: () => void }} hooks
 */
export function createPlatform(ctx, input, hooks) {
  const { state, events } = ctx;
  const canvas = ctx.renderer.domElement;
  const ui = document.getElementById('ui') ?? document.body;
  const touchMode = () => input.mode === 'touch';
  const menus = () => ctx.systems.menus;
  /** @type {Array<() => void>} */
  const offs = [];
  /** @param {EventTarget} target @param {string} type @param {any} fn @param {any} [opts] */
  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    offs.push(() => target.removeEventListener(type, fn, opts));
  };

  function releaseAll() {
    hooks.dropPointers();
    input.virtual.releaseAll();
  }

  function pausePlay() {
    releaseAll();
    if (PLAY.has(state.mode)) menus()?.pause?.();
  }

  // ---- Fullscreen, orientation, wake lock (3.2, 3.3) -----------------------------------------
  /** @type {any} */
  let wake = null;
  let wakeBusy = false;
  let guarded = false;

  function requestWake() {
    const wl = /** @type {any} */ (navigator).wakeLock;
    if (!wl?.request || wake || wakeBusy || document.hidden) return;
    wakeBusy = true;
    Promise.resolve()
      .then(() => wl.request('screen'))
      .then((s) => {
        wake = s;
        s.addEventListener?.('release', () => {
          if (wake === s) wake = null;
        });
        // Asked for while play was already over: let it go again.
        if (!touchMode() || !(PLAY.has(state.mode) || state.mode === 'map')) releaseWake();
      })
      .catch(() => {})
      .finally(() => {
        wakeBusy = false;
      });
  }

  function releaseWake() {
    const s = wake;
    wake = null;
    try {
      s?.release?.().catch?.(() => {});
    } catch {
      /* already released */
    }
  }

  function lockLandscape() {
    try {
      /** @type {any} */ (screen).orientation?.lock?.('landscape')?.catch?.(() => {});
    } catch {
      /* not supported, or not allowed outside fullscreen */
    }
  }

  /** Called from `input.requestLock()` in touch mode, inside or just after the tap. */
  function enterPlay() {
    const doc = /** @type {any} */ (document);
    const root = /** @type {any} */ (document.documentElement);
    // Automated browsers (the test harness) keep their window as it is.
    const automated = /** @type {any} */ (navigator).webdriver === true;
    if (!device.standalone && !automated && !(doc.fullscreenElement || doc.webkitFullscreenElement)) {
      const req = root.requestFullscreen ?? root.webkitRequestFullscreen;
      if (typeof req === 'function') {
        try {
          const p = req.call(root, { navigationUI: 'hide' });
          if (p && typeof p.then === 'function') p.then(lockLandscape).catch(() => {});
          else lockLandscape();
        } catch {
          /* no fullscreen here (iPhone Safari): the page fills the browser's viewport */
        }
      }
    } else lockLandscape();
    requestWake();
    if (!guarded) {
      guarded = true;
      try {
        history.pushState({ sandwake: 1 }, '');
      } catch {
        guarded = false;
      }
    }
  }

  const onFullscreen = () => {
    const doc = /** @type {any} */ (document);
    if (!touchMode() || doc.fullscreenElement || doc.webkitFullscreenElement) return;
    if (PLAY.has(state.mode)) pausePlay(); // the player left fullscreen: stop the world
  };
  on(document, 'fullscreenchange', onFullscreen);
  on(document, 'webkitfullscreenchange', onFullscreen);

  // ---- History guard: the back gesture pauses instead of leaving (3.6) -------------------------
  on(window, 'popstate', () => {
    if (!touchMode() || !guarded) return;
    const push = () => {
      try {
        history.pushState({ sandwake: 1 }, '');
      } catch {
        guarded = false;
      }
    };
    if (ctx.systems.map?.isOpen) {
      ctx.systems.map.close();
      push();
    } else if (PLAY.has(state.mode)) {
      pausePlay();
      push();
    } else guarded = false; // paused or title: the entry is used up, the next back leaves
  });

  // ---- Sound on the first touch, and after an interruption (3.4) --------------------------------
  function resumeSound() {
    const ac = ctx.systems.audio?.ac;
    if (ac && ac.state !== 'running' && !document.hidden) {
      try {
        ac.resume()?.catch?.(() => {});
      } catch {
        /* the context is closed */
      }
    }
  }
  on(window, 'pointerup', resumeSound, true);
  on(window, 'touchend', resumeSound, true);
  on(window, 'click', resumeSound, true);

  // ---- Pause when hidden (3.5) ------------------------------------------------------------------
  on(document, 'visibilitychange', () => {
    if (document.hidden) {
      if (touchMode()) pausePlay();
    } else {
      if (touchMode() && (PLAY.has(state.mode) || state.mode === 'map')) requestWake();
      checkLost();
    }
  });
  on(window, 'pagehide', () => {
    if (touchMode()) pausePlay();
  });
  on(window, 'blur', () => {
    if (touchMode()) pausePlay();
  });
  offs.push(
    events.on('game:pause', releaseWake),
    events.on('input:mode', (p) => {
      if (p?.mode !== 'touch') releaseWake();
    })
  );

  // ---- Browser gestures (4.2) ---------------------------------------------------------------------
  const stop = (e) => {
    if (e.cancelable) e.preventDefault();
  };
  // Pull to refresh, the edge swipe (some iOS versions) and pinch on the play surfaces.
  on(canvas, 'touchstart', stop, { passive: false });
  on(canvas, 'touchmove', stop, { passive: false });
  // iOS ignores user-scalable=no: its own pinch events are refused here.
  on(document, 'gesturestart', stop, { passive: false });
  on(document, 'gesturechange', stop, { passive: false });
  /** Controls created later (`#touch`, the chart chrome) get the same touchmove guard. */
  function guardSurface(node) {
    on(node, 'touchmove', stop, { passive: false });
  }

  // ---- Portrait: landscape is the play orientation on phones (4.4) --------------------------------
  const rotate = document.createElement('div');
  rotate.id = 'touch-rotate';
  rotate.setAttribute('role', 'status');
  rotate.hidden = true;
  rotate.appendChild(iconEl('turn'));
  const rotateText = document.createElement('span');
  rotateText.style.whiteSpace = 'pre-line';
  rotateText.textContent = 'Turn your phone sideways to play.\nNot turning? Turn off rotation lock.';
  rotate.appendChild(rotateText);
  ui.appendChild(rotate);

  const title = document.getElementById('title');
  /** @type {HTMLElement|null} */
  let turnNote = null;
  /** @type {HTMLElement|null} */
  let lostNote = null;
  if (title) {
    turnNote = document.createElement('p');
    turnNote.className = 'touch-turn-note';
    turnNote.appendChild(iconEl('turn'));
    const s = document.createElement('span');
    s.style.whiteSpace = 'pre-line';
    s.textContent = 'Turn your phone sideways to play.\nNot turning? Turn off rotation lock.';
    turnNote.appendChild(s);
    title.appendChild(turnNote);
  }

  const portraitPhone = () => device.mobile && device.screen === 'phone' && device.viewport.orient === 'portrait';
  let rotateShown = false;

  function portraitGuard() {
    const portrait = portraitPhone();
    if (portrait && touchMode() && PLAY.has(state.mode)) {
      pausePlay();
      // The banner pulses once: the tap on Resume did work, the phone is the wrong way up.
      rotate.classList.remove('is-pulse');
      void rotate.offsetWidth;
      rotate.classList.add('is-pulse');
    }
    const show = portrait && (state.mode === 'paused' || state.mode === 'map' || PLAY.has(state.mode));
    if (show !== rotateShown) {
      rotateShown = show;
      rotate.hidden = !show;
    }
  }

  // ---- Near plane without reversed depth (7.2 row 4) -------------------------------------------------
  let nearDone = false;
  function nearPlane() {
    if (nearDone) return;
    nearDone = true;
    if ((device.mobile || device.force.has('noreversez')) && device.caps.reverseZ === false && ctx.camera.near < 0.5) {
      // Float depth without reversal loses precision far away: trade a little near clip for it.
      ctx.camera.near = 0.5;
      ctx.camera.updateProjectionMatrix();
    }
    // `nohdr`: draw straight to the canvas where the post system offers it (merged build).
    const post = ctx.systems.post;
    if (device.caps.halfFloatColor === false && post && 'bypass' in post) post.bypass = true;
  }

  // ---- Lost WebGL context (3.7) --------------------------------------------------------------------
  /** @type {null | { restored: boolean, seen: number, loaded: boolean }} seen: visible since, ms */
  let lost = null;
  let lostTimer = 0;

  function checkLost() {
    clearTimeout(lostTimer);
    if (!lost) return;
    if (document.hidden) {
      lost.seen = 0; // the wait starts when the player is back
      return;
    }
    if (!lost.seen) lost.seen = performance.now();
    let last = 0;
    let canCount = true;
    try {
      last = Number(sessionStorage.getItem(LOST_RELOAD_KEY)) || 0;
    } catch {
      canCount = false; // without the note a reload could loop: show the message instead
    }
    const waited = performance.now() - lost.seen;
    const step = lostStep({ hidden: false, restored: lost.restored, waited, loaded: lost.loaded && canCount, sinceReload: last ? Date.now() - last : Infinity });
    if (step === 'wait') {
      lostTimer = window.setTimeout(checkLost, Math.max(50, LOST_WAIT - waited));
      return;
    }
    lost = null;
    if (step === 'reload') {
      try {
        sessionStorage.setItem(LOST_KEY, String(Date.now()));
        sessionStorage.setItem(LOST_RELOAD_KEY, String(Date.now()));
        window.location.reload();
        return;
      } catch {
        /* storage is full or blocked: the message below has a Reload button */
      }
    }
    // The loading screen listens here and shows its usual message with the Reload button.
    document.getElementById('app')?.dispatchEvent(new Event('webglcontextlost'));
  }

  if (device.mobile) {
    // On the window, so it runs before the loading screen's own listener on #app.
    on(
      window,
      'webglcontextlost',
      (/** @type {any} */ e) => {
        if (e.target !== canvas) return;
        e.sandwakeWait = true;
        const load = /** @type {any} */ (window).__sandwakeLoad;
        lost = { restored: false, seen: 0, loaded: !load || load.state === 'done' };
        try {
          if (state.mode !== 'title') ctx.systems.save?.saveNow?.('pagehide');
        } catch {
          /* storage blocked: the reload still helps */
        }
        pausePlay();
        checkLost();
      },
      true
    );
    on(canvas, 'webglcontextrestored', () => {
      if (!lost) return;
      lost.restored = true;
      setTimeout(checkLost, 0); // after three.js has heard it too
    });
    offs.push(() => clearTimeout(lostTimer));
  }

  /** After such a reload: one line above the title menu, once. */
  let lostChecked = false;
  function lostNoteOnTitle() {
    if (lostChecked || !ctx.systems.save) return;
    lostChecked = true;
    let flag = null;
    try {
      flag = sessionStorage.getItem(LOST_KEY);
      if (flag) sessionStorage.removeItem(LOST_KEY);
    } catch {
      flag = null;
    }
    if (!flag || !title || !ctx.systems.save.has?.()) return;
    lostNote = document.createElement('p');
    lostNote.className = 'touch-lost-note';
    lostNote.setAttribute('role', 'status');
    lostNote.textContent = 'The game had to load again. Tap Continue to go on.';
    title.appendChild(lostNote);
  }

  return {
    enterPlay,
    releaseAll,
    guardSurface,
    /** @param {number} _dt @param {number} _t */
    update(_dt, _t) {
      nearPlane();
      lostNoteOnTitle();
      portraitGuard();
      if (state.mode === 'title' && wake) releaseWake();
    },
    /** For the debug surface. */
    info: () => ({ wake: !!wake, guarded, rotate: rotateShown }),
    dispose() {
      for (const off of offs) off();
      releaseWake();
      rotate.remove();
      turnNote?.remove();
      lostNote?.remove();
    },
  };
}
