/** On-screen controls: layout, what shows when, and the pointer handling (docs/specs/mobile.md 2.2 to 2.6). */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { layoutControls, stickOrigin, BUTTONS_BY_MODE, discGap, discRect, rectsOverlap } from '../src/touch/layout.js';
import { stickVector, rideSteer, lookDelta, createLookDrag, STICK } from '../src/touch/stick.js';
import { ICONS } from '../src/touch/icons.js';
import { createControls, buttonShows, callProgress, FINALE_HIDE } from '../src/touch/controls.js';
import { useWord } from '../src/touch/index.js';
import { createKeyState } from '../src/core/input.js';
import { HORN_TIME, createRideMachine } from '../src/game/ride.js';

const NOTCH = { top: 0, right: 47, bottom: 21, left: 47 };
const SCREENS = [
  ['small phone 667x375', 667, 375, {}, 'phone'],
  ['small phone 667x375, notch', 667, 375, NOTCH, 'phone'],
  ['phone 844x390, notch', 844, 390, NOTCH, 'phone'],
  ['phone 915x412', 915, 412, {}, 'phone'],
  ['tablet 1024x768', 1024, 768, {}, 'tablet'],
  ['tablet 1180x820, home bar', 1180, 820, { top: 24, bottom: 20 }, 'tablet'],
  ['tablet 768x1024 upright', 768, 1024, { top: 24, bottom: 20 }, 'tablet'],
];

describe.each(SCREENS)('layout: %s', (_name, w, h, safe, screen) => {
  const L = layoutControls(w, h, safe, screen);
  const hit = (b) => ({ x: b.x, y: b.y, r: b.hit });
  for (const mode of Object.keys(BUTTONS_BY_MODE)) {
    // With the minimap on it is the Map control; the round Map button replaces it when off.
    const ids = BUTTONS_BY_MODE[mode].filter((id) => id !== 'map');
    it(`${mode}: buttons, stick and minimap keep apart`, () => {
      for (let i = 0; i < ids.length; i++) {
        const a = L.buttons[ids[i]];
        for (let j = i + 1; j < ids.length; j++) {
          expect(discGap(hit(a), hit(L.buttons[ids[j]])), `${ids[i]} / ${ids[j]}`).toBeGreaterThanOrEqual(0);
        }
        expect(discGap(a, { x: L.stick.x, y: L.stick.y, r: L.stick.sprint }), `${ids[i]} / stick`).toBeGreaterThan(0);
        expect(rectsOverlap(discRect(hit(a)), L.map), `${ids[i]} / minimap`).toBe(false);
        expect(discGap(hit(a), hit(L.buttons.map)), `${ids[i]} / map button`).toBeGreaterThanOrEqual(0);
      }
    });
    it(`${mode}: everything inside the safe box, 44 px or more`, () => {
      for (const id of [...ids, 'map']) {
        const b = L.buttons[id];
        expect(b.d, id).toBeGreaterThanOrEqual(44);
        expect(b.x - b.r, id).toBeGreaterThanOrEqual(L.box.x0);
        expect(b.x + b.r, id).toBeLessThanOrEqual(L.box.x1);
        expect(b.y - b.r, id).toBeGreaterThanOrEqual(L.box.y0);
        expect(b.y + b.r, id).toBeLessThanOrEqual(L.box.y1);
      }
    });
    it(`${mode}: the HUD stays clear of the buttons`, () => {
      const hud = mode === 'foot' ? ['compass', 'objective', 'toast', 'stamina', 'promptFoot'] : ['compass', 'objective', 'toast', 'gauge', 'promptRide'];
      for (const id of ids) for (const k of hud) expect(rectsOverlap(discRect(L.buttons[id]), L.hud[k]), `${id} / ${k}`).toBe(false);
    });
  }
  it('the stick rests and floats inside the safe box', () => {
    for (const p of [{ x: L.stick.x, y: L.stick.y }, stickOrigin(L, 0, h), stickOrigin(L, L.stick.zone.w, L.stick.zone.y)]) {
      expect(p.x - L.stick.r).toBeGreaterThanOrEqual(L.box.x0);
      expect(p.y + L.stick.r).toBeLessThanOrEqual(L.box.y1);
    }
  });
});

