/**
 * Contextual first-play guidance (WP3 spec section 7).
 *
 * `tutorialReduce(state, input)` is a pure reducer: it takes game events and a per-frame
 * sample and returns the next state plus effects (`prompt`, `clear`, `toast`). The system
 * wrapper feeds it and turns the effects into `ui:prompt` (ids `tut:<step>`),
 * `ui:prompt:clear` and `ui:toast`. One prompt at a time, each visible at least 2.5 s,
 * hidden after 20 s and re-shown after 45 s without progress. Completion events skip
 * ahead past every earlier step; a completed step never returns.
 *
 * Beside the steps there is one hint, given once: the first time he moves over open sand it
 * says how to walk (the uneven walk shows at that pace only). A game saved with every step
 * done gets it too.
 * @module game/tutorial
 */
import { MOUNT_RANGE } from '../worm/wormSim.js';
import { DISMOUNT_TEXT } from './ride.js';

export const MIN_SHOW = 2.5;
export const MAX_SHOW = 20;
export const RESHOW_AFTER = 45;
export const LAST_STEP = 12;
/** The walk hint: seconds moving on sand before it comes, and how long it stays. */
export const WALK_AFTER = 1.2;
export const WALK_SHOW = 9;

/** Step names, used for prompt ids (`tut:<name>`). Index = step number. */
export const STEP_NAMES = [
  '',
  'look',
  'move',
  'sand',
  'horn',
  'wait',
  'tether',
  'steer',
  'surge',
  'breach',
  'find',
  'dismount',
  'wake',
];

/** Prompt table; `k` is a stable identity used to compare without allocating. */
const P = {
  look: { k: 'look', key: '', text: 'Move the mouse — look around' },
  walk: { k: 'walk', key: 'W A S D', text: 'Move' },
  sprint: { k: 'sprint', key: 'Shift', text: 'Run' },
  soft: { k: 'soft', key: 'C', text: 'Walk with uneven steps' },
  sand: { k: 'sand', key: '', text: 'Walk out onto open sand' },
  horn: { k: 'horn', key: 'F', text: 'Hold — stomp to call' },
  tether: { k: 'tether', key: '', text: 'Get close to the ridge behind its head' },
  speed: { k: 'speed', key: 'W S', text: 'Speed' },
  steer: { k: 'steer', key: 'A D', text: 'Steer' },
  surge: { k: 'surge', key: 'Shift', text: 'Surge' },
  breach: { k: 'breach', key: 'Space', text: 'Breach' },
  follow: { k: 'follow', key: '', text: 'Follow the diamond on the compass' },
  map: { k: 'map', key: 'M', text: 'Map' },
  slow: { k: 'slow', key: 'S', text: 'Slow down' },
  dismount: { k: 'dismount', key: 'E', text: DISMOUNT_TEXT },
  wake: { k: 'wake', key: '', text: 'Climb the plinth and wake the beacon' },
};

/** Event → the step it completes (skip-ahead advances past every earlier step). */
const COMPLETES = {
  'worm:arrive': 5,
  'ride:mount:done': 6,
  'worm:surge:start': 8,
  'worm:breach:start': 9,
  'ride:dismount': 11,
  'beacon:lit': 12,
};

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'];

/**
 * @typedef {{ step: number, done: boolean, active: boolean, t: number, acc: number,
 *   flag: boolean, shown: string|null, shownId: string|null, shownFor: number,
 *   muted: string|null, mutedFor: number, sandT: number, softT: number, soft: boolean }} TutorialState
 *   `soft`: the walk hint is through; `sandT`, `softT`: seconds moving on sand, seconds it showed
 * @typedef {{ mode: string, look: number, moved: number, surface: string, rockDistance: number,
 *   speed: number, vigor: number, steer: boolean, throttle: boolean, nearBeacon: boolean,
 *   saddleDist: number, walk?: boolean }} TutorialSample  per-frame sample; `look` in degrees, `moved` in metres
 * @typedef {{ type: 'prompt', id: string, key: string, text: string } | { type: 'clear', id: string }
 *   | { type: 'toast', text: string }} TutorialEffect
 * @typedef {{ type: 'event', name: string, payload?: any } | { type: 'tick', dt: number,
 *   sample: TutorialSample }} TutorialInput
 */

/**
 * Fresh tutorial state (or one restored from a save).
 * @param {{ step?: number, done?: boolean, soft?: boolean }} [saved]
 * @returns {TutorialState}
 */
