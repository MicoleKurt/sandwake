/** Virtual keys, taps, the stick and the look in `src/core/input.js` (docs/specs/mobile.md 2.1). */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createKeyState, decideInputMode, createInputSystem } from '../src/core/input.js';

const DT = 1 / 60;

describe('virtual keys: frame edges', () => {
  it('a press is `pressed` for one frame and `down` until the release', () => {
    const k = createKeyState();
    k.update(0);
    k.virtual.press('KeyF');
    expect(k.pressed('KeyF')).toBe(false); // not before the next frame starts
    k.update(DT);
    expect([k.pressed('KeyF'), k.down('KeyF'), k.released('KeyF')]).toEqual([true, true, false]);
    k.update(2 * DT);
    expect([k.pressed('KeyF'), k.down('KeyF')]).toEqual([false, true]);
    k.virtual.release('KeyF');
    k.update(3 * DT);
    expect([k.released('KeyF'), k.down('KeyF')]).toEqual([true, false]);
    k.update(4 * DT);
    expect(k.released('KeyF')).toBe(false);
  });

  it('`held` counts from the press and is 0 after the release', () => {
    const k = createKeyState();
    k.update(1);
    k.virtual.press('KeyF');
    k.update(2.8);
    expect(k.held('KeyF')).toBeCloseTo(1.8);
    k.virtual.release('KeyF');
    expect(k.held('KeyF')).toBe(0);
  });

  it('a press and release between two frames still gives both edges', () => {
    const k = createKeyState();
    k.update(0);
    k.virtual.press('KeyE');
    k.virtual.release('KeyE');
    k.update(DT);
    expect([k.pressed('KeyE'), k.released('KeyE'), k.down('KeyE')]).toEqual([true, true, false]);
  });

  it('pressing a held key again gives no second edge', () => {
    const k = createKeyState();
    k.virtual.press('KeyF');
    k.update(0);
    k.virtual.press('KeyF');
    k.update(DT);
    expect(k.pressed('KeyF')).toBe(false);
  });

  it('a tap is down for one frame and up at the start of the second', () => {
    const k = createKeyState();
    k.update(0);
    k.virtual.tap('Space');
    k.update(DT);
    expect([k.pressed('Space'), k.down('Space'), k.released('Space')]).toEqual([true, true, false]);
    k.update(2 * DT);
    expect([k.pressed('Space'), k.down('Space'), k.released('Space')]).toEqual([false, false, true]);
    k.update(3 * DT);
    expect(k.released('Space')).toBe(false);
    k.virtual.tap('Space'); // and it can be tapped again
    k.update(4 * DT);
    expect(k.pressed('Space')).toBe(true);
  });

  it('a virtual release leaves a real key alone', () => {
    const k = createKeyState();
    k.press('KeyF');
    k.update(0);
    k.virtual.release('KeyF');
    expect(k.down('KeyF')).toBe(true);
  });
});

describe('virtual stick', () => {
  it('is analog, clamped to length 1, and adds to the keyboard', () => {
    const k = createKeyState();
    k.virtual.setStick(0.3, 0.4, true);
    k.update(0);
    expect(k.move.x).toBeCloseTo(0.3);
    expect(k.move.y).toBeCloseTo(0.4);
    k.virtual.setStick(3, 4, true);
    k.update(DT);
    expect(k.move.x).toBeCloseTo(0.6);
    expect(k.move.y).toBeCloseTo(0.8);
    k.press('KeyW');
    k.update(2 * DT);
    expect(Math.hypot(k.move.x, k.move.y)).toBeCloseTo(1);
  });

  it('answers `down` for W A S D past the threshold, without edges', () => {
    const k = createKeyState();
    k.virtual.setStick(-0.5, 0.2, true);
    k.update(0);
    expect(['KeyA', 'KeyD', 'KeyW', 'KeyS'].map(k.down)).toEqual([true, false, false, false]);
    expect(k.pressed('KeyA')).toBe(false);
    expect(k.held('KeyA')).toBe(0);
    k.virtual.setStick(0.5, -0.5, true);
    expect(['KeyA', 'KeyD', 'KeyW', 'KeyS'].map(k.down)).toEqual([false, true, false, true]);
  });

  it('stops dead when the finger lifts', () => {
    const k = createKeyState();
    k.virtual.setStick(1, 0, true);
    k.update(0);
    k.virtual.setStick(0, 0, false);
    k.update(DT);
    expect(k.move).toEqual({ x: 0, y: 0 });
    expect(k.down('KeyD')).toBe(false);
  });
});