describe('stick and look maths', () => {
  it('has a dead zone, full throw before the rim, and up is forward', () => {
    expect(stickVector(5, 0, 56)).toMatchObject({ x: 0, y: 0 });
    expect(stickVector(0, -56 * STICK.FULL, 56).y).toBeCloseTo(1);
    expect(stickVector(-56, 0, 56).x).toBeCloseTo(-1);
  });
  it('sprint has hysteresis', () => {
    expect(stickVector(0, -56 * 1.3, 56, false).sprint).toBe(false);
    expect(stickVector(0, -56 * 1.3, 56, true).sprint).toBe(true);
    expect(stickVector(0, -56 * 1.1, 56, true).sprint).toBe(false);
  });
  it('riding steers finely near the centre and fully at the end', () => {
    expect(rideSteer(0.25)).toBeCloseTo(0.125);
    expect(rideSteer(-1)).toBe(-1);
  });
  it('look: slop, then tracking; a flick turns further', () => {
    const d = createLookDrag(1);
    d.start(100, 100, 0);
    expect(d.move(102, 100, 16)).toEqual({ dx: 0, dy: 0 });
    d.move(104, 100, 32);
    expect(d.move(105, 100, 132).dx).toBeCloseTo(1.73);
    expect(lookDelta(100, 0, 16).dx).toBeGreaterThan(lookDelta(100, 0, 1000).dx);
  });
});

describe('what shows when', () => {
  const shows = (o) => Object.keys(ICONS).filter((id) => buttonShows(id, { mode: 'foot', phase: 'foot', useWord: '', minimap: true, ...o })).concat(['horn'].filter((id) => buttonShows(id, { mode: 'foot', phase: 'foot', useWord: '', minimap: true, ...o }))).sort();
  it('on foot: jump, stomp, pause, photo; Use only when E does something', () => {
    expect(shows({})).toEqual(['horn', 'jump', 'pause', 'photo']);
    expect(shows({ useWord: 'Hook' })).toContain('use');
    expect(shows({ minimap: false })).toContain('map');
  });
  it('riding: breach, surge, roar, dismount, view', () => {
    expect(shows({ mode: 'riding', phase: 'riding' })).toEqual(['breach', 'pause', 'photo', 'roar', 'surge', 'use', 'view']);
  });
  it('sliding down: only Pause; mounting: View and Pause', () => {
    expect(shows({ mode: 'riding', phase: 'dismounting' })).toEqual(['pause']);
    expect(shows({ mode: 'mounting', phase: 'mounting' })).toEqual(['pause', 'view']);
  });
  it('nothing on the title, in the menus or in the chart', () => {
    for (const mode of ['title', 'paused', 'map']) expect(shows({ mode, useWord: 'Hook', minimap: false })).toEqual([]);
  });
  it('the word on Use follows the real prompts, not the tutorial', () => {
    expect(useWord(new Set(['tether']), 'foot')).toBe('Hook');
    expect(useWord(new Set(['beacon']), 'foot')).toBe('Wake');
    expect(useWord(new Set(['beacon', 'tether']), 'foot')).toBe('Hook');
    expect(useWord(new Set(['dismount']), 'riding')).toBe('Dismount');
    expect(useWord(new Set(['tut:dismount']), 'foot')).toBe('');
    expect(useWord(new Set(), 'riding')).toBe('');
  });
  it('the ride system still uses those prompt ids and that call phase', () => {
    const m = createRideMachine();
    const inp = { hornDown: true, grounded: true, hSpeed: 0, use: false, surface: 'sand', rockDistance: 600, wormPresent: true, wormPhase: 'idle', wormSub: '', saddleDist: 5, emergence: 1, speed: 0, rear: 0 };
    m.update(0.01, inp);
    expect(callProgress(m.state)).toBe(0);
    m.update(HORN_TIME / 2, inp);
    expect(callProgress(m.state)).toBeCloseTo(0.5);
    m.update(HORN_TIME, inp);
    expect(callProgress(m.state)).toBe(0); // the call is done while the button is still held
    const ids = m.update(0.01, { ...inp, hornDown: false }).filter((e) => e.type === 'ui:prompt').map((e) => e.payload.id);
    expect(ids).toEqual(['tether']);
    m.mountNow();
    const off = [...m.update(3, { ...inp, hornDown: false })].filter((e) => e.type === 'ui:prompt').map((e) => e.payload.id);
    expect(off).toEqual(['dismount']);
  });
});

