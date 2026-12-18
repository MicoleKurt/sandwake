/**
 * Original generative score (WP3). Built from the game's own acoustics: a just-intonation
 * overtone mode on D (the Caller's horn series), a 7/4 frame-drum pulse grouped 2+2+3 at a
 * constant 56 BPM, a reed lead that plays sparse generated phrases around one fixed theme,
 * and intensity layers driven by the game state. Tempo never changes; intensity changes
 * density, so every transition is seamless.
 *
 * Pure parts (mode, theme, phrase generator, patterns, intensity, scheduler catch-up) are
 * named exports for the tests; `createMusic` is the WebAudio side and also works on an
 * `OfflineAudioContext` (the dev render check).
 * @module audio/music
 */
import { mulberry32 } from '../core/rng.js';
import { D1, P, clamp, dbToGain, gainNode, biquad, loopSource, randomLfo, AUDIO_BUDGETS } from './synths.js';

// ---------------------------------------------------------------------------------------------
// Pure material
// ---------------------------------------------------------------------------------------------

/** "Waker mode": overtone scale on D, degrees 0..6 as ratios (11/8 and 13/8 sit between keys). */
export const MODE_RATIOS = Object.freeze([1, 9 / 8, 5 / 4, 11 / 8, 3 / 2, 13 / 8, 7 / 4]);

/** Root registers, Hz. */
export const ROOTS = Object.freeze({ D2: 73.416, D3: 146.832, D4: 293.664, D5: 587.328 });

/**
 * Frequency of a mode degree; degrees outside 0..6 move by octaves.
 * @param {number} deg integer degree @param {number} rootHz
 * @returns {number} Hz
 */
export function degreeHz(deg, rootHz) {
  const oct = Math.floor(deg / 7);
  const i = deg - oct * 7;
  return rootHz * MODE_RATIOS[i] * Math.pow(2, oct);
}

/** Tempo: quarter = 60/56 s, 14 eighth-steps per 7/4 bar (7.5 s). */
export const BPM = 56;
export const STEP = 60 / BPM / 2;
export const BAR_STEPS = 14;
/** Group starts (2+2+3 quarters) in eighth-steps. */
export const GROUP_STARTS = Object.freeze([0, 4, 8]);

/** @typedef {{deg: number, dur: number}} Note  dur in eighths */

/** The only fixed melody: Call then Answer. Its first interval (D up to A) is the horn call. */
export const THEME = Object.freeze({
  call: Object.freeze([
    { deg: 0, dur: 4 },
    { deg: 4, dur: 2 },
    { deg: 6, dur: 6 },
    { deg: 4, dur: 2 },
  ]),
  answer: Object.freeze([
    { deg: 5, dur: 2 },
    { deg: 4, dur: 2 },
    { deg: 2, dur: 3 },
    { deg: 1, dur: 1 },
    { deg: 0, dur: 6 },
  ]),
});

/**
 * Weighted choice.
 * @template T @param {() => number} rng @param {T[]} items @param {number[]} weights
 * @returns {T}
 */
function pick(rng, items, weights) {
  let total = 0;
  for (const w of weights) total += w;
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r < 0) return items[i];
  }
  return items[items.length - 1];
}

const FINAL_DEGS = [0, 4, 7];

/**
 * Repair pass (rules 4 and 5): a degree 3 must be approached by step and resolve up to 4,
 * else it becomes 4; the final note lasts 6–8 eighths on degree 0, 4 or 7.
 * @param {Note[]} notes @param {() => number} rng
 */
function repair(notes, rng) {
  const last = notes[notes.length - 1];
  let best = FINAL_DEGS[0];
  for (const d of FINAL_DEGS) if (Math.abs(d - last.deg) < Math.abs(best - last.deg)) best = d;
  last.deg = best;
  if (last.dur < 6 || last.dur > 8) last.dur = 6 + Math.floor(rng() * 3);
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (let i = 0; i < notes.length; i++) {
      if (notes[i].deg !== 3) continue;
      const byStep = i > 0 && Math.abs(notes[i - 1].deg - 3) === 1;
      const resolves = i + 1 < notes.length && notes[i + 1].deg === 4;
      if (!byStep || !resolves) {
        notes[i].deg = 4;
        changed = true;
      }
    }
    if (!changed) break;
  }
}

/**
 * Generate a lead phrase (spec 3.2): half the time a variation of the theme's Call or
 * Answer, else a free phrase built from the mode's melodic rules.
 * @param {() => number} rng uniform [0, 1)
 * @param {number} intensity 0..1 (denser rhythm when high)
 * @returns {{kind: 'theme'|'free', notes: Note[]}}
 */
