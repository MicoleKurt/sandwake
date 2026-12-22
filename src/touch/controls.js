/**
 * On-screen controls (docs/specs/mobile.md 2.2 to 2.6): the DOM in `#touch`, the pointer
 * handling for the move stick, look by dragging and the buttons, and which control shows in
 * which game state. Everything a control does goes through `ctx.input.virtual` or a public
 * system API, so the game's systems read input exactly as they do for keyboard and mouse.
 *
 * Per frame the layer only compares cached values; DOM writes happen on change, and only
 * `transform` and `opacity` animate.
 * @module touch/controls
 */
import { device } from '../core/device.js';
import { layoutControls, stickOrigin, BUTTONS_BY_MODE, STICK_MODES } from './layout.js';
import { stickVector, rideSteer, createLookDrag } from './stick.js';
import { iconEl } from './icons.js';
import { HORN_TIME } from '../game/ride.js';
import { BREACH_MIN_V } from '../worm/wormSim.js';

const PLAY = new Set(['foot', 'mounting', 'riding']);
/** Seconds the layer stays out of the finale's way (the HUD hides its own row as long). */
export const FINALE_HIDE = 12;
/** Vigor a breach costs, and the vigor at which an emptied Waker can surge again (wormSim.js). */
const BREACH_VIGOR = 35;
const SURGE_AGAIN = 15;

/**
 * Share of the call done, 0..1, from the ride system's own clock (`ctx.state.ride`): the
 * three stomps run in its phase 'horn'. It starts and stops with the call itself, so a held
 * button with no call behind it (in the air, or a call just ended) shows nothing.
 * @param {{ phase?: string, t?: number }|undefined} ride
 */
export const callProgress = (ride) => (ride?.phase === 'horn' ? Math.min(1, Math.max(0, (ride.t ?? 0) / HORN_TIME)) : 0);

/**
 * Whether a button shows (spec 2.5 "Controls by state").
 * @param {string} id
 * @param {{ mode: string, phase?: string, useWord: string, minimap: boolean }} s game mode, ride
 *   phase, what E would do now ('' for nothing), and whether the minimap is on (it is then the Map control)
 */
export function buttonShows(id, s) {
  if (!(BUTTONS_BY_MODE[s.mode] ?? []).includes(id)) return false;
  // On the way down the flank the mode is still 'riding', but only the stick (the side) counts.
  if (s.mode === 'riding' && s.phase === 'dismounting' && id !== 'pause') return false;
  if (id === 'use' && s.mode === 'foot') return s.useWord !== '';
  if (id === 'map') return !s.minimap;
  return true;
}

/**
 * @typedef {{ id: string, icon: string, label: string, kind: 'tap'|'hold'|'click', code?: string,
 *   ring?: boolean, small?: boolean }} ButtonDef
 */

/** @type {ButtonDef[]} */
const DEFS = [
  { id: 'jump', icon: 'jump', label: 'Jump', kind: 'tap', code: 'Space' },
  { id: 'breach', icon: 'breach', label: 'Breach', kind: 'tap', code: 'Space' },
  { id: 'horn', icon: 'stomp', label: 'Stomp', kind: 'hold', code: 'KeyF', ring: true },
  { id: 'surge', icon: 'surge', label: 'Surge', kind: 'hold', code: 'ShiftLeft' },
  { id: 'use', icon: 'use', label: 'Use', kind: 'hold', code: 'KeyE', ring: true },
  { id: 'roar', icon: 'roar', label: 'Roar', kind: 'tap', code: 'KeyF' },
  { id: 'view', icon: 'view', label: 'View', kind: 'click' },
  { id: 'pause', icon: 'pause', label: 'Pause', kind: 'click', small: true },
  { id: 'photo', icon: 'photo', label: 'Photo', kind: 'click', small: true },
  { id: 'map', icon: 'map', label: 'Map', kind: 'click', small: true },
];

const SVG_NS = 'http://www.w3.org/2000/svg';