// ---- The layer itself, on a DOM just big enough for it ------------------------------------------

class Node {
  constructor() {
    this.attrs = {};
    this.kids = [];
    this.on = {};
    this.hidden = false;
    this.style = { setProperty() {} };
    this.classes = new Set();
    this.classList = {
      add: (c) => this.classes.add(c),
      remove: (c) => this.classes.delete(c),
      toggle: (c, f) => ((f ?? !this.classes.has(c)) ? this.classes.add(c) : this.classes.delete(c)),
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  append(...n) { this.kids.push(...n); }
  appendChild(n) { this.kids.push(n); return n; }
  addEventListener(n, fn) { (this.on[n] ??= []).push(fn); }
  removeEventListener() {}
  setPointerCapture() {}
  remove() {}
  fire(name, e = {}) {
    for (const fn of this.on[name] ?? []) fn({ type: name, currentTarget: this, pointerType: 'touch', button: 0, pointerId: 1, clientX: 0, clientY: 0, timeStamp: 0, preventDefault() {}, ...e });
  }
}

describe('the control layer', () => {
  let ctx, keys, c, bus, t;
  const emit = (n, p) => (bus[n] ?? []).forEach((fn) => fn(p));
  const frame = (n = 1) => {
    for (let i = 0; i < n; i++) {
      t += 1 / 60;
      c.update(1 / 60, t);
      keys.update(t);
    }
  };
  const btn = (id) => c.root.kids.find((k) => k.getAttribute('data-id') === id);
  const visible = () => {
    const L = c.layout();
    return Object.keys(L.buttons).filter((id) => L.buttons[id].visible).sort();
  };
  beforeEach(() => {
    const body = new Node();
    vi.stubGlobal('document', { createElement: () => new Node(), createElementNS: () => new Node(), getElementById: () => null, body });
    vi.stubGlobal('window', { innerWidth: 667, innerHeight: 375 });
    bus = {};
    t = 0;
    keys = createKeyState();
    ctx = {
      state: { mode: 'title', ride: { phase: 'foot', t: 0 }, worm: { vigor: 100, speed: 30 } },
      events: { on: (n, fn) => ((bus[n] ??= []).push(fn), () => {}) },
      settings: { get: () => true, on: () => () => {} },
      renderer: { domElement: new Node() },
      systems: { menus: { pause: vi.fn() }, map: { open: vi.fn() }, tutorial: { getState: () => ({ step: 1, done: false }) }, ride: { machine: { state: { cooldown: 0 } } } },
    };
    c = createControls(ctx, /** @type {any} */ ({ mode: 'touch', virtual: { ...keys.virtual, addLook: vi.fn() } }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is hidden on the title, in the menus and in the chart, and drops what was held', () => {
    frame();
    expect(c.root.hidden).toBe(true);
    ctx.state.mode = 'foot';
    frame();
    expect(c.root.hidden).toBe(false);
    btn('horn').fire('pointerdown');
    frame();
    expect(keys.down('KeyF')).toBe(true);
    for (const mode of ['paused', 'map', 'title']) {
      ctx.state.mode = mode;
      frame(2);
      expect(c.root.hidden).toBe(true);
      expect(keys.down('KeyF')).toBe(false);
      expect(c.pointers()).toBe(0);
    }
  });

  it('hides for the finale, lets go of a held button, and comes back', () => {
    ctx.state.mode = 'foot';
    frame();
    btn('horn').fire('pointerdown');
    frame();
    emit('game:complete');
    frame(2);
    expect(c.root.hidden).toBe(true);
    expect(keys.down('KeyF')).toBe(false);
    frame(Math.ceil(FINALE_HIDE * 60) + 2);
    expect(c.root.hidden).toBe(false);
  });

  it('waits for the arrival cover to lift', () => {
    ctx.state.mode = 'foot';
    ctx.systems.menus.arrival = { holding: true };
    frame();
    expect(c.root.hidden).toBe(true);
    ctx.systems.menus.arrival.holding = false;
    frame();
    expect(c.root.hidden).toBe(false);
  });

  it('Stomp holds F and its ring follows the call itself', () => {
    ctx.state.mode = 'foot';
    frame();
    const b = btn('horn');
    b.fire('pointerdown');
    frame();
    expect(keys.down('KeyF')).toBe(true);
    expect(b.classes.has('is-filling')).toBe(false); // no call yet
    Object.assign(ctx.state.ride, { phase: 'horn', t: HORN_TIME / 2 });
    frame();
    const fill = b.kids[0].kids[0];
    expect(fill.getAttribute('stroke-dashoffset')).toBe('50');
    b.fire('pointerup');
    ctx.state.ride.phase = 'foot';
    frame();
    expect(keys.down('KeyF')).toBe(false);
    expect(b.classes.has('is-filling')).toBe(false);
  });

  it('a lost pointer releases the key', () => {
    ctx.state.mode = 'riding';
    frame();
    btn('surge').fire('pointerdown');
    frame();
    expect(keys.down('ShiftLeft')).toBe(true);
    btn('surge').fire('lostpointercapture');
    frame();
    expect(keys.down('ShiftLeft')).toBe(false);
  });

  it('Use carries the word of the moment', () => {
    ctx.state.mode = 'foot';
    c.setHints({ useLabel: 'Hook', control: 'use', swipe: false });
    frame();
    expect(visible()).toContain('use');
    expect(c.layout().buttons.use.label).toBe('Hook');
    btn('use').fire('pointerdown');
    frame();
    expect(keys.pressed('KeyE')).toBe(true);
    c.setHints({ useLabel: '', control: null, swipe: false });
    frame(2);
    expect(visible()).not.toContain('use');
    expect(keys.down('KeyE')).toBe(false);
  });

  it('the stick chooses the dismount side, left and right', () => {
    ctx.state.mode = 'riding';
    const canvas = ctx.renderer.domElement;
    for (const side of [-1, 1]) {
      frame();
      canvas.fire('pointerdown', { pointerId: 7, clientX: 120, clientY: 290 });
      canvas.fire('pointermove', { pointerId: 7, clientX: 120 + side * 50, clientY: 290 });
      ctx.state.ride.phase = 'dismounting';
      frame();
      expect(Math.sign(keys.move.x)).toBe(side);
      expect(Math.abs(keys.move.x)).toBeGreaterThan(0.3); // the threshold in game/ride.js
      expect(visible()).toEqual(['pause']);
      canvas.fire('pointerup', { pointerId: 7 });
      ctx.state.ride.phase = 'riding';
    }
  });

  it('Pause and the minimap act on a lift inside', () => {
    ctx.state.mode = 'foot';
    frame();
    const p = c.layout().buttons.pause;
    btn('pause').fire('pointerdown');
    btn('pause').fire('pointerup', { clientX: p.x, clientY: p.y });
    expect(ctx.systems.menus.pause).toHaveBeenCalledTimes(1);
    btn('pause').fire('pointerdown');
    btn('pause').fire('pointerup', { clientX: 400, clientY: 200 });
    expect(ctx.systems.menus.pause).toHaveBeenCalledTimes(1);
    const m = c.layout().map;
    btn('maparea').fire('pointerdown');
    btn('maparea').fire('pointerup', { clientX: m.x + 20, clientY: m.y + 20 });
    expect(ctx.systems.map.open).toHaveBeenCalledTimes(1);
  });

  it('dims what the game would refuse', () => {
    ctx.state.mode = 'riding';
    Object.assign(ctx.state.worm, { vigor: 0, speed: 10 });
    frame();
    expect([c.layout().buttons.breach.dim, c.layout().buttons.surge.dim]).toEqual([true, true]);
    Object.assign(ctx.state.worm, { vigor: 10, speed: 30 });
    frame();
    expect(c.layout().buttons.surge.dim).toBe(true); // locked until 15
    ctx.state.worm.vigor = 60;
    frame();
    expect([c.layout().buttons.breach.dim, c.layout().buttons.surge.dim]).toEqual([false, false]);
  });
});