export function genPhrase(rng, intensity = 0.5) {
  /** @type {Note[]} */
  let notes;
  let kind;
  if (rng() < 0.5) {
    kind = 'theme';
    notes = (rng() < 0.5 ? THEME.call : THEME.answer).map((n) => ({ deg: n.deg, dur: n.dur }));
    const op = Math.floor(rng() * 4);
    if (op === 0) {
      const t = [-2, -1, 1, 2][Math.floor(rng() * 4)];
      for (const n of notes) n.deg += t;
    } else if (op === 1) {
      const durs = notes.map((n) => n.dur).reverse();
      notes.forEach((n, i) => (n.dur = durs[i]));
    } else if (op === 2) notes.shift();
    else notes.pop();
  } else {
    kind = 'free';
    const len = 3 + Math.floor(rng() * 4);
    const durW = intensity > 0.6 ? [4, 4, 1, 1] : [3, 4, 2, 1];
    let deg = pick(rng, [0, 4, 6], [5, 3, 2]);
    notes = [{ deg, dur: pick(rng, [1, 2, 3, 4], durW) }];
    let lastMove = 0;
    for (let i = 1; i < len; i++) {
      const prev = deg;
      let mv;
      if (prev === 3) mv = 1; // the 11th partial resolves up
      else if (Math.abs(lastMove) >= 3) mv = -Math.sign(lastMove);
      else mv = pick(rng, [-2, -1, 1, 2, 4], [2, 5, 5, 2, 1]);
      deg = Math.max(-3, Math.min(9, prev + mv));
      if (deg === 3 && Math.abs(deg - prev) !== 1) deg = 4;
      lastMove = deg - prev;
      notes.push({ deg, dur: pick(rng, [1, 2, 3, 4], durW) });
    }
  }
  repair(notes, rng);
  return { kind, notes };
}

/** Frame-drum patterns, 14 eighth-steps (D dum, t tek, k ka). */
export const DRUMS = Object.freeze({
  foot: 'D.......t.....',
  approach: 'DD............',
  riding: 'D..tD.t.D.t.kt',
  surge: 'D.ktD.tkD.tDkt',
});

/** Riding pluck line on eighths (degrees of the D2 root; null = rest). */
export const PLUCK_LINE = Object.freeze([0, null, 4, null, 0, null, 6, null, 0, null, 4, null, 7, null]);

/**
 * @typedef {Object} ScoreState
 * @property {string} mode           ctx.state.mode
 * @property {string} [wormPhase]
 * @property {number} [wormDist]     metres from the player
 * @property {number} [speed]        ridden speed, m/s
 * @property {boolean} [surging]
 * @property {boolean} [finale]
 */

/**
 * Target musical intensity 0..1 for a game state (spec 3.3).
 * @param {ScoreState} s
 * @returns {number}
 */
export function targetIntensity(s) {
  if (s.finale) return 1;
  if (s.surging || s.wormPhase === 'breach') return 0.9;
  switch (s.mode) {
    case 'title':
      return 0.1;
    case 'mounting':
      return 0.5;
    case 'riding':
      return 0.55 + 0.15 * clamp((s.speed ?? 0) / 28);
    default:
      if (s.wormPhase === 'approach' || s.wormPhase === 'circle') return 0.2 + 0.25 * (1 - clamp((s.wormDist ?? 1e9) / 600));
      return 0.2;
  }
}

/**
 * Arrangement level (column of the layer table) for a game state; paused/map keep `prev`.
 * @param {ScoreState} s @param {string} [prev]
 * @returns {'title'|'foot'|'approach'|'riding'|'surge'|'finale'}
 */
export function scoreLevel(s, prev = 'foot') {
  if (s.finale) return 'finale';
  if (s.mode === 'paused' || s.mode === 'map') return /** @type {any} */ (prev);
  if (s.mode === 'title') return 'title';
  if (s.surging || s.wormPhase === 'breach') return 'surge';
  if (s.mode === 'riding' || s.mode === 'mounting') return 'riding';
  if ((s.wormPhase === 'approach' || s.wormPhase === 'circle') && (s.wormDist ?? 1e9) < 600) return 'approach';
  return 'foot';
}

/** Layer gains (dB) and switches per level (spec 3.3 table). */
export const LAYERS = Object.freeze({
  title: { drone: -20, air: -26, drum: false, lead: 'theme', pluck: false, shaker: false, pad: false },
  foot: { drone: -20, air: -28, drum: true, lead: 'D3', pluck: false, shaker: false, pad: false },
  approach: { drone: -18, air: -28, drum: true, lead: null, pluck: false, shaker: false, pad: false },
  riding: { drone: -18, air: -30, drum: true, lead: 'D4', pluck: true, shaker: false, pad: false },
  surge: { drone: -16, air: -30, drum: true, lead: 'long', pluck: true, shaker: true, pad: true },
  finale: { drone: -14, air: -26, drum: true, lead: null, pluck: false, shaker: false, pad: false },
});