/** @param {string} tag @param {Record<string, string>} [attrs] */
function el(tag, attrs = {}) {
  const n = document.createElement(tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}

/**
 * @param {import('../main.js').Ctx} ctx
 * @param {import('../core/input.js').Input} input
 */
export function createControls(ctx, input) {
  const { state, events, settings } = ctx;
  const canvas = ctx.renderer.domElement;
  const ui = document.getElementById('ui') ?? document.body;
  const hud = document.getElementById('hud');

  // ---- DOM ---------------------------------------------------------------------------------
  const root = el('div', { id: 'touch', 'aria-hidden': 'true' });
  root.hidden = true;
  if (hud && hud.parentNode === ui) hud.after(root);
  else ui.appendChild(root);

  const stickEl = el('div', { class: 'tc-stick' });
  const arcEl = el('div', { class: 'tc-arc' });
  const knobEl = el('div', { class: 'tc-knob' });
  const swipeEl = el('div', { class: 'tc-swipe' });
  swipeEl.appendChild(el('i'));
  root.append(arcEl, stickEl, knobEl, swipeEl);

  /**
   * @typedef {{ def: ButtonDef, el: HTMLElement, label: HTMLElement|null, ringFill: SVGCircleElement|null,
   *   pointer: number|null, shown: boolean, dim: boolean, hint: boolean, x: number, y: number, r: number, hit: number,
   *   ringValue: number, text: string }} Btn
   */
  /** @type {Record<string, Btn>} */
  const btns = {};
  for (const def of DEFS) {
    const b = el('div', { class: `tc-btn tc-${def.id}${def.small ? ' tc-small' : ''}`, 'data-id': def.id, role: 'button', 'aria-label': def.label });
    let ringFill = null;
    if (def.ring) {
      const ring = document.createElementNS(SVG_NS, 'svg');
      ring.setAttribute('viewBox', '0 0 40 40');
      ring.setAttribute('class', 'tc-ring');
      ringFill = /** @type {SVGCircleElement} */ (document.createElementNS(SVG_NS, 'circle'));
      for (const [k, v] of Object.entries({ cx: '20', cy: '20', r: '19', pathLength: '100', 'stroke-dasharray': '100', 'stroke-dashoffset': '100', transform: 'rotate(-90 20 20)' })) ringFill.setAttribute(k, v);
      ring.appendChild(ringFill);
      b.appendChild(ring);
    }
    b.appendChild(iconEl(def.icon));
    let label = null;
    if (!def.small) {
      label = el('span', { class: 'tc-label' });
      label.textContent = def.label;
      b.appendChild(label);
    }
    b.hidden = true;
    root.appendChild(b);
    btns[def.id] = { def, el: b, label, ringFill, pointer: null, shown: false, dim: false, hint: false, x: 0, y: 0, r: 0, hit: 0, ringValue: 0, text: def.label };
  }

  // The minimap is the Map control: a transparent hit area over it.
  const mapArea = el('div', { class: 'tc-maparea', 'data-id': 'maparea', role: 'button', 'aria-label': 'Open the chart' });
  mapArea.hidden = true;
  // Photo mode: everything hides except this close chip.
  const photoClose = el('div', { class: 'tc-btn tc-small tc-photoclose', 'data-id': 'photoclose', role: 'button', 'aria-label': 'Leave photo mode' });
  photoClose.appendChild(iconEl('close'));
  photoClose.hidden = true;
  root.append(mapArea, photoClose);

  // ---- State -------------------------------------------------------------------------------
  let L = layoutControls(1, 1, {}, 'phone');
  /** Live rectangle of the Map control (the minimap's own box when it is on screen). */
  const mapRect = { x: 0, y: 0, w: 0, h: 0, shown: false, pointer: /** @type {number|null} */ (null), hint: false };
  const photoRect = { x: 0, y: 0, r: 22, pointer: /** @type {number|null} */ (null) };
  let shown = false;
  let lastMode = '';
  let photo = false;
  let photoAt = -Infinity;
  let photoQuiet = false;
  let finaleUntil = -Infinity;
  let now = 0;
  let beaconP = 0;
  let beaconAt = -Infinity;
  let tutorialDone = false;
  let tutorialTimer = 0;
  let mapTimer = 0;
  /** From the prompt tracker (touch/index.js). */
  const hints = { useLabel: '', control: /** @type {string|null} */ (null), swipe: false };
  /** View button: framing step 0 (behind the rider), 1 or 2 (wide), as `ride.zoom` in player/camera.js. */
  let viewStep = 0;
  let viewDir = 1;
  /** The Waker ran out of vigor: no surge until it has some back. */
  let spent = false;

  const stick = {
    pointer: /** @type {number|null} */ (null),
    ox: 0,
    oy: 0,
    kx: 0,
    ky: 0,
    m: 0,
    sprint: false,
    dirty: true,
    hint: false,
  };
  /** Scratch for `buttonShows`. */
  const view = { mode: '', phase: '', useWord: '', minimap: true };
  const lookDrag = createLookDrag(device.screen === 'tablet' ? 0.85 : 1);
  let lookPointer = /** @type {number|null} */ (null);

  const touchActive = () => input.mode === 'touch' && PLAY.has(state.mode);
  const stickAllowed = () => STICK_MODES.includes(state.mode);
  const buzz = () => {
    try {
      navigator.vibrate?.(8);
    } catch {
      /* not allowed here */
    }
  };

  // ---- Layout ------------------------------------------------------------------------------
  /** @param {HTMLElement} node @param {number} x centre @param {number} y centre @param {number} d diameter */
  function place(node, x, y, d) {
    node.style.width = `${d}px`;
    node.style.height = `${d}px`;
    node.style.transform = `translate3d(${(x - d / 2).toFixed(1)}px, ${(y - d / 2).toFixed(1)}px, 0)`;
  }

  function relayout() {
    const v = device.viewport;
    L = layoutControls(v.w || window.innerWidth, v.h || window.innerHeight, device.safe, device.screen);
    for (const id in btns) {
      const b = btns[id];
      const g = L.buttons[id];
      if (!g) continue;
      b.x = g.x;
      b.y = g.y;
      b.r = g.r;
      b.hit = g.hit;
      place(b.el, g.x, g.y, g.d);
      b.el.style.setProperty('--hit', `${Math.max(0, g.hit - g.r).toFixed(1)}px`);
    }
    stickEl.style.width = stickEl.style.height = `${2 * L.stick.r}px`;
    knobEl.style.width = knobEl.style.height = `${L.stick.knob}px`;
    arcEl.style.width = arcEl.style.height = `${2 * L.stick.sprint}px`;
    photoRect.x = L.box.x1 - 12 - 22;
    photoRect.y = L.box.y0 + 12 + 22;
    place(photoClose, photoRect.x, photoRect.y, 44);
    // Swipe hint: across the middle of the look zone.
    swipeEl.style.transform = `translate3d(${(L.lookZone.x + L.lookZone.w * 0.5 - 70).toFixed(1)}px, ${(L.h * 0.46).toFixed(1)}px, 0)`;
    if (stick.pointer === null) {
      stick.ox = L.stick.x;
      stick.oy = L.stick.y;
    }
    stick.dirty = true;
    measureMap();
  }

  /** The Map control follows the minimap's real box when it is on screen. */
  function measureMap() {
    const mm = document.getElementById('hud-minimap');
    const r = mm && settings.get('minimap') !== false ? mm.getBoundingClientRect() : null;
    if (r && r.width > 8 && r.height > 8) Object.assign(mapRect, { x: r.left, y: r.top, w: r.width, h: r.height });
    else Object.assign(mapRect, L.map);
    mapArea.style.width = `${mapRect.w.toFixed(1)}px`;
    mapArea.style.height = `${mapRect.h.toFixed(1)}px`;
    mapArea.style.transform = `translate3d(${mapRect.x.toFixed(1)}px, ${mapRect.y.toFixed(1)}px, 0)`;
  }

  // ---- The stick ---------------------------------------------------------------------------
  function feedStick(x, y) {
    const R = L.stick.r;
    const dx = x - stick.ox;
    const dy = y - stick.oy;
    const v = stickVector(dx, dy, R, stick.sprint);
    const riding = state.mode === 'riding';
    stick.m = v.m;
    const d = Math.hypot(dx, dy);
    const k = d > R ? R / d : 1;
    stick.kx = dx * k;
    stick.ky = dy * k;
    const sprint = !riding && v.sprint;
    if (sprint !== stick.sprint) {
      stick.sprint = sprint;
      if (sprint) input.virtual.press('ShiftLeft');
      else input.virtual.release('ShiftLeft');
    }
    input.virtual.setStick(riding ? rideSteer(v.x) : v.x, v.y, true);
    stick.dirty = true;
  }

  function endStick() {
    if (stick.pointer === null) return;
    releaseCapture(canvas, stick.pointer);
    stick.pointer = null;
    if (stick.sprint) {
      stick.sprint = false;
      input.virtual.release('ShiftLeft');
    }
    input.virtual.setStick(0, 0, false);
    stick.ox = L.stick.x;
    stick.oy = L.stick.y;
    stick.kx = 0;
    stick.ky = 0;
    stick.m = 0;
    stick.dirty = true;
  }

  function endLook() {
    if (lookPointer === null) return;
    releaseCapture(canvas, lookPointer);
    lookPointer = null;
  }

  /** @param {Element} node @param {number} id */
  function capture(node, id) {
    try {
      node.setPointerCapture(id);
    } catch {
      /* the pointer is already gone */
    }
  }
  /** @param {Element} node @param {number} id */
  function releaseCapture(node, id) {
    try {
      if (node.hasPointerCapture?.(id)) node.releasePointerCapture(id);
    } catch {
      /* already released */
    }
  }

  /** @param {PointerEvent} e */
  function onCanvasDown(e) {
    if (!touchActive()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const x = e.clientX;
    const y = e.clientY;
    const z = L.stick.zone;
    if (stickAllowed() && x < z.x + z.w && y > z.y) {
      if (stick.pointer !== null) return; // a second finger in the stick zone is ignored
      stick.pointer = e.pointerId;
      capture(canvas, e.pointerId);
      const o = stickOrigin(L, x, y);
      stick.ox = o.x;
      stick.oy = o.y;
      feedStick(x, y);
      return;
    }
    if (lookPointer !== null) return; // one look finger at a time
    lookPointer = e.pointerId;
    capture(canvas, e.pointerId);
    lookDrag.start(x, y, e.timeStamp);
  }

  /** @param {PointerEvent} e */
  function onCanvasMove(e) {
    if (e.pointerId === stick.pointer) feedStick(e.clientX, e.clientY);
    else if (e.pointerId === lookPointer) {
      const d = lookDrag.move(e.clientX, e.clientY, e.timeStamp);
      if (d.dx || d.dy) input.virtual.addLook(d.dx, d.dy);
    }
  }

  /** @param {PointerEvent} e */
  function onCanvasUp(e) {
    if (e.pointerId === stick.pointer) endStick();
    else if (e.pointerId === lookPointer) endLook();
  }

  canvas.addEventListener('pointerdown', onCanvasDown);
  canvas.addEventListener('pointermove', onCanvasMove);
  canvas.addEventListener('pointerup', onCanvasUp);
  canvas.addEventListener('pointercancel', onCanvasUp);
  canvas.addEventListener('lostpointercapture', onCanvasUp); // a finger dropped without an up or a cancel

  // ---- Buttons -----------------------------------------------------------------------------
  function cycleView() {
    if (viewStep + viewDir > 2 || viewStep + viewDir < 0) viewDir = -viewDir;
    viewStep += viewDir;
    // No public camera API for the framing: the camera listens for the wheel on the canvas and
    // moves its zoom a quarter per event, and its three framings sit at 0, 0.5 and 1.
    for (let i = 0; i < 2; i++) canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 * viewDir, bubbles: true }));
  }

  function togglePhoto() {
    // No public setter for photo mode: the HUD's own H key handler does it.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyH', key: 'h', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyH', key: 'h', bubbles: true }));
  }

  /** @param {string} id */
  function act(id) {
    if (id === 'pause') ctx.systems.menus?.pause?.();
    else if (id === 'map' || id === 'maparea') ctx.systems.map?.open?.();
    else if (id === 'photo' || id === 'photoclose') togglePhoto();
    else if (id === 'view') cycleView();
  }

  /** @param {Btn} b */
  function releaseBtn(b) {
    if (b.pointer === null) return;
    releaseCapture(b.el, b.pointer);
    b.pointer = null;
    b.el.classList.remove('is-down');
    if (b.def.id === 'horn') ring(b, 0);
    if (b.def.kind === 'hold' && b.def.code) input.virtual.release(b.def.code);
  }

  /** @param {PointerEvent} e */
  function onBtnDown(e) {
    const node = /** @type {HTMLElement} */ (e.currentTarget);
    const id = node.getAttribute('data-id') || '';
    e.preventDefault(); // no compatibility mouse events, no focus change
    if (input.mode !== 'touch') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (id === 'maparea') {
      if (mapRect.pointer === null && touchActive()) {
        mapRect.pointer = e.pointerId;
        capture(node, e.pointerId);
        buzz();
      }
      return;
    }
    if (id === 'photoclose') {
      if (photoRect.pointer === null) {
        photoRect.pointer = e.pointerId;
        capture(node, e.pointerId);
        node.classList.add('is-down');
      }
      return;
    }
    const b = btns[id];
    if (!b || b.pointer !== null || !touchActive()) return;
    b.pointer = e.pointerId;
    capture(node, e.pointerId);
    node.classList.add('is-down');
    buzz();
    if (b.def.kind === 'tap' && b.def.code) input.virtual.tap(b.def.code);
    else if (b.def.kind === 'hold' && b.def.code) input.virtual.press(b.def.code);
  }

  /** @param {PointerEvent} e */
  function onBtnUp(e) {
    const node = /** @type {HTMLElement} */ (e.currentTarget);
    const id = node.getAttribute('data-id') || '';
    const cancelled = e.type === 'pointercancel';
    if (id === 'maparea') {
      if (mapRect.pointer !== e.pointerId) return;
      mapRect.pointer = null;
      releaseCapture(node, e.pointerId);
      const inside = e.clientX >= mapRect.x - 10 && e.clientX <= mapRect.x + mapRect.w + 10 && e.clientY >= mapRect.y - 10 && e.clientY <= mapRect.y + mapRect.h + 10;
      if (!cancelled && inside && touchActive()) act('maparea');
      return;
    }
    if (id === 'photoclose') {
      if (photoRect.pointer !== e.pointerId) return;
      photoRect.pointer = null;
      releaseCapture(node, e.pointerId);
      node.classList.remove('is-down');
      if (!cancelled && Math.hypot(e.clientX - photoRect.x, e.clientY - photoRect.y) <= 40) act('photoclose');
      return;
    }
    const b = btns[id];
    if (!b || b.pointer !== e.pointerId) return;
    const inside = Math.hypot(e.clientX - b.x, e.clientY - b.y) <= b.hit + 12;
    releaseBtn(b);
    if (b.def.kind === 'click' && !cancelled && inside && touchActive()) act(id);
  }

  /** The browser took the pointer away (the element was hidden, say): nothing stays held. @param {PointerEvent} e */
  function onBtnLost(e) {
    const id = /** @type {HTMLElement} */ (e.currentTarget).getAttribute('data-id') || '';
    if (id === 'maparea') {
      if (mapRect.pointer === e.pointerId) mapRect.pointer = null;
    } else if (id === 'photoclose') {
      if (photoRect.pointer === e.pointerId) photoRect.pointer = null;
    } else if (btns[id]?.pointer === e.pointerId) releaseBtn(btns[id]);
  }

  for (const node of [...Object.values(btns).map((b) => b.el), mapArea, photoClose]) {
    node.addEventListener('pointerdown', onBtnDown);
    node.addEventListener('pointerup', onBtnUp);
    node.addEventListener('pointercancel', onBtnUp);
    node.addEventListener('lostpointercapture', onBtnLost);
  }

  /** Release every pointer the layer holds (blur, pause, rotation, a hidden page). */
  function dropPointers() {
    endStick();
    endLook();
    dropButtons();
  }

  /** Let go of the buttons only (they are about to hide; the stick and the look go on). */
  function dropButtons() {
    for (const id in btns) releaseBtn(btns[id]);
    if (mapRect.pointer !== null) {
      releaseCapture(mapArea, mapRect.pointer);
      mapRect.pointer = null;
    }
    if (photoRect.pointer !== null) {
      releaseCapture(photoClose, photoRect.pointer);
      photoRect.pointer = null;
      photoClose.classList.remove('is-down');
    }
  }

  // ---- Events ------------------------------------------------------------------------------
  const offs = [
    events.on('ui:photo', (p) => {
      photo = !!p?.on;
      photoAt = now;
      photoQuiet = false;
      dropButtons();
      root.classList.toggle('is-photo', photo);
      photoClose.classList.remove('is-quiet');
      photoClose.hidden = !photo;
    }),
    events.on('beacon:wake:progress', (p) => {
      beaconP = p?.p ?? 0;
      beaconAt = now;
    }),
    events.on('game:complete', () => {
      finaleUntil = now + FINALE_HIDE;
    }),
    events.on('game:start', () => {
      finaleUntil = -Infinity;
    }),
    settings.on('minimap', () => {
      mapTimer = 0;
    }),
    settings.on('hudScale', () => {
      mapTimer = 0;
    }),
    device.onChange(() => {
      dropPointers();
      relayout();
    }),
  ];

  /** @param {Btn} b @param {boolean} on */
  function show(b, on) {
    if (b.shown === on) return;
    b.shown = on;
    b.el.hidden = !on;
    if (!on) releaseBtn(b);
  }
  /** @param {Btn} b @param {boolean} on */
  function dim(b, on) {
    if (b.dim === on) return;
    b.dim = on;
    b.el.classList.toggle('is-dim', on);
  }
  /** @param {Btn} b @param {number} v 0..1 */
  function ring(b, v) {
    const n = Math.round(Math.min(1, Math.max(0, v)) * 100);
    if (b.ringValue === n || !b.ringFill) return;
    b.ringValue = n;
    b.ringFill.setAttribute('stroke-dashoffset', String(100 - n));
    b.el.classList.toggle('is-filling', n > 0);
  }
  /** @param {Btn} b @param {string} text */
  function label(b, text) {
    if (b.text === text || !b.label) return;
    b.text = text;
    b.label.textContent = text;
    b.el.setAttribute('aria-label', text);
  }

  relayout();

  return {
    root,
    dropPointers,
    relayout,
    /** @param {{ useLabel: string, control: string|null, swipe: boolean }} h from the prompt tracker */
    setHints(h) {
      hints.useLabel = h.useLabel;
      hints.control = h.control;
      hints.swipe = h.swipe;
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      now = t;
      const mode = state.mode;
      const active = touchActive();
      // Under the black cover of Begin and Continue (core/arrival.js) nothing shows either.
      const visible = active && t >= finaleUntil && !ctx.systems.menus?.arrival?.holding;
      if (visible !== shown) {
        shown = visible;
        root.hidden = !visible;
        if (visible) relayout();
        else dropPointers(); // hidden with a finger down: its lift would never arrive
      }
      if (mode !== lastMode) {
        // A new game state: the stick starts again from rest, and nothing stays held that
        // the new state does not show.
        lastMode = mode;
        root.setAttribute('data-mode', mode);
        endStick();
        if (!PLAY.has(mode)) dropPointers();
        mapTimer = 0;
      }
      if (!active) return;

      // Which buttons this state shows.
      const ride = /** @type {any} */ (state).ride;
      const riding = mode === 'riding';
      const minimapOn = settings.get('minimap') !== false;
      Object.assign(view, { mode, phase: ride?.phase, useWord: hints.useLabel, minimap: minimapOn });
      for (const id in btns) show(btns[id], buttonShows(id, view));
      const mapOn = (mode === 'foot' || riding) && ride?.phase !== 'dismounting' && minimapOn && !photo;
      if (mapOn !== mapRect.shown) {
        mapRect.shown = mapOn;
        mapArea.hidden = !mapOn;
        mapTimer = 0;
      }
      // The minimap's box can move (HUD size setting, a resize): look again now and then.
      mapTimer -= dt;
      if (mapTimer <= 0) {
        mapTimer = 1.5;
        if (mapOn) measureMap();
      }

      const w = state.worm;
      if (w.vigor <= 0) spent = true;
      else if (w.vigor >= SURGE_AGAIN) spent = false;
      dim(btns.breach, riding && (w.vigor < BREACH_VIGOR || w.speed < BREACH_MIN_V));
      dim(btns.surge, riding && spent);
      // Too soon after the last call: the game answers a press with "Not yet".
      dim(btns.horn, (ctx.systems.ride?.machine?.state?.cooldown ?? 0) > 0);
      dim(btns.use, riding && hints.useLabel !== 'Dismount');
      label(btns.use, riding ? 'Dismount' : hints.useLabel || 'Use');

      // Hold feedback on the buttons.
      ring(btns.horn, callProgress(ride));
      ring(btns.use, t - beaconAt < 0.25 ? beaconP : 0);

      // Words under the glyphs until the tutorial is done (Use keeps its word).
      tutorialTimer -= dt;
      if (tutorialTimer <= 0) {
        tutorialTimer = 0.5;
        const done = !!ctx.systems.tutorial?.getState?.().done;
        if (done !== tutorialDone) {
          tutorialDone = done;
          root.classList.toggle('no-labels', done);
        }
      }

      // The control the newest prompt is about pulses.
      for (const id in btns) {
        const b = btns[id];
        const want = hints.control === id || (hints.control === 'jump' && id === 'breach') || (hints.control === 'horn' && id === 'roar' && riding);
        if (b.hint !== want) {
          b.hint = want;
          b.el.classList.toggle('is-hint', want);
        }
      }
      const stickHint = hints.control === 'stick' && stick.pointer === null;
      if (stickHint !== stick.hint) {
        stick.hint = stickHint;
        stickEl.classList.toggle('is-hint', stickHint);
      }
      const mapHint = hints.control === 'map';
      if (mapHint !== mapRect.hint) {
        mapRect.hint = mapHint;
        mapArea.classList.toggle('is-hint', mapHint);
      }
      const swipe = hints.swipe && lookPointer === null;
      if (swipe !== !swipeEl.hidden) swipeEl.hidden = !swipe;

      // Photo mode: the close chip quietens after 2.5 s and stays tappable.
      if (photo && !photoQuiet && t - photoAt > 2.5) {
        photoQuiet = true;
        photoClose.classList.add('is-quiet');
      }

      // The stick's ring, knob and sprint arc.
      if (stick.dirty) {
        stick.dirty = false;
        const R = L.stick.r;
        const on = stick.pointer !== null;
        const allowed = stickAllowed();
        stickEl.style.transform = `translate3d(${(stick.ox - R).toFixed(1)}px, ${(stick.oy - R).toFixed(1)}px, 0)`;
        knobEl.style.transform = `translate3d(${(stick.ox + stick.kx - L.stick.knob / 2).toFixed(1)}px, ${(stick.oy + stick.ky - L.stick.knob / 2).toFixed(1)}px, 0)`;
        arcEl.style.transform = `translate3d(${(stick.ox - L.stick.sprint).toFixed(1)}px, ${(stick.oy - L.stick.sprint).toFixed(1)}px, 0)`;
        stickEl.classList.toggle('is-active', on);
        knobEl.classList.toggle('is-active', on);
        knobEl.classList.toggle('is-sprint', stick.sprint);
        arcEl.classList.toggle('is-on', on && stick.m > 1 && mode === 'foot');
        arcEl.classList.toggle('is-sprint', stick.sprint);
        stickEl.hidden = knobEl.hidden = !allowed;
      } else if (stickEl.hidden === stickAllowed()) {
        stick.dirty = true;
      }
    },
    /** Live rectangles for the test harness (spec 2.9). */
    layout() {
      const out = {
        w: L.w,
        h: L.h,
        box: L.box,
        visible: shown,
        stick: { x: stick.ox, y: stick.oy, r: L.stick.r, rest: { x: L.stick.x, y: L.stick.y }, sprint: L.stick.sprint, zone: L.stick.zone, visible: shown && stickAllowed() && !photo },
        lookZone: L.lookZone,
        lookPoint: { x: L.lookZone.x + L.lookZone.w * 0.36, y: L.h * 0.5 },
        buttons: /** @type {Record<string, any>} */ ({}),
        map: { x: mapRect.x, y: mapRect.y, w: mapRect.w, h: mapRect.h, visible: shown && mapRect.shown },
        photoClose: { x: photoRect.x, y: photoRect.y, r: 22, visible: shown && photo },
        hud: L.hud,
      };
      for (const id in btns) {
        const b = btns[id];
        out.buttons[id] = { x: b.x, y: b.y, r: b.r, hit: b.hit, visible: shown && b.shown && !photo, dim: b.dim, hint: b.hint, label: b.text, down: b.pointer !== null };
      }
      return out;
    },
    /** Pointers held right now. */
    pointers() {
      let n = (stick.pointer !== null ? 1 : 0) + (lookPointer !== null ? 1 : 0) + (mapRect.pointer !== null ? 1 : 0) + (photoRect.pointer !== null ? 1 : 0);
      for (const id in btns) if (btns[id].pointer !== null) n++;
      return n;
    },
    stickState: () => ({ sprint: stick.sprint, m: stick.m, active: stick.pointer !== null }),
    dispose() {
      dropPointers();
      for (const off of offs) off();
      canvas.removeEventListener('pointerdown', onCanvasDown);
      canvas.removeEventListener('pointermove', onCanvasMove);
      canvas.removeEventListener('pointerup', onCanvasUp);
      canvas.removeEventListener('pointercancel', onCanvasUp);
      canvas.removeEventListener('lostpointercapture', onCanvasUp);
      root.remove();
    },
  };
}