describe('releaseAll', () => {
  it('lets go of virtual keys, taps and the stick, and keeps real keys', () => {
    const k = createKeyState();
    k.press('KeyW');
    k.virtual.press('ShiftLeft');
    k.virtual.tap('Space');
    k.virtual.setStick(1, 0, true);
    k.update(0);
    k.virtual.releaseAll();
    k.update(DT);
    expect(k.virtualKeys()).toEqual([]);
    expect(k.keys()).toEqual(['KeyW']);
    expect([k.released('ShiftLeft'), k.released('Space')]).toEqual([true, true]);
    expect(k.move).toEqual({ x: 0, y: 1 });
    k.update(2 * DT);
    expect(k.released('Space')).toBe(false); // the ended tap does not fire twice
  });

  it('releaseEverything (window blur) drops real keys too', () => {
    const k = createKeyState();
    k.press('KeyW');
    k.virtual.press('KeyF');
    k.releaseEverything();
    k.update(0);
    expect(k.keys()).toEqual([]);
    expect(k.virtualKeys()).toEqual([]);
  });
});

describe('which mode a lock request uses', () => {
  const at = (o) => decideInputMode({ touchFlag: null, lastGesture: '', touchFirst: false, ...o });
  it('is keyboard and mouse on a PC', () => {
    expect(at({})).toBe('kbm');
    expect(at({ lastGesture: 'mouse' })).toBe('kbm');
    expect(at({ lastGesture: 'key', touchFirst: true })).toBe('kbm');
  });
  it('follows the finger, and the URL flag wins', () => {
    expect(at({ lastGesture: 'touch' })).toBe('touch');
    expect(at({ touchFirst: true })).toBe('touch');
    expect(at({ lastGesture: 'pen' })).toBe('kbm');
    expect(at({ lastGesture: 'touch', touchFlag: false })).toBe('kbm');
    expect(at({ lastGesture: 'mouse', touchFlag: true })).toBe('touch');
  });
  it('is touch on a touch screen without pointer lock, whatever the last gesture', () => {
    const ipad = { touch: true, touchFirst: true, canLock: false };
    for (const lastGesture of ['', 'key', 'mouse', 'pen', 'touch']) expect(at({ ...ipad, lastGesture })).toBe('touch');
    expect(at({ ...ipad, lastGesture: 'key', touchFlag: false })).toBe('kbm');
    // A Windows touch laptop has pointer lock; a PC without a touch screen never gets touch.
    expect(at({ touch: true, canLock: true, lastGesture: 'mouse' })).toBe('kbm');
    expect(at({ touch: false, canLock: false, lastGesture: 'key' })).toBe('kbm');
  });
});

describe('createInputSystem on a PC (no touch screen)', () => {
  /** @type {Record<string, Function[]>} */
  let heard;
  let ctx;
  let input;
  const fire = (name, e) => {
    for (const fn of heard[name] ?? []) fn({ target: null, isTrusted: true, preventDefault() {}, ...e });
  };
  beforeEach(() => {
    heard = {};
    const target = {
      addEventListener: (n, fn) => (heard[n] ??= []).push(fn),
      removeEventListener: (n, fn) => (heard[n] = (heard[n] ?? []).filter((f) => f !== fn)),
    };
    vi.stubGlobal('window', { ...target });
    vi.stubGlobal('document', { ...target, pointerLockElement: null, documentElement: { setAttribute() {}, removeAttribute() {} } });
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    ctx = { renderer: { domElement: {}, capabilities: {} }, state: { mode: 'foot' }, events: { emit: vi.fn(), on: () => () => {} }, quality: {}, systems: {} };
    input = createInputSystem(ctx);
  });
  afterEach(() => {
    input.dispose();
    vi.unstubAllGlobals();
  });
  const tapKey = (code, t) => {
    fire('keydown', { code });
    input.update(DT, t);
    fire('keyup', { code });
    input.update(DT, t + DT);
  };

  it('stays in keyboard and mouse mode', () => {
    expect(input.mode).toBe('kbm');
    expect(ctx.events.emit).not.toHaveBeenCalledWith('input:mode', expect.anything());
  });

  it('C toggles the walk once per press, on foot only', () => {
    expect(input.walk).toBe(false);
    tapKey('KeyC', 1);
    expect(input.walk).toBe(true);
    input.update(DT, 1.1); // no key: no change
    expect(input.walk).toBe(true);
    tapKey('KeyC', 2);
    expect(input.walk).toBe(false);
    ctx.state.mode = 'map'; // the chart reads C itself
    tapKey('KeyC', 3);
    ctx.state.mode = 'riding';
    tapKey('KeyC', 4);
    expect(input.walk).toBe(false);
  });

  it('addLook lands in the next frame only, summed', () => {
    input.virtual.addLook(3, -2);
    input.virtual.addLook(1, 1);
    input.update(DT, 1);
    expect(input.look).toEqual({ dx: 4, dy: -1 });
    input.update(DT, 2);
    expect(input.look).toEqual({ dx: 0, dy: 0 });
  });

  it('a window blur releases what is held', () => {
    fire('keydown', { code: 'KeyW' });
    input.update(DT, 1);
    expect(input.move.y).toBe(1);
    fire('blur', {});
    input.update(DT, 2);
    expect(input.move.y).toBe(0);
    expect(input.down('KeyW')).toBe(false);
  });
});