/**
 * Whole-score trim per level, dB. On foot the score sits under the footsteps and the wind
 * bed (−5 dB); every other level plays at the layer table's levels.
 */
export const LEVEL_TRIM_DB = Object.freeze({ title: 0, foot: -5, approach: 0, riding: 0, surge: 0, finale: 0 });

/**
 * Reed lead level (dB) and brightness, and the frame drum's tek level (dB), per level. On foot
 * the lead is softer and darker and the tek quieter, so the score stays out of the 1–4 kHz
 * band where footsteps are heard (the render check measures this).
 */
export const LEAD_TONE = Object.freeze({ default: { db: -22, bright: 1, tek: 0 }, foot: { db: -28, bright: 0, tek: -6 } });

/**
 * Pluck partial count: the upper partials are masked by a storm or a surge, so drop them.
 * @param {number} budgetPartials @param {boolean} masked
 * @returns {number}
 */
export const pluckPartials = (budgetPartials, masked) => (masked ? Math.min(4, budgetPartials) : budgetPartials);

/** Pluck partials stop after this many decay time constants (−35 dB). */
export const PLUCK_TAUS = 4;

/**
 * Seeded generator for one bar, so any bar is reproducible.
 * @param {number} seed @param {number} bar
 * @returns {() => number}
 */
export function barRng(seed, bar) {
  return mulberry32((seed ^ Math.imul(bar + 1, 0x9e3779b1)) >>> 0);
}

/**
 * Scheduler catch-up: after a stall, jump to the next step boundary at or after `now` and
 * drop the missed steps (never burst them).
 * @param {number} next time of the next unscheduled step @param {number} now @param {number} step
 * @returns {{next: number, skipped: number}}
 */
export function catchUp(next, now, step) {
  if (next >= now) return { next, skipped: 0 };
  const skipped = Math.ceil((now - next) / step - 1e-9);
  return { next: next + skipped * step, skipped };
}

/**
 * Rest after a phrase, in eighth-steps: `lerp(3, 0.5, intensity)` bars ± 50 % (×1.5 at night).
 * @param {() => number} rng @param {number} intensity @param {boolean} night
 * @returns {number}
 */
export function restSteps(rng, intensity, night) {
  const bars = (3 + (0.5 - 3) * clamp(intensity)) * (0.5 + rng()) * (night ? 1.5 : 1);
  return Math.max(2, Math.round(bars * BAR_STEPS));
}

/**
 * Finale timeline switches at `e` seconds after `game:complete` (90 s total).
 * @param {number} e
 * @returns {{drums: boolean, shaker: boolean, pad: boolean, done: boolean}}
 */
export function finaleStage(e) {
  return { drums: e >= 8 && e < 68, shaker: e >= 38 && e < 68, pad: e >= 38 && e < 74, done: e >= 90 };
}

/** Night: day fraction outside 0.23–0.77. @param {number} t */
export const isNight = (t) => t < 0.23 || t > 0.77;

// ---------------------------------------------------------------------------------------------
// WebAudio side
// ---------------------------------------------------------------------------------------------

const REED_HARMONICS = [0, 1, 0.08, 0.55, 0.05, 0.3, 0.04, 0.16, 0.03, 0.09];

/**
 * Generative score. `out` is the score's fade gain (connect it to the score bus).
 * With `ac === null` it is an inert stub.
 * @param {BaseAudioContext|null} ac
 * @param {{ kit: ReturnType<import('./synths.js').createKit>, sendLong: AudioNode, budget?: object, seed?: number }} [opts]
 */