export function initialTutorial(saved = {}) {
  return {
    step: saved.step ?? 1,
    done: !!saved.done,
    active: false,
    t: 0,
    acc: 0,
    flag: false,
    shown: null,
    shownId: null,
    shownFor: 0,
    muted: null,
    mutedFor: 0,
    sandT: 0,
    softT: 0,
    soft: !!saved.soft,
  };
}

/** @param {TutorialState} s @param {number} n */
function goTo(s, n) {
  s.step = n;
  s.t = 0;
  s.acc = 0;
  s.flag = false;
  s.muted = null;
  s.mutedFor = 0;
}

/**
 * Whether the walk hint wants the screen: he has moved over open sand, and nothing more urgent
 * is going on (no Waker about, no beacon to wake).
 * @param {TutorialState} s @param {TutorialSample} x
 */
function wantsSoft(s, x) {
  if (s.soft || s.sandT < WALK_AFTER || x.mode !== 'foot' || x.surface !== 'sand') return false;
  return (s.done || s.step === 4 || s.step === LAST_STEP) && x.saddleDist >= 999 && !x.nearBeacon;
}

/**
 * The prompt the current step wants on screen for this sample, or null.
 * @param {TutorialState} s
 * @param {TutorialSample} x
 * @returns {{ k: string, key: string, text: string } | null}
 */
export function wantedPrompt(s, x) {
  const riding = x.mode === 'riding';
  switch (s.step) {
    case 1:
      // On-foot lessons never show over a ride (e.g. a debug jump straight into riding).
      return s.t >= 1.5 && x.mode === 'foot' ? P.look : null;
    case 2:
      if (x.mode !== 'foot') return null;
      return s.acc < 6 ? P.walk : P.sprint;
    case 3:
      return x.surface === 'rock' || x.rockDistance < 40 ? P.sand : null;
    case 4:
      return x.mode === 'foot' ? P.horn : null;
    case 6:
      return s.t >= 12 && x.saddleDist > MOUNT_RANGE && !riding ? P.tether : null;
    case 7:
      if (!riding || s.t < 1.5) return null;
      return s.flag ? P.steer : P.speed;
    case 8:
      return riding ? P.surge : null;
    case 9:
      return riding && x.vigor >= 35 && x.speed >= 20 ? P.breach : null;
    case 10:
      return s.t < 6 ? P.follow : P.map;
    case 11:
      return x.speed >= 12 ? P.slow : P.dismount;
    case 12:
      // Only beside a beacon that is still asleep (not wherever the Caller got off).
      return x.mode === 'foot' && x.nearBeacon ? P.wake : null;
    default:
      return null;
  }
}

/**
 * Sample-driven step completion.
 * @param {TutorialState} s @param {TutorialSample} x @param {number} dt
 */
function progress(s, x, dt) {
  switch (s.step) {
    case 1:
      s.acc += x.look;
      if (s.acc >= 40) goTo(s, 2);
      break;
    case 2:
      s.acc += x.moved;
      if (s.acc >= 14) goTo(s, 3);
      break;
    case 3:
      if (x.surface === 'sand' && x.rockDistance >= 40) goTo(s, 4);
      break;
    case 7:
      if (x.mode === 'riding') s.acc += dt;
      if (x.throttle) s.flag = true;
      if (x.steer && s.flag && s.acc >= 8) goTo(s, 8);
      break;
    case 8:
      if (s.t >= 45) goTo(s, 9);
      break;
    case 9:
      if (s.t >= 60) goTo(s, 10);
      break;
    case 10:
      if (x.nearBeacon) goTo(s, 11);
      break;
    case 11:
      if (x.mode !== 'riding' && x.mode !== 'mounting') goTo(s, 12);
      break;
    default:
      break;
  }
}

// Failed-call toasts are emitted by the ride machine for every call (tutorial or not).
export { hornToast } from './ride.js';

const NO_EFFECTS = Object.freeze([]);
/** Effects collected by the running reducer call (created only when there is one). */
let pending = null;
/** @param {TutorialEffect} e */
function fx(e) {
  (pending ??= []).push(e);
}
/** Result object reused by in-place calls. */
const reused = { state: /** @type {any} */ (null), effects: /** @type {readonly TutorialEffect[]} */ (NO_EFFECTS) };

/**
 * Tutorial reducer. Pure by default (returns a new state); pass `into === state` to update
 * in place without allocating (the per-frame path).
 * @param {TutorialState} state
 * @param {TutorialInput} input
 * @param {TutorialState} [into] object that receives the next state (default: a copy)
 * @returns {{ state: TutorialState, effects: readonly TutorialEffect[] }}
 */
