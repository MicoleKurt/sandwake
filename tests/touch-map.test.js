/**
 * The chart on touch and the phone platform calls, on a small stand-in page: which mouse and
 * wheel events the fingers become, and that nothing throws where a phone lacks a feature.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { pinchToWheel } from '../src/touch/stick.js';
import { device } from '../src/core/device.js';
import { createMapGestures } from '../src/touch/mapGestures.js';
import { createPlatform } from '../src/touch/platform.js';

class FakeNode extends EventTarget {
  constructor() {
    super();
    this.children = [];
    this.style = { setProperty() {} };
    this.hidden = false;
    const names = new Set();
    this.classList = { add: (n) => names.add(n), remove: (n) => names.delete(n), contains: (n) => names.has(n), toggle: (n, on) => (on ? names.add(n) : names.delete(n)) };
  }
  setAttribute(k, v) {
    this[`@${k}`] = v;
  }
  removeAttribute() {}
  append(...n) {
    this.children.push(...n);
  }
  appendChild(n) {
    this.children.push(n);
    return n;
  }
  remove() {}
  setPointerCapture() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 48, bottom: 48, width: 48, height: 48 };
  }
  querySelector(q) {
    return q === '.sw-map__canvas' ? (this.sheet ??= new FakeNode()) : null;
  }
}
class FakeInputEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    for (const k of ['clientX', 'clientY', 'deltaY', 'deltaMode', 'button', 'pointerId', 'pointerType']) if (k in init) this[k] = init[k];
  }
}
const finger = (type, id, x, y) => new FakeInputEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, cancelable: true });

/** @type {FakeNode} */ let win;
/** @type {any} */ let doc;
/** @type {FakeNode} */ let chart;
beforeEach(() => {
  win = new FakeNode();
  Object.assign(win, { setTimeout: (f, ms) => setTimeout(f, ms), innerWidth: 844, innerHeight: 390, location: { reload: vi.fn() } });
  doc = new FakeNode();
  chart = new FakeNode();
  const app = new FakeNode();
  Object.assign(doc, {
    hidden: false,
    body: new FakeNode(),
    documentElement: new FakeNode(),
    app,
    createElement: () => new FakeNode(),
    createElementNS: () => new FakeNode(),
    getElementById: (id) => (id === 'app' ? app : null),
    querySelector: (q) => (q === '.sw-map' ? chart : null),
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('MouseEvent', FakeInputEvent);
  vi.stubGlobal('WheelEvent', FakeInputEvent);
  vi.stubGlobal('screen', {});
  vi.stubGlobal('history', { pushState: vi.fn() });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openChart() {
  const map = { isOpen: true, close: vi.fn() };
  const input = { mode: 'touch', virtual: { tap: vi.fn() } };
  const g = createMapGestures(/** @type {any} */ ({ systems: { map } }), /** @type {any} */ (input));
  g.update(0.016);
  const log = [];
  const sheet = chart.querySelector('.sw-map__canvas');
  for (const t of ['mousedown', 'wheel']) sheet.addEventListener(t, (e) => log.push(e));
  for (const t of ['mousemove', 'mouseup']) win.addEventListener(t, (e) => log.push(e));
  return { g, map, input, log, types: () => log.map((e) => e.type) };
}

describe('pinch to wheel', () => {
  it('is the inverse of the chart\'s own wheel zoom', () => {
    for (const ratio of [0.8, 0.97, 1, 1.04, 1.3]) expect(Math.pow(1.15, -pinchToWheel(ratio) / 100)).toBeCloseTo(ratio, 6);
  });
  it('never sends more than three notches, and nothing for nonsense', () => {
    expect(pinchToWheel(100)).toBe(-300);
    expect(pinchToWheel(0.001)).toBe(300);
    for (const r of [0, -1, NaN, Infinity]) expect(pinchToWheel(r)).toBe(0);
  });
});

describe('fingers on the chart', () => {
  it('one finger drags', async () => {
    const { log, types } = await openChart();
    chart.dispatchEvent(finger('pointerdown', 1, 100, 100));
    chart.dispatchEvent(finger('pointermove', 1, 130, 90));
    chart.dispatchEvent(finger('pointerup', 1, 130, 90));
    expect(types()).toEqual(['mousedown', 'mousemove', 'mouseup']);
    expect(log[1]).toMatchObject({ clientX: 130, clientY: 90 });
  });
  it('two fingers zoom about the point between them, then one drags on', async () => {
    const { log, types } = await openChart();
    chart.dispatchEvent(finger('pointerdown', 1, 100, 100));
    chart.dispatchEvent(finger('pointerdown', 2, 200, 100));
    expect(types()).toEqual(['mousedown', 'mouseup']);
    log.length = 0;
    chart.dispatchEvent(finger('pointermove', 2, 220, 100));
    const wheel = log.find((e) => e.type === 'wheel');
    expect(wheel).toMatchObject({ clientX: 160, clientY: 100, deltaMode: 0 });
    expect(wheel.deltaY).toBeLessThan(0); // apart: zoom in
    log.length = 0;
    chart.dispatchEvent(finger('pointerup', 2, 220, 100));
    expect(log[0]).toMatchObject({ type: 'mousedown', clientX: 100, clientY: 100 });
    chart.dispatchEvent(finger('pointercancel', 1, 100, 100));
    expect(types().at(-1)).toBe('mouseup');
  });
  it('lets go when the chart closes, and leaves a real mouse to the chart', async () => {
    const { g, map, types, log } = await openChart();
    chart.dispatchEvent(finger('pointerdown', 1, 100, 100));
    map.isOpen = false;
    g.update(0.016);
    expect(types()).toEqual(['mousedown', 'mouseup']);
    map.isOpen = true;
    log.length = 0;
    chart.dispatchEvent(new FakeInputEvent('pointerdown', { pointerId: 9, pointerType: 'mouse', clientX: 1, clientY: 1 }));
    expect(log).toEqual([]);
  });
  it('has a close and a centre button', async () => {
    const { g, map, input } = await openChart();
    const [close, centre] = g.chrome.children;
    for (const b of [close, centre]) {
      b.dispatchEvent(finger('pointerdown', 4, 20, 20));
      b.dispatchEvent(finger('pointerup', 4, 20, 20));
    }
    expect(map.close).toHaveBeenCalledOnce();
    expect(input.virtual.tap).toHaveBeenCalledWith('KeyC');
  });
});

describe('phone features are all optional', () => {
  async function platform(nav, mobile = false) {
    vi.stubGlobal('navigator', nav);
    const was = device.mobile;
    device.mobile = mobile;
    const canvas = new FakeNode();
    const ctx = {
      state: { mode: 'foot' },
      events: { on: () => () => {} },
      renderer: { domElement: canvas },
      camera: { near: 0.25, updateProjectionMatrix() {} },
      systems: { menus: { pause: vi.fn() }, save: { saveNow: vi.fn(), has: () => true } },
    };
    const input = { mode: 'touch', virtual: { releaseAll: vi.fn() } };
    const p = createPlatform(/** @type {any} */ (ctx), /** @type {any} */ (input), { dropPointers() {} });
    device.mobile = was;
    return { p, ctx, canvas };
  }
  const settle = () => new Promise((r) => setTimeout(r, 5));

  it('an iPhone page has no fullscreen, no turn lock, no wake lock: play still starts', async () => {
    const { p } = await platform({});
    expect(() => p.enterPlay()).not.toThrow();
    await settle();
    expect(p.info()).toMatchObject({ wake: false, guarded: true });
    p.dispose();
  });
  it('a refusal of each of them is ignored', async () => {
    const no = () => Promise.reject(new Error('no'));
    vi.stubGlobal('screen', { orientation: { lock: no } });
    doc.documentElement.requestFullscreen = () => Promise.resolve();
    const { p } = await platform({ wakeLock: { request: no } });
    p.enterPlay();
    await settle();
    doc.documentElement.requestFullscreen = () => {
      throw new TypeError('no');
    };
    history.pushState = () => {
      throw new Error('no');
    };
    expect(() => p.enterPlay()).not.toThrow();
    await settle();
    p.dispose();
  });

  /** The window hears the loss first, as in a page (this stand-in has no capture phase). */
  const lose = (canvas) => {
    const e = new Event('webglcontextlost');
    Object.defineProperty(e, 'target', { value: canvas });
    win.dispatchEvent(e);
    return e;
  };
  it('a lost picture saves, waits, and loads again when it is back; a second loss shows the message', async () => {
    vi.useFakeTimers();
    const store = new Map();
    vi.stubGlobal('sessionStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) });
    const { p, ctx, canvas } = await platform({}, true);
    const message = vi.fn();
    doc.app.addEventListener('webglcontextlost', message);
    expect(/** @type {any} */ (lose(canvas)).sandwakeWait).toBe(true);
    expect(ctx.systems.save.saveNow).toHaveBeenCalled();
    expect(ctx.systems.menus.pause).toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(win.location.reload).not.toHaveBeenCalled();
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    vi.advanceTimersByTime(1);
    expect(win.location.reload).toHaveBeenCalledOnce();
    expect(message).not.toHaveBeenCalled();
    lose(canvas);
    vi.advanceTimersByTime(5000);
    expect(win.location.reload).toHaveBeenCalledOnce();
    expect(message).toHaveBeenCalledOnce();
    p.dispose();
  });
});