export function createMusic(ac, opts) {
  if (!ac || !opts) return { update() {}, out: null, running: false, setActive() {}, finale() {}, muteLead() {}, dispose() {} };
  const kit = opts.kit;
  let budget = opts.budget ?? AUDIO_BUDGETS.medium;
  const seed = opts.seed ?? 0x51ade;
  const out = gainNode(ac, 1);
  /** Level trim (LEVEL_TRIM_DB); the groups and the finale feed it, `out` stays the fade. */
  const trim = gainNode(ac, 1);
  trim.connect(out);
  let trimSent = 0;
  const leadSend = gainNode(ac, 0.35);
  leadSend.connect(opts.sendLong);
  /** The finale theme has its own destination: the finale mutes the generative lead group. */
  const finLead = gainNode(ac, 1);
  finLead.connect(trim);
  finLead.connect(leadSend);
  const drumSend = gainNode(ac, 0.15);
  drumSend.connect(opts.sendLong);

  /** Layer group gains (ramped: tau 2.5 s up, 5 s down). */
  const G = {
    drone: gainNode(ac, 0),
    air: gainNode(ac, 0),
    drum: gainNode(ac, 0),
    lead: gainNode(ac, 0),
    pluck: gainNode(ac, 0),
    shaker: gainNode(ac, 0),
    pad: gainNode(ac, 0),
  };
  /** JS-side estimate of each group's current gain, to skip scheduling inaudible layers. */
  const cur = { drone: 0, air: 0, drum: 0, lead: 0, pluck: 0, shaker: 0, pad: 0 };
  const tgt = { drone: 0, air: 0, drum: 0, lead: 0, pluck: 0, shaker: 0, pad: 0 };
  /** Last target/tau sent to each group, so automation is only rescheduled on change. */
  const sentT = { drone: -1, air: -1, drum: -1, lead: -1, pluck: -1, shaker: -1, pad: -1 };
  const sentTau = { drone: 0, air: 0, drum: 0, lead: 0, pluck: 0, shaker: 0, pad: 0 };
  for (const k of Object.keys(G)) G[k].connect(trim);
  G.drum.connect(drumSend);
  G.lead.connect(leadSend);

  const reedWave = ac.createPeriodicWave(new Float32Array(REED_HARMONICS.length), Float32Array.from(REED_HARMONICS));

  /** @type {AudioScheduledSourceNode[]} */
  let persistent = [];
  /** @type {{droneLP: BiquadFilterNode, tri: GainNode, tension: GainNode}|null} */
  let pers = null;

  function startPersistent() {
    const t = ac.currentTime;
    const src = (s) => (persistent.push(s), s);
    const osc = (type, f, det = 0) => {
      const o = ac.createOscillator();
      o.type = type;
      o.frequency.value = f;
      o.detune.value = det;
      o.start(t);
      return src(o);
    };
    // Drone.
    osc('sine', D1).connect(gainNode(ac, dbToGain(-14) * 2)).connect(G.drone);
    const droneLP = biquad(ac, 'lowpass', 240, 1);
    osc('sawtooth', 73.416, -3).connect(gainNode(ac, 0.25)).connect(droneLP);
    osc('sawtooth', 73.416, 3).connect(gainNode(ac, 0.25)).connect(droneLP);
    droneLP.connect(G.drone);
    const tri = gainNode(ac, dbToGain(-30));
    osc('triangle', 110.124).connect(tri).connect(G.drone);
    // Air: pitched breath on partials 8, 12, 16 (+10, 14 on Ultra), tension 11 and 13 in storms.
    const np = src(loopSource(kit, kit.pink, t));
    const bands = budget.airBands >= 5 ? [8, 10, 12, 14, 16] : budget.airBands > 0 ? [8, 12, 16] : [];
    for (const n of bands) {
      const g = gainNode(ac, 1);
      persistent.push(randomLfo(kit, g.gain, 0.05, 0.5, t));
      np.connect(biquad(ac, 'bandpass', P(n), 40)).connect(g).connect(gainNode(ac, 6)).connect(G.air);
    }
    const tension = gainNode(ac, 0);
    for (const n of [11, 13]) np.connect(biquad(ac, 'bandpass', P(n), 40)).connect(gainNode(ac, 6)).connect(tension);
    tension.connect(G.air);
    pers = { droneLP, tri, tension };
    tensionOn = false;
  }

  /** Pad (partials 8, 9, 10, 12, 14 with ±2-cent twins): oscillators run only while audible. */
  let pad = /** @type {OscillatorNode[]|null} */ (null);
  const padSum = gainNode(ac, dbToGain(-24) / 5);
  padSum.connect(G.pad);
  function padOn() {
    if (pad) return;
    pad = [];
    for (const n of [8, 9, 10, 12, 14]) {
      for (const det of [-2, 2]) {
        const o = ac.createOscillator();
        o.frequency.value = P(n);
        o.detune.value = det;
        o.connect(padSum);
        o.start();
        pad.push(o);
      }
    }
  }
  function padOff() {
    if (!pad) return;
    for (const o of pad) {
      o.stop();
      o.disconnect();
    }
    pad = null;
  }

  function stopPersistent() {
    padOff();
    for (const s of persistent) {
      s.stop();
      s.disconnect();
    }
    persistent = [];
    pers = null;
  }

  // ---- event voices --------------------------------------------------------------------

  /** @param {number} t @param {number} vel */
  function dum(t, vel) {
    const o = ac.createOscillator();
    o.frequency.setValueAtTime(92, t);
    o.frequency.exponentialRampToValueAtTime(61, t + 0.06);
    const g = gainNode(ac, 0);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.3 * vel, t + 0.002);
    g.gain.setTargetAtTime(0.0001, t + 0.002, 0.18);
    o.connect(g).connect(G.drum);
    o.start(t);
    o.stop(t + 1.2);
    o.onended = () => g.disconnect();
    noiseHit(t, 'lowpass', 900, 0.7, 0.015, dbToGain(-10) * 0.6 * vel);
  }

  /** Short filtered noise hit into the drum group. */
  function noiseHit(t, type, f, q, d, level, dest = G.drum) {
    const s = ac.createBufferSource();
    s.buffer = kit.white;
    const g = gainNode(ac, 0);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(level, t + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    const fl = biquad(ac, type, f, q);
    s.connect(fl).connect(g).connect(dest);
    s.start(t, kit.rand());
    s.stop(t + d + 0.02);
    s.onended = () => {
      fl.disconnect();
      g.disconnect();
    };
  }

  /** @param {number} t @param {number} vel @param {number} f @param {number} lv */
  function tek(t, vel, f = 1900, lv = 1) {
    noiseHit(t, 'bandpass', f, 4, 0.04, 0.7 * vel * lv);
    const o = ac.createOscillator();
    o.frequency.value = 320;
    const g = gainNode(ac, 0);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.12 * vel * lv, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);
    o.connect(g).connect(G.drum);
    o.start(t);
    o.stop(t + 0.05);
    o.onended = () => g.disconnect();
  }

  /** Additive plucked string. @param {number} t @param {number} f */
  function pluck(t, f) {
    const g = gainNode(ac, dbToGain(-18));
    g.connect(G.pluck);
    let lastO = null;
    const np = pluckPartials(budget.pluckPartials, stormy || surging);
    for (let n = 1; n <= np; n++) {
      const amp = Math.sin(n * Math.PI * 0.18) / n;
      const tau = 1.1 / Math.pow(n, 0.9);
      const o = ac.createOscillator();
      o.frequency.value = f * n * Math.sqrt(1 + 0.0006 * n * n);
      const pg = gainNode(ac, 0);
      pg.gain.setValueAtTime(0.0001, t);
      pg.gain.linearRampToValueAtTime(amp, t + 0.002);
      pg.gain.setTargetAtTime(0.0001, t + 0.002, tau);
      o.connect(pg).connect(g);
      o.start(t);
      o.stop(t + tau * PLUCK_TAUS + 0.01);
      o.onended = () => pg.disconnect();
      if (n === 1) lastO = o;
    }
    if (lastO) lastO.addEventListener('ended', () => g.disconnect());
  }

  /** @param {number} t @param {boolean} accent */
  function shake(t, accent) {
    noiseHit(t, 'highpass', 6000, 0.7, 0.025, dbToGain(-24 + (accent ? 6 : 0)) * 2.5, G.shaker);
  }

  /**
   * Reed lead phrase: one legato voice with glides, grace notes, breath and delayed vibrato.
   * @param {number} t0 @param {Note[]} notes @param {number} root @param {number} [level]
   * @param {AudioNode} [dest] @param {number} [bright] scales the breath-driven filter opening
   * @returns {number} end time
   */
  function phrase(t0, notes, root, level = dbToGain(-22), dest = G.lead, bright = 1) {
    let total = 0;
    for (const n of notes) total += n.dur * STEP;
    const tEnd = t0 + total;
    const o = ac.createOscillator();
    o.setPeriodicWave(reedWave);
    const lp = biquad(ac, 'lowpass', 900, 1.2);
    const pk = biquad(ac, 'peaking', 1100, 3, 5);
    const vca = gainNode(ac, 0);
    o.connect(lp).connect(pk).connect(vca).connect(dest);
    const vib = ac.createOscillator();
    vib.frequency.value = 4.8;
    const vibD = gainNode(ac, 0);
    vib.connect(vibD).connect(o.detune);
    const br = ac.createBufferSource();
    br.buffer = kit.pink;
    br.loop = true;
    const brBP = biquad(ac, 'bandpass', 2 * degreeHz(notes[0].deg, root), 2);
    const brG = gainNode(ac, 0);
    br.connect(brBP).connect(brG).connect(dest);

    const t1 = tEnd + 1.2;
    vca.gain.setValueAtTime(0.0001, t0);
    vca.gain.linearRampToValueAtTime(level, t0 + 0.09);
    lp.frequency.setValueAtTime(900, t0);
    brG.gain.setValueAtTime(0, t0);
    let t = t0;
    let prevF = 0;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const f = degreeHz(n.deg, root);
      const d = n.dur * STEP;
      const grace = kit.rand() < 0.25 && d > 0.2;
      if (i === 0) o.frequency.setValueAtTime(grace ? degreeHz(n.deg + 1, root) : f, t);
      else {
        const g = 0.06 + kit.rand() * 0.08;
        o.frequency.setValueAtTime(prevF, t - g);
        o.frequency.exponentialRampToValueAtTime(grace ? degreeHz(n.deg + 1, root) : f, t);
        // Legato re-articulation: a small breath dip between notes.
        vca.gain.setValueAtTime(level, t - 0.03);
        vca.gain.linearRampToValueAtTime(level * 0.75, t);
        vca.gain.linearRampToValueAtTime(level, t + 0.06);
      }
      if (grace) {
        o.frequency.setValueAtTime(degreeHz(n.deg + 1, root), t + 0.05);
        o.frequency.exponentialRampToValueAtTime(f, t + 0.07);
      }
      // Breath leads each note by 30 ms; brightness follows the breath.
      const tb = Math.max(t0, t - 0.03);
      brG.gain.setValueAtTime(0, tb);
      brG.gain.linearRampToValueAtTime(level * dbToGain(-22) * 3, tb + 0.03);
      brG.gain.setTargetAtTime(level * dbToGain(-22), tb + 0.03, 0.15);
      brBP.frequency.setValueAtTime(2 * f, tb);
      lp.frequency.setValueAtTime(900 + 1800 * 0.8 * bright, t);
      lp.frequency.setTargetAtTime(900 + 1800 * 0.45 * bright, t + 0.05, d * 0.5 + 0.05);
      // Vibrato from 0.5 s, growing over 0.8 s.
      vibD.gain.setValueAtTime(0, t);
      if (d > 0.6) {
        vibD.gain.setValueAtTime(0, t + 0.5);
        vibD.gain.linearRampToValueAtTime(14 * Math.min(1, (d - 0.5) / 0.8), t + Math.min(d, 1.3));
      }
      prevF = f;
      t += d;
    }
    vca.gain.setTargetAtTime(0.0001, tEnd, 0.15);
    brG.gain.setTargetAtTime(0, tEnd, 0.1);
    o.start(t0);
    vib.start(t0);
    br.start(t0, kit.rand() * 2);
    o.stop(t1);
    vib.stop(t1);
    br.stop(t1);
    o.onended = () => {
      for (const n of [o, vib, br, lp, pk, vca, vibD, brBP, brG]) n.disconnect();
    };
    return tEnd;
  }

  // ---- scheduler -----------------------------------------------------------------------

  let running = false;
  let active = true;
  let stopAt = 0;
  let nextStepTime = 0;
  let stepIndex = 0;
  let level = 'title';
  let barLevel = 'title';
  let intensity = 0.1;
  let leadNext = 0;
  let leadMutedUntil = 0;
  let night = false;
  let stormy = false;
  let tensionOn = false;
  let nightSent = false;
  let wormNear = 0;
  /** @type {number|null} */
  let finaleStart = null;
  const sstate = { mode: 'title', wormPhase: 'none', wormDist: 1e9, speed: 0, surging: false, finale: false };
  let surging = false;
  let fcTarget = 240;
  let fcNext = 0;
  let triNext = 0;

  function start(at) {
    if (running) return;
    startPersistent();
    running = true;
    stepIndex = (Math.floor(stepIndex / BAR_STEPS) + 1) * BAR_STEPS;
    nextStepTime = at + 0.05;
    leadNext = stepIndex + BAR_STEPS;
  }

  function stop() {
    if (!running) return;
    running = false;
    stopPersistent();
  }

  /** Schedule one eighth-step. */
  function scheduleStep(i, t) {
    const k = i % BAR_STEPS;
    const bar = Math.floor(i / BAR_STEPS);
    if (k === 0) barLevel = level;
    const L = LAYERS[barLevel];
    const rng = barRng(seed, bar * BAR_STEPS + k);
    const fin = finaleStart !== null ? finaleStage(t - finaleStart) : null;

    // Drums.
    let pat = null;
    if (fin) pat = fin.drums ? DRUMS.surge : null;
    else if (L.drum && !(stormy && (barLevel === 'foot' || barLevel === 'approach'))) {
      pat = DRUMS[barLevel] ?? null;
      if (barLevel === 'foot' && bar % 2 === 1) pat = null;
    }
    if (pat && cur.drum + tgt.drum > 0.01) {
      let c = pat[k];
      let vel = 1;
      if (barLevel === 'approach' && !fin) {
        vel = clamp(1 - wormNear / 600, 0.25, 1);
        if (k === 8 && wormNear < 250) c = 'D';
      }
      const th = t + (rng() - 0.5) * 0.024;
      vel *= 0.85 + rng() * 0.3;
      const tekLv = dbToGain((fin ? LEAD_TONE.default : LEAD_TONE[barLevel] ?? LEAD_TONE.default).tek);
      if (c === 'D') dum(Math.max(t, th), vel);
      else if (c === 't') tek(Math.max(t, th), vel, 1900, tekLv);
      else if (c === 'k') tek(Math.max(t, th), vel, 1400, dbToGain(-8) * tekLv);
    }
    if (fin && Math.abs(t - finaleStart - 68) < STEP / 2) dum(t, 1);

    // Pluck and shaker.
    if (!fin && L.pluck && cur.pluck + tgt.pluck > 0.01) {
      const deg = PLUCK_LINE[k];
      if (deg !== null) pluck(t, degreeHz(deg, ROOTS.D2));
    }
    if ((fin ? fin.shaker : L.shaker) && cur.shaker + tgt.shaker > 0.01) {
      shake(t, GROUP_STARTS.includes(k));
      shake(t + STEP / 2, false);
    }

    // Lead.
    if (fin || i < leadNext || !GROUP_STARTS.includes(k) || cur.lead + tgt.lead < 0.01) return;
    if (!L.lead || stormy || t < leadMutedUntil) return;
    const root = (barLevel === 'riding' || barLevel === 'surge' ? ROOTS.D4 : ROOTS.D3) / (night ? 2 : 1);
    let notes;
    if (L.lead === 'theme') notes = [...THEME.call, ...THEME.answer];
    else {
      notes = genPhrase(rng, intensity).notes;
      if (L.lead === 'long') for (const n of notes) n.dur *= 2;
    }
    let steps = 0;
    for (const n of notes) steps += n.dur;
    const tone = LEAD_TONE[barLevel] ?? LEAD_TONE.default;
    phrase(t, notes, root, dbToGain(tone.db), G.lead, tone.bright);
    leadNext = i + steps + (L.lead === 'theme' ? 4 * BAR_STEPS - steps : restSteps(rng, intensity, night));
  }

  /**
   * Schedule every step that starts before `now + horizon` (drops missed steps after a stall).
   * @param {number} now @param {number} horizon
   */
  function advance(now, horizon) {
    if (!running) return;
    const c = catchUp(nextStepTime, now, STEP);
    nextStepTime = c.next;
    stepIndex += c.skipped;
    while (nextStepTime < now + horizon) {
      scheduleStep(stepIndex, nextStepTime);
      nextStepTime += STEP;
      stepIndex++;
    }
  }

  /** Drive group gains towards the layer table for the current level/storm/finale. */
  function applyLayers(now, dt) {
    const fin = finaleStart !== null ? finaleStage(now - finaleStart) : null;
    const L = LAYERS[level];
    tgt.drone = dbToGain(L.drone + (stormy ? 3 : 0));
    tgt.air = dbToGain(L.air + (stormy ? 6 : 0));
    tgt.drum = (fin ? fin.drums : L.drum) ? 1 : 0;
    tgt.lead = !fin && L.lead && !stormy && now >= leadMutedUntil ? 1 : 0;
    tgt.pluck = !fin && L.pluck ? 1 : 0;
    tgt.shaker = (fin ? fin.shaker : L.shaker) ? 1 : 0;
    tgt.pad = (fin ? fin.pad : L.pad) ? 1 : 0;
    for (const k in tgt) {
      const up = tgt[k] > cur[k];
      const tau = k === 'lead' && !up && now < leadMutedUntil ? 0.2 : up ? 2.5 : 5;
      if (Math.abs(tgt[k] - sentT[k]) > 1e-4 || sentTau[k] !== tau) {
        G[k].gain.setTargetAtTime(tgt[k], now, tau);
        sentT[k] = tgt[k];
        sentTau[k] = tau;
      }
      cur[k] += (tgt[k] - cur[k]) * (1 - Math.exp(-dt / tau));
    }
    if (pers && now >= fcNext) {
      fcNext = now + 20;
      fcTarget = 180 + kit.rand() * 140;
      pers.droneLP.frequency.setTargetAtTime(fcTarget * (stormy ? 1.5 : 1), now, 6);
    }
    if (pers && now >= triNext) {
      const len = 20 + kit.rand() * 20;
      triNext = now + len;
      pers.tri.gain.setTargetAtTime(dbToGain(-40 + kit.rand() * 20), now, len / 3);
    }
    if (pers && stormy !== tensionOn) {
      tensionOn = stormy;
      pers.tension.gain.setTargetAtTime(stormy ? 1 : 0, now, 3);
    }
    if (tgt.pad > 0) padOn();
    else if (cur.pad < 0.03) padOff();
    const tr = dbToGain(LEVEL_TRIM_DB[fin ? 'finale' : level] ?? 0);
    if (tr !== trimSent) {
      trimSent = tr;
      trim.gain.setTargetAtTime(tr, now, 2.5);
    }
  }

  /** Start the 90 s finale on the next bar line. */
  function finale() {
    if (!running || finaleStart !== null) return;
    const now = ac.currentTime;
    const toBar = (BAR_STEPS - (stepIndex % BAR_STEPS)) % BAR_STEPS;
    finaleStart = nextStepTime + toBar * STEP;
    const fs = finaleStart;
    // Beacon partials enter bottom-up in pad timbre; 11 and 13 leave at 68 s.
    const chord = gainNode(ac, dbToGain(-22) / 4);
    chord.connect(trim);
    const parts = [4, 6, 9, 10, 11, 13, 14];
    parts.forEach((n, i) => {
      const g = gainNode(ac, 0);
      g.gain.setValueAtTime(0, Math.max(now, fs + 1.1 * i));
      g.gain.linearRampToValueAtTime(1, fs + 1.1 * i + 3);
      if (n === 11 || n === 13) {
        g.gain.setValueAtTime(1, fs + 68);
        g.gain.linearRampToValueAtTime(0, fs + 74);
      }
      g.gain.setValueAtTime(n === 11 || n === 13 ? 0 : 1, fs + 86);
      g.gain.linearRampToValueAtTime(0, fs + 90);
      g.connect(chord);
      for (const det of [-2, 2]) {
        const o = ac.createOscillator();
        o.frequency.value = P(n);
        o.detune.value = det;
        o.connect(g);
        o.start(Math.max(now, fs + 1.1 * i));
        o.stop(fs + 90.1);
        o.onended = () => g.disconnect();
      }
    });
    const align = (s) => fs + Math.round(s / STEP) * STEP;
    const theme = [...THEME.call, ...THEME.answer];
    phrase(align(8), theme, ROOTS.D4, dbToGain(-22), finLead);
    phrase(align(8), theme, ROOTS.D3, dbToGain(-26), finLead);
    phrase(align(38), theme, ROOTS.D5, dbToGain(-24), finLead);
    phrase(align(38), theme, ROOTS.D4, dbToGain(-26), finLead);
  }

  return {
    out,
    advance,
    get running() {
      return running;
    },
    get level() {
      return level;
    },
    get intensity() {
      return intensity;
    },
    /** When the running finale started (audio clock), or null. */
    get finaleAt() {
      return finaleStart;
    },
    /** Dev tap for the render check: the finale theme's own destination. */
    taps: { finLead },
    /** Live persistent sources (drone, air, pad). */
    get sourceCount() {
      return persistent.length + (pad ? pad.length : 0);
    },
    /** Force a level (dev render check); null returns control to the game state. */
    forceLevel: /** @type {string|null} */ (null),
    /**
     * Per-frame: follow the game state, ramp layers and schedule ahead (0.3 s lookahead).
     * @param {number} dt @param {import('../main.js').Ctx} ctx
     */
    update(dt, ctx) {
      if (!active && !running) return;
      const now = ac.currentTime;
      if (!active && now >= stopAt) {
        stop();
        return;
      }
      const st = ctx.state;
      const p = st.player.position;
      const w = st.worm;
      sstate.mode = st.mode;
      sstate.wormPhase = w.present ? w.phase : 'none';
      sstate.wormDist = w.present ? Math.hypot(w.position.x - p.x, w.position.z - p.z) : 1e9;
      sstate.speed = w.speed;
      sstate.surging = surging;
      if (finaleStart !== null && finaleStage(now - finaleStart).done) finaleStart = null;
      sstate.finale = finaleStart !== null;
      wormNear = sstate.wormDist;
      intensity += (targetIntensity(sstate) - intensity) * (1 - Math.exp(-dt / 2));
      level = this.forceLevel ?? scoreLevel(sstate, level);
      night = isNight(ctx.world.time.t);
      stormy = (ctx.world.storm ?? 0) > 0.4;
      if (night !== nightSent) {
        nightSent = night;
        leadSend.gain.setTargetAtTime(night ? 0.5 : 0.35, now, 1);
      }
      if (!running) return;
      applyLayers(now, dt);
      advance(now, 0.3);
    },
    /** Surge flag from `worm:surge:start/end`. @param {boolean} on */
    setSurge(on) {
      surging = on;
    },
    /**
     * Fade target: when inactive the score fades out (driven by audio.js) and the
     * scheduler stops once silent; re-activation restarts on a bar line.
     * @param {boolean} on @param {number} [stopAfter] seconds until silent
     */
    setActive(on, stopAfter = 2.5) {
      active = on;
      if (on) start(ac.currentTime);
      else stopAt = ac.currentTime + stopAfter;
    },
    /** Start the scheduler now (first unlock). */
    start() {
      start(ac.currentTime);
    },
    finale,
    /** Mute the lead for `s` seconds (a beacon strike is heard alone). @param {number} [s] */
    muteLead(s = 6) {
      leadMutedUntil = ac.currentTime + s;
    },
    /** @param {object} b */
    setBudget(b) {
      budget = b;
    },
    dispose() {
      stop();
      out.disconnect();
    },
  };
}