export function tutorialReduce(state, input, into) {
  pending = null;
  const s = into ? Object.assign(into, state) : { ...state };
  // Every step done: only the walk hint may still be owed.
  if (s.done && s.soft && !s.shown) return finish(s, into);
  const wasDone = s.done;
  if (wasDone && input.type === 'event' && input.name !== 'game:start') return finish(s, into);

  if (input.type === 'event') {
    const { name, payload } = input;
    if (name === 'game:start') {
      s.active = true;
      s.t = 0;
    } else if (name === 'horn:sound') {
      if (payload?.ok && s.step <= 4) goTo(s, 5);
    } else if (name === 'worm:summoned') {
      if (s.step <= 5) {
        if (s.step < 5) goTo(s, 5);
        fx({ type: 'toast', text: 'Wait. Watch the sand.' });
      }
    } else if (name === 'worm:leave') {
      if (s.step === 5 || s.step === 6) {
        goTo(s, 4);
        fx({ type: 'toast', text: 'It will come again. Stomp the sand.' });
      }
    } else if (name === 'ride:dismount' && s.step < 10) {
      // A dismount before the ride lessons are through is not the end of the ride lessons:
      // they carry on at the next mount.
    } else if (name in COMPLETES) {
      const n = COMPLETES[name];
      // The first mount: say where to go right away, not after the steer/surge/breach lessons.
      if (name === 'ride:mount:done' && s.step <= 6) fx({ type: 'toast', text: 'Ride to the diamond on the compass: a sleeping beacon.' });
      if (s.step <= n) {
        if (n === LAST_STEP) {
          s.done = true;
          const left = (payload?.total ?? 7) - (payload?.litCount ?? 1);
          if (left > 0) fx({ type: 'toast', text: `${NUMBER_WORDS[left] ?? left} remain. Call again.` });
        } else goTo(s, n + 1);
      }
    }
  } else if (input.type === 'tick' && s.active) {
    const x = input.sample;
    s.t += input.dt;
    if (!s.done) progress(s, x, input.dt);
    if (!s.soft) {
      if (x.mode === 'foot' && x.surface === 'sand' && x.speed > 0.9) s.sandT += input.dt;
      if (s.shown === P.soft.k) s.softT += input.dt;
      if ((x.walk && x.mode === 'foot') || s.softT >= WALK_SHOW) s.soft = true;
    }
  }

  // Display runs on ticks (and once on finishing): one prompt, min 2.5 s on screen,
  // hidden after 20 s, re-shown after 45 s without progress.
  const ticking = input.type === 'tick' && s.active;
  if (!ticking && (!s.done || wasDone)) return finish(s, into);
  const dt = ticking ? /** @type {any} */ (input).dt : 0;
  if (s.shown) s.shownFor += dt;
  if (s.muted) s.mutedFor += dt;
  const x = ticking ? /** @type {any} */ (input).sample : null;
  const want = !x ? null : wantsSoft(s, x) ? P.soft : s.done ? null : wantedPrompt(s, x);
  const wantKey = want ? want.k : null;

  if (s.shown && wantKey !== s.shown && (s.shownFor >= MIN_SHOW || !ticking)) {
    fx({ type: 'clear', id: /** @type {string} */ (s.shownId) });
    s.shown = null;
    s.shownId = null;
  } else if (s.shown && wantKey === s.shown && s.shownFor >= MAX_SHOW) {
    fx({ type: 'clear', id: /** @type {string} */ (s.shownId) });
    s.muted = s.shown;
    s.mutedFor = 0;
    s.shown = null;
    s.shownId = null;
  }
  if (!s.shown && want && wantKey) {
    const muted = s.muted === wantKey && s.mutedFor < RESHOW_AFTER;
    if (!muted) {
      s.muted = null;
      s.shown = wantKey;
      s.shownId = want === P.soft ? 'tut:walk' : `tut:${STEP_NAMES[s.step]}`;
      s.shownFor = 0;
      fx({ type: 'prompt', id: s.shownId, key: want.key, text: want.text });
    }
  }
  return finish(s, into);
}

/** @param {TutorialState} s @param {TutorialState|undefined} into */
function finish(s, into) {
  const effects = pending ?? NO_EFFECTS;
  pending = null;
  if (!into) return { state: s, effects };
  reused.state = s;
  reused.effects = effects;
  return reused;
}

const RAD2DEG = 180 / Math.PI;
const LOOK_RAD_PER_PX = 0.0022;

