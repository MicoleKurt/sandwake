/**
 * The touch runtime (docs/specs/mobile.md 0.3): created by `createInputSystem` when the
 * device has a touch screen (or with `?touch=1`), updated first in every frame by
 * `input.update`, so what the fingers did is folded into `ctx.input` before any system reads
 * it. Composes the on-screen controls, the platform handling, the chart gestures and the
 * touch wording of prompts.
 *
 * On a PC with no touch screen this module is imported but `createTouchRuntime` is never
 * called: no DOM is added and no listener is installed.
 * @module touch/index
 */
import { device } from '../core/device.js';
import { createControls } from './controls.js';
import { createPlatform } from './platform.js';
import { createMapGestures } from './mapGestures.js';
import { touchPrompt } from './prompts.js';

/**
 * Rewrite `ui:prompt` payloads to touch wording while they are being delivered, and keep
 * track of which prompts are up. Must be created before the HUD subscribes (the input system
 * is the first system, and the bus calls listeners in subscription order).
 * @param {{ on: (name: string, fn: (p?: any) => void) => () => void, emit: (name: string, p?: any) => void }} events
 * @param {() => boolean} isTouch
 */
export function createPromptRewriter(events, isTouch) {
  /** Active prompts by id, newest last, as they were emitted (original wording). */
  /** @type {Map<string, { id: string, key: string, text: string }>} */
  const active = new Map();
  let replaying = false;
  const offs = [
    events.on('ui:prompt', (p) => {
      if (!p || !p.id) return;
      if (!replaying) {
        active.delete(p.id);
        active.set(p.id, { id: p.id, key: p.key ?? '', text: p.text ?? '' });
      }
      if (!isTouch() || Object.isFrozen(p)) return;
      const original = p.text;
      const touch = touchPrompt(p).text;
      if (touch === original) return;
      // The HUD copies the fields when it stores the prompt, and some emitters reuse one
      // object: swap the text for the length of this emit only.
      p.text = touch;
      queueMicrotask(() => {
        if (p.text === touch) p.text = original;
      });
    }),
    events.on('ui:prompt:clear', (p) => {
      if (p && p.id) active.delete(p.id);
    }),
  ];
  return {
    active,
    /** The prompt the HUD is showing: gameplay prompts outrank tutorial ones, newest wins. */
    top() {
      let game = null;
      let tut = null;
      for (const e of active.values()) {
        if (e.id.startsWith('tut:')) tut = e;
        else game = e;
      }
      return game ?? tut;
    },
    /** Send the active prompts again, so the HUD shows them in the wording of the new mode. */
    replay() {
      replaying = true;
      try {
        for (const p of [...active.values()]) events.emit('ui:prompt', { id: p.id, key: p.key, text: p.text });
      } finally {
        replaying = false;
      }
    },
    dispose() {
      for (const off of offs) off();
    },
  };
}

/**
 * What E would do right now, as the word on the Use button, or '' when it does nothing.
 * Only the prompts of the systems that act on E count (`tether` and `dismount` in
 * game/ride.js, `beacon` in world/beacons.js): a tutorial line can outlast its moment.
 * With the hooks and a spire both in reach a press throws the hooks, so that word wins.
 * @param {{ has: (id: string) => boolean }} active prompts on screen, by id
 * @param {string} mode `ctx.state.mode`
 */
export function useWord(active, mode) {
  if (mode === 'foot') return active.has('tether') ? 'Hook' : active.has('beacon') ? 'Wake' : '';
  if (mode === 'riding') return active.has('dismount') ? 'Dismount' : '';
  return '';
}

/**
 * @param {import('../main.js').Ctx} ctx
 * @param {import('../core/input.js').Input} input
 * @param {{ state: () => { mode: string, stick: { x: number, y: number, active: boolean }, held: string[] },
 *   setMode: (m: 'kbm'|'touch') => void }} host  what the input system lends the runtime
 */
export function createTouchRuntime(ctx, input, host) {
  const isTouch = () => input.mode === 'touch';
  const prompts = createPromptRewriter(ctx.events, isTouch);
  const controls = createControls(ctx, input);
  const map = createMapGestures(ctx, input);
  const platform = createPlatform(ctx, input, {
    dropPointers() {
      controls.dropPointers();
      map.drop();
    },
  });
  platform.guardSurface(controls.root);
  platform.guardSurface(map.chrome);

  const offMode = ctx.events.on('input:mode', () => prompts.replay());

  if (ctx.debug) {
    /** `?debug=1`: the surface the test harness presses through (spec 2.9). */
    /** @type {any} */ (ctx.debug).touch = {
      /** Switch touch mode without a gesture. @param {boolean} [on] */
      force(on = true) {
        host.setMode(on ? 'touch' : 'kbm');
        if (on && (ctx.state.mode === 'foot' || ctx.state.mode === 'riding' || ctx.state.mode === 'mounting')) input.locked = true;
      },
      layout: () => ({ ...controls.layout(), chart: map.layout(), safe: { ...device.safe } }),
      state: () => {
        const s = host.state();
        return { mode: s.mode, stick: { x: s.stick.x, y: s.stick.y, sprint: controls.stickState().sprint }, pointers: controls.pointers(), held: s.held, platform: platform.info(), prompt: prompts.top() };
      },
    };
  }

  return {
    /** Fullscreen, landscape lock, wake lock, history guard: from `requestLock()` in touch mode. */
    enterPlay: () => platform.enterPlay(),
    /** Release every pointer the runtime holds. */
    dropPointers() {
      controls.dropPointers();
      map.drop();
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      platform.update(dt, t);
      if (isTouch()) {
        // What the prompt on screen is about: the Use button's word and the pulsing control.
        const top = prompts.top();
        const tp = top ? touchPrompt(top) : null;
        controls.setHints({ useLabel: useWord(prompts.active, ctx.state.mode), control: tp?.control ?? null, swipe: !!tp?.swipe });
      }
      controls.update(dt, t);
      map.update(dt);
    },
    dispose() {
      offMode();
      prompts.dispose();
      controls.dispose();
      map.dispose();
      platform.dispose();
      if (ctx.debug) delete (/** @type {any} */ (ctx.debug).touch);
    },
  };
}