/**
 * Tutorial system: feeds events and a per-frame sample into the reducer.
 * Suspended in photo mode, on the map, paused and on the title.
 * @param {import('../main.js').Ctx} ctx
 */
export function createTutorialSystem(ctx) {
  const { events, state, world, input, settings } = ctx;
  let tut = initialTutorial();
  let photo = false;
  let lastX = state.player.position.x;
  let lastZ = state.player.position.z;
  let rockTimer = 0;
  let rockDist = 999;

  /** @type {TutorialSample} */
  const sample = {
    mode: 'title',
    look: 0,
    moved: 0,
    surface: 'rock',
    rockDistance: 999,
    speed: 0,
    vigor: 100,
    steer: false,
    throttle: false,
    nearBeacon: false,
    saddleDist: 999,
    walk: false,
  };

  /** @param {TutorialEffect[]} effects */
  function run(effects) {
    for (const e of effects) {
      if (e.type === 'prompt') events.emit('ui:prompt', { id: e.id, key: e.key, text: e.text });
      else if (e.type === 'clear') events.emit('ui:prompt:clear', { id: e.id });
      else events.emit('ui:toast', { text: e.text });
    }
  }

  /** @param {TutorialInput} inp */
  function feed(inp) {
    run(tutorialReduce(tut, inp, tut).effects);
  }
  /** @type {TutorialInput} */
  const tick = { type: 'tick', dt: 0, sample };

  const names = [
    'game:start',
    'horn:sound',
    'worm:summoned',
    'worm:arrive',
    'worm:leave',
    'ride:mount:done',
    'worm:surge:start',
    'worm:breach:start',
    'ride:dismount',
    'beacon:lit',
  ];
  const offs = names.map((name) => events.on(name, (payload) => feed({ type: 'event', name, payload })));
  offs.push(
    events.on('game:start', () => {
      lastX = state.player.position.x;
      lastZ = state.player.position.z;
    }),
    events.on('player:teleport', () => {
      lastX = state.player.position.x;
      lastZ = state.player.position.z;
    }),
    events.on('ui:photo', (p) => {
      photo = !!p?.on;
    })
  );

  function nearKnownBeacon(px, pz) {
    for (const b of state.objectives.beacons) {
      if (b.known && !b.lit && Math.hypot(b.x - px, b.z - pz) < 150) return true;
    }
    return false;
  }

  return {
    /** @returns {{ step: number, done: boolean, soft: boolean }} persisted part of the state */
    getState: () => ({ step: tut.step, done: tut.done, soft: tut.soft }),
    /** @param {{ step: number, done: boolean, soft?: boolean }} saved */
    setState(saved) {
      tut = initialTutorial(saved);
    },
    /** @param {number} dt */
    update(dt) {
      const m = state.mode;
      if ((tut.done && tut.soft && !tut.shown) || photo || (m !== 'foot' && m !== 'riding' && m !== 'mounting')) return;
      const p = state.player;
      const w = state.worm;
      const riding = m === 'riding' || m === 'mounting';
      const px = riding && w.present ? w.saddle.x : p.position.x;
      const pz = riding && w.present ? w.saddle.z : p.position.z;
      const sens = settings.get('mouseSensitivity') || 1;
      sample.mode = m;
      sample.look = (Math.abs(input.look.dx) + Math.abs(input.look.dy)) * LOOK_RAD_PER_PX * sens * RAD2DEG;
      sample.moved = riding ? 0 : Math.min(2, Math.hypot(px - lastX, pz - lastZ));
      lastX = px;
      lastZ = pz;
      sample.surface = p.surface;
      rockTimer -= dt;
      if (rockTimer <= 0 && (tut.step === 3 || tut.step === 4)) {
        rockTimer = 0.5;
        rockDist = world.rockDistance(p.position.x, p.position.z);
      }
      sample.rockDistance = rockDist;
      sample.speed = riding ? w.speed : Math.hypot(p.velocity.x, p.velocity.z);
      sample.vigor = w.vigor;
      sample.steer = input.down('KeyA') || input.down('KeyD');
      sample.throttle = input.down('KeyW') || input.down('KeyS');
      sample.nearBeacon = !tut.soft || tut.step === 10 || tut.step === 12 ? nearKnownBeacon(px, pz) : false;
      sample.saddleDist = w.present ? Math.hypot(w.saddle.x - p.position.x, w.saddle.z - p.position.z) : 999;
      sample.walk = !!input.walk;
      tick.dt = dt;
      feed(tick);
    },
    dispose() {
      for (const off of offs) off();
    },
  };
}
