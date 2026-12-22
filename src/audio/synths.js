/**
 * Synthesised sound effects (WP3): the shared DSP kit (seeded noise buffers, slow modulation
 * noise, shaper curves, impulse responses), the pure mapping laws, the continuous
 * state-driven layers (wind, sand, storm, the Waker's rumble, beacon voices) and every
 * event-driven one-shot (stomps, footsteps, hooks and reins, breach, bells, UI ticks).
 *
 * Nothing here touches `AudioContext` at import time; every node is built inside
 * `createSynths(ac, …)`, which also works on an `OfflineAudioContext` (the dev render check).
 * All pitched material is tuned to the harmonic series of D1 = 36.708 Hz.
 * @module audio/synths
 */
import { mulberry32 } from '../core/rng.js';

// ---------------------------------------------------------------------------------------------
// Pure laws (unit tested)
// ---------------------------------------------------------------------------------------------

/** Fundamental of the world's harmonic series (D1), Hz. */
export const D1 = 36.708;

/**
 * Partial `n` of the D1 harmonic series.
 * @param {number} n
 * @returns {number} Hz
 */
export const P = (n) => D1 * n;

/**
 * @param {number} v @param {number} [a] @param {number} [b]
 * @returns {number} v clamped to [a, b]
 */
export const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);

/**
 * Hermite smoothstep.
 * @param {number} e0 @param {number} e1 @param {number} x
 * @returns {number}
 */
export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/**
 * Distance attenuation: 1 at 0, 0.5 at `ref`, monotonic.
 * @param {number} d metres @param {number} ref metres @param {number} [exp]
 * @returns {number}
 */
export const distGain = (d, ref, exp = 1.3) => 1 / (1 + Math.pow(Math.max(0, d) / ref, exp));

/**
 * Air absorption lowpass cutoff for a source `d` metres away (~660 Hz at 2 km).
 * @param {number} d
 * @returns {number} Hz
 */
export const airLowpass = (d) => 18000 * Math.pow(2, -Math.min(Math.max(0, d), 2000) / 420);

/**
 * Speed-of-sound delay, capped at 2.5 s.
 * @param {number} d metres
 * @returns {number} seconds
 */
export const soundDelay = (d) => Math.min(Math.max(0, d) / 343, 2.5);

/**
 * Stereo pan of a source: positive when the source lies towards the camera's right.
 * @param {number} dx source − listener, x @param {number} dz source − listener, z
 * @param {number} rx camera right, x @param {number} rz camera right, z
 * @returns {number} −0.85..0.85
 */
export const panOf = (dx, dz, rx, rz) => {
  const l = Math.hypot(dx, dz) || 1;
  return Math.max(-0.85, Math.min(0.85, (0.85 * (dx * rx + dz * rz)) / l));
};

/**
 * @param {number} db
 * @returns {number} linear gain
 */
export const dbToGain = (db) => Math.pow(10, db / 20);

/**
 * Perceptual volume slider: 50 % = −12 dB.
 * @param {number} v 0..1
 * @returns {number}
 */
export const sliderToGain = (v) => v * v;

/** Music duck forced on `worm:breach:land`, dB. */
export const BREACH_DUCK_DB = -10;

/**
 * The computed "sidechain": music duck in dB from the creature rumble level and storm.
 * Never below −9 dB (the breach override is separate); halved under a user track.
 * @param {number} rumbleLevel 0..1 @param {number} storm 0..1 @param {boolean} [userTrack]
 * @returns {number} dB (≤ 0)
 */
export function duckDb(rumbleLevel, storm, userTrack = false) {
  const db = Math.max(-9, -6 * clamp(rumbleLevel) - 4 * clamp(storm));
  return userTrack ? db * 0.5 : db;
}

/** Per-preset audio budgets (spec table 11). */
export const AUDIO_BUDGETS = Object.freeze({
  low: { voiceCap: 12, convolver: false, gritRate: 0, creakRate: 3, beaconVoices: 1, pluckPartials: 4, airBands: 0, whistle: false, howlBands: 1 },
  medium: { voiceCap: 20, convolver: true, gritRate: 25, creakRate: 6, beaconVoices: 2, pluckPartials: 6, airBands: 3, whistle: true, howlBands: 2 },
  high: { voiceCap: 28, convolver: true, gritRate: 45, creakRate: 9, beaconVoices: 2, pluckPartials: 8, airBands: 3, whistle: true, howlBands: 2 },
  ultra: { voiceCap: 32, convolver: true, gritRate: 60, creakRate: 9, beaconVoices: 3, pluckPartials: 8, airBands: 5, whistle: true, howlBands: 2 },
});

/**
 * Audio budget for a quality object (`name` or `preset`), Medium when unknown.
 * @param {{name?: string, preset?: string}|null|undefined} q
 */
export function audioBudget(q) {
  return AUDIO_BUDGETS[q?.name ?? q?.preset ?? 'medium'] ?? AUDIO_BUDGETS.medium;
}

/** One-shot voice priorities (higher survives the voice cap). */
export const VOICE_PRIORITY = Object.freeze({ grit: 0, step: 1, grain: 1, tether: 2, ui: 3, beacon: 3, creature: 4, horn: 5 });

/** Beacon name → partial of D1; together 4:6:9:10:11:13:14. */
export const BEACON_PARTIALS = Object.freeze({
  'Low Hum': 4,
  'Quiet Tooth': 9,
  'Salt Bell': 10,
  'Rib Lantern': 11,
  'Ash Choir': 6,
  'Narrow Voice': 13,
  'Ember Reed': 14,
});
const BEACON_ORDER = [4, 9, 10, 11, 6, 13, 14];

/**
 * Pitch of a beacon: by name, else by its index in the beacon list.
 * @param {string|undefined} name @param {number} index
 * @returns {number} Hz
 */
export function beaconHz(name, index) {
  const n = (name && BEACON_PARTIALS[name]) || BEACON_ORDER[((index % 7) + 7) % 7];
  return P(n);
}

/**
 * Fill `out` with seeded noise whose end crossfades into its start (click-free loop).
 * @param {'white'|'pink'|'brown'} kind
 * @param {Float32Array} out
 * @param {() => number} rand uniform [0, 1)
 * @param {number} xf crossfade length in samples
 */
export function fillNoise(kind, out, rand, xf) {
  const n = out.length;
  const total = n + xf;
  const gen = new Float32Array(total);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let br = 0;
  for (let i = 0; i < total; i++) {
    const w = rand() * 2 - 1;
    if (kind === 'white') gen[i] = w;
    else if (kind === 'pink') {
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      gen[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
    } else {
      br = (br + 0.02 * w) / 1.02;
      gen[i] = br * 3.5;
    }
  }
  for (let i = 0; i < n; i++) out[i] = gen[i];
  // Equal-power blend of the overflow into the head: out[n-1] → out[0] continues gen[n-1] → gen[n].
  for (let i = 0; i < xf && i < n; i++) {
    const a = i / xf;
    out[i] = gen[i] * Math.sin((a * Math.PI) / 2) + gen[n + i] * Math.cos((a * Math.PI) / 2);
  }
}

/**
 * Slow random modulation signal with unit RMS (two one-pole lowpasses on white noise at
 * `fc`), loop-crossfaded. Played back at `rate / fc` it becomes a `rate` Hz random LFO.
 * @param {Float32Array} out @param {number} sr @param {number} fc @param {() => number} rand
 */
export function fillSlowNoise(out, sr, fc, rand) {
  const n = out.length;
  const a = 1 - Math.exp((-2 * Math.PI * fc) / sr);
  const warm = Math.round(sr / fc) * 4;
  const xf = Math.min(Math.round(sr * 0.25), n >> 2);
  const gen = new Float32Array(n + xf);
  let y1 = 0;
  let y2 = 0;
  for (let i = -warm; i < n + xf; i++) {
    y1 += a * (rand() * 2 - 1 - y1);
    y2 += a * (y1 - y2);
    if (i >= 0) gen[i] = y2;
  }
  for (let i = 0; i < n; i++) out[i] = gen[i];
  for (let i = 0; i < xf; i++) {
    const t = i / xf;
    out[i] = gen[i] * Math.sin((t * Math.PI) / 2) + gen[n + i] * Math.cos((t * Math.PI) / 2);
  }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += out[i] * out[i];
  const k = 1 / Math.sqrt(sum / n || 1);
  for (let i = 0; i < n; i++) out[i] = Math.max(-2.5, Math.min(2.5, out[i] * k));
}

/**
 * Normalised soft-clip curve `tanh(k·x)/tanh(k)`.
 * @param {number} k @param {number} [n]
 * @returns {Float32Array}
 */
export function tanhCurve(k, n = 1024) {
  const c = new Float32Array(n);
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / norm;
  }
  return c;
}

/**
 * Generated stereo impulse responses (spec 1.1): `open` is the dune slapback (five
 * lowpassed echoes over a faint diffuse floor), `long` is dense rock reverberation.
 * @param {'open'|'long'} kind @param {number} sr @param {() => number} rand
 * @returns {[Float32Array, Float32Array]}
 */
export function buildImpulse(kind, sr, rand) {
  const len = Math.round((kind === 'open' ? 1.98 : 2.6) * sr);
  const L = new Float32Array(len);
  const R = new Float32Array(len);
  if (kind === 'open') {
    const times = [0.21, 0.47, 0.83, 1.31, 1.9];
    const gains = [-14, -19, -24, -29, -34];
    const lps = [2400, 1700, 1200, 850, 600];
    const burst = Math.round(0.03 * sr);
    const off = Math.round(0.007 * sr);
    for (let e = 0; e < 5; e++) {
      const a = 1 - Math.exp((-2 * Math.PI * lps[e]) / sr);
      const g = dbToGain(gains[e]);
      for (let ch = 0; ch < 2; ch++) {
        const out = ch ? R : L;
        const start = Math.round(times[e] * sr) + (ch ? off : -off);
        let y = 0;
        for (let i = 0; i < burst * 2; i++) {
          const x = i < burst ? (rand() * 2 - 1) * Math.sin((Math.PI * i) / burst) : 0;
          y += a * (x - y);
          const j = start + i;
          if (j >= 0 && j < len) out[j] += y * g;
        }
      }
    }
    const floor = dbToGain(-36);
    for (let i = 0; i < len; i++) {
      const env = floor * Math.exp((-6.91 * i) / sr / 1.4);
      L[i] += (rand() * 2 - 1) * env;
      R[i] += (rand() * 2 - 1) * env;
    }
  } else {
    for (let k = 0; k < 8; k++) {
      const t = 0.02 + (0.07 * k) / 7 + (rand() - 0.5) * 0.006;
      const g = dbToGain(-6 - (9 * k) / 7) * (rand() < 0.5 ? -1 : 1);
      L[Math.round(t * sr)] += g;
      R[Math.round((t + 0.003 * (rand() - 0.5)) * sr)] += g * 0.9;
    }
    let yl = 0;
    let yr = 0;
    const tail = 0.35;
    for (let i = Math.round(0.02 * sr); i < len; i++) {
      const t = i / sr;
      const fc = 6000 * Math.pow(900 / 6000, t / 2.6);
      const a = 1 - Math.exp((-2 * Math.PI * fc) / sr);
      const env = tail * Math.exp((-6.91 * t) / 2.6) * Math.min(1, (t - 0.02) / 0.04);
      yl += a * ((rand() * 2 - 1) - yl);
      yr += a * ((rand() * 2 - 1) - yr);
      L[i] += yl * env;
      R[i] += yr * env;
    }
  }
  return [L, R];
}

/**
 * Horn amplitude envelope (0..1) at `t` seconds after onset (spec 2.2, the horn call).
 * @param {number} t
 * @returns {number}
 */
export function hornEnv(t) {
  if (t <= 0) return 0;
  if (t < 0.09) return t / 0.09;
  if (t < 0.95) return 1;
  if (t < 1.1) return 1 - (0.2 * (t - 0.95)) / 0.15;
  if (t < 1.3) return 0.8 + (0.2 * (t - 1.1)) / 0.2;
  if (t < 2.3) return 1;
  return Math.exp(-(t - 2.3) / 0.25);
}

/** Just fifth (3/2) in cents. */
export const FIFTH_CENTS = 1200 * Math.log2(1.5);

/**
 * Horn pitch offset in cents at `t`: scoop from −70 to +12 by 120 ms, settle at 0 by
 * 260 ms, slur up a just fifth over 140 ms from 1.15 s.
 * @param {number} t
 * @returns {number}
 */
export function hornCents(t) {
  if (t < 0.12) return -70 + (82 * Math.max(0, t)) / 0.12;
  if (t < 0.26) return 12 - (12 * (t - 0.12)) / 0.14;
  if (t < 1.15) return 0;
  if (t < 1.29) return FIFTH_CENTS * smoothstep(1.15, 1.29, t);
  return FIFTH_CENTS;
}

/**
 * Sample a function of time into a curve for `setValueCurveAtTime`.
 * @param {(t: number) => number} fn @param {number} dur @param {number} n
 * @param {number} [scale] @param {number} [offset]
 * @returns {Float32Array}
 */
export function sampleCurve(fn, dur, n, scale = 1, offset = 0) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = offset + scale * fn((dur * i) / (n - 1));
  return c;
}

/**
 * Pure targets of the continuous layers from the world state (spec 2.1). Writes into `o`.
 * @param {{w:number, a:number, s:number, sandy:boolean, windDotRight:number,
 *   v:number, emergence:number, riding:boolean, surge:boolean, sliding:boolean, slideSpeed:number,
 *   wormPresent:boolean, wormD:number, wormV:number, ridden:boolean}} i
 * @param {Record<string, number>} o
 * @returns {Record<string, number>} o
 */
export function layerTargets(i, o) {
  const m = Math.max(i.w, i.a);
  o.body = dbToGain(-30 + 16 * m);
  o.whoosh = dbToGain(-34 + 20 * m);
  o.whooshFc = 300 + 900 * Math.pow(i.w, 1.5) + 500 * i.a;
  o.whistle = 0.2 * Math.pow(Math.max(0, i.w - 0.55), 2);
  o.whistlePan = -0.4 * i.windDotRight;
  o.buffet = 0.35 * i.a * i.a;
  o.salt = i.sandy ? 0.12 * Math.max(0, i.w - 0.35) : 0;
  const vn = clamp(i.v / 55);
  const em = i.riding ? clamp(i.emergence) : 0;
  const hiss = i.riding ? 0.22 * Math.pow(vn, 1.6) * em * (i.surge ? dbToGain(3) : 1) : 0;
  const slide = i.sliding ? 0.22 * dbToGain(-12) * clamp(i.slideSpeed / 9) : 0;
  o.wake = Math.max(hiss, slide);
  o.wakeQ = i.surge ? 0.4 : 0.6;
  o.roarMid = 0.3 * vn * em;
  o.roarLow = 0.25 * vn * em;
  o.stormRoar = 0.5 * Math.pow(clamp(i.s), 1.5);
  o.stormBlast = 0.25 * clamp(i.s);
  o.stormHowl = 0.1 * i.s * i.s;
  if (i.wormPresent) {
    const d = i.ridden ? 0 : i.wormD;
    const wn = clamp(i.wormV / 55);
    const boost = i.ridden ? dbToGain(2) : 1;
    o.sub = distGain(d, 250, 1.2) * (0.25 + 0.75 * wn) * boost;
    o.grind = distGain(d, 60) * (0.2 + 0.6 * wn) * boost;
    o.subF0 = D1 * (0.94 + (0.06 * i.wormV) / 28);
    o.grindLP = 90 + 130 * wn;
    o.grindRate = clamp(i.wormV / 1.78, 4, 24);
    o.creatureLP = airLowpass(d);
  } else {
    o.sub = 0;
    o.grind = 0;
    o.subF0 = D1 * 0.94;
    o.grindLP = 90;
    o.grindRate = 4;
    o.creatureLP = 18000;
  }
  o.rumble = clamp(o.sub + o.grind);
  return o;
}

/**
 * Airspeed coupling of wind and motion (spec 2.1).
 * @param {number} vx @param {number} vz player velocity
 * @param {number} wx @param {number} wz wind direction (unit) @param {number} w wind strength
 * @returns {number} 0..1
 */
export function airspeed(vx, vz, wx, wz, w) {
  return clamp(Math.hypot(vx - wx * 14 * w, vz - wz * 14 * w) / 60);
}

// ---------------------------------------------------------------------------------------------
// DSP kit
// ---------------------------------------------------------------------------------------------

/** Nominal corner of the slow modulation buffer, Hz. */
const SLOW_FC = 10;

/**
 * Build the shared buffers for a (realtime or offline) context.
 * @param {BaseAudioContext} ac @param {number} [seed]
 */
export function createKit(ac, seed = 0x5a17e) {
  const rand = mulberry32(seed);
  const sr = ac.sampleRate;
  const mk = (kind, secs) => {
    const b = ac.createBuffer(1, Math.round(secs * sr), sr);
    fillNoise(kind, b.getChannelData(0), rand, Math.round(0.05 * sr));
    return b;
  };
  const slow = ac.createBuffer(1, Math.round(12 * sr), sr);
  fillSlowNoise(slow.getChannelData(0), sr, SLOW_FC, rand);
  const impulse = (kind) => {
    const [l, r] = buildImpulse(kind, sr, rand);
    const b = ac.createBuffer(2, l.length, sr);
    b.getChannelData(0).set(l);
    b.getChannelData(1).set(r);
    return b;
  };
  return {
    ac,
    rand,
    white: mk('white', 2),
    pink: mk('pink', 4),
    brown: mk('brown', 4),
    slow,
    impulse,
    shaper25: tanhCurve(2.5),
    shaper3: tanhCurve(3),
  };
}

/** @param {BaseAudioContext} ac @param {BiquadFilterType} type @param {number} f @param {number} [Q] @param {number} [g] */
export function biquad(ac, type, f, Q = 0.707, g = 0) {
  const b = ac.createBiquadFilter();
  b.type = type;
  // Keep below Nyquist: a 22.05 kHz context (some headless and low-power devices) warns
  // and clamps anything above sampleRate / 2.
  b.frequency.value = Math.min(f, ac.sampleRate / 2);
  b.Q.value = Q;
  b.gain.value = g;
  return b;
}

/** @param {BaseAudioContext} ac @param {number} [v] */
export function gainNode(ac, v = 1) {
  const g = ac.createGain();
  g.gain.value = v;
  return g;
}

/**
 * Looping noise (or slow-modulation) source started at a random offset.
 * @param {ReturnType<typeof createKit>} kit @param {AudioBuffer} buf @param {number} t
 * @param {number} [rate] playback rate
 */
export function loopSource(kit, buf, t, rate = 1) {
  const s = kit.ac.createBufferSource();
  s.buffer = buf;
  s.loop = true;
  s.playbackRate.value = rate;
  s.start(t, kit.rand() * buf.duration * 0.95);
  return s;
}

/**
 * Random LFO at `hz` scaled by `depth`, added to `param` (amplitude modulation when the
 * param's intrinsic value is 1).
 * @param {ReturnType<typeof createKit>} kit @param {AudioParam} param @param {number} hz
 * @param {number} depth @param {number} t
 * @returns {AudioScheduledSourceNode}
 */
export function randomLfo(kit, param, hz, depth, t) {
  const s = loopSource(kit, kit.slow, t, hz / SLOW_FC);
  const g = gainNode(kit.ac, depth);
  s.connect(g).connect(param);
  return s;
}

// ---------------------------------------------------------------------------------------------
// One-shot voices
// ---------------------------------------------------------------------------------------------

/**
 * One scheduled sound: its sources, nodes and an output gain on a bus. Disconnects itself
 * when its last source ends.
 */
class Voice {
  /**
   * @param {ReturnType<typeof createKit>} kit @param {number} prio @param {AudioNode} dest
   */
  constructor(kit, prio, dest) {
    this.kit = kit;
    this.ac = kit.ac;
    this.prio = prio;
    this.born = kit.ac.currentTime;
    this.end = 0;
    this.lastIndex = -1;
    this.dead = false;
    /** @type {AudioScheduledSourceNode[]} */
    this.srcs = [];
    /** @type {AudioNode[]} */
    this.nodes = [];
    this.out = gainNode(kit.ac, 1);
    this.out.connect(dest);
  }

  /** @template {AudioNode} T @param {T} n @returns {T} */
  node(n) {
    this.nodes.push(n);
    return n;
  }

  /** @param {BiquadFilterType} type @param {number} f @param {number} [Q] @param {number} [g] */
  filter(type, f, Q, g) {
    return this.node(biquad(this.ac, type, f, Q, g));
  }

  /** @param {number} [v] */
  gain(v = 0) {
    return this.node(gainNode(this.ac, v));
  }

  /** @param {number} p */
  pan(p) {
    const n = this.ac.createStereoPanner();
    n.pan.value = clamp(p, -1, 1);
    return this.node(n);
  }

  /**
   * @param {AudioScheduledSourceNode} s @param {number} t0 @param {number} t1
   */
  _src(s, t0, t1) {
    this.srcs.push(s);
    if (t1 >= this.end) {
      this.end = t1;
      this.lastIndex = this.srcs.length - 1;
    }
    s.stop(t1);
    return s;
  }

  /** Looping noise from `t0` to `t1`. @param {'white'|'pink'|'brown'} kind */
  noise(kind, t0, t1) {
    const s = this.ac.createBufferSource();
    s.buffer = this.kit[kind];
    s.loop = true;
    s.start(t0, this.kit.rand() * s.buffer.duration * 0.95);
    return this._src(s, t0, t1);
  }

  /** @param {OscillatorType} type @param {number} f @param {number} t0 @param {number} t1 */
  osc(type, f, t0, t1) {
    const o = this.ac.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.start(t0);
    return this._src(o, t0, t1);
  }

  /** Random LFO into a param. @param {AudioParam} param @param {number} hz @param {number} depth @param {number} t0 @param {number} t1 */
  lfo(param, hz, depth, t0, t1) {
    const s = this.ac.createBufferSource();
    s.buffer = this.kit.slow;
    s.loop = true;
    s.playbackRate.value = hz / SLOW_FC;
    s.start(t0, this.kit.rand() * s.buffer.duration * 0.9);
    const g = this.gain(depth);
    s.connect(g).connect(param);
    return this._src(s, t0, t1);
  }

  /** Arm the self-disconnect on the source that stops last. */
  done() {
    const last = this.srcs[this.lastIndex];
    if (last) last.onended = () => this.dispose();
    else this.dispose();
    return this;
  }

  /**
   * Fade out and stop (voice stealing, or a released horn charge).
   * @param {number} [tau] release time constant, seconds
   */
  kill(tau = 0.008) {
    if (this.dead) return;
    const now = this.ac.currentTime;
    const stopAt = now + tau * 6;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setTargetAtTime(0, now, tau);
    for (const s of this.srcs) {
      try {
        s.stop(stopAt);
      } catch {
        // Already stopped.
      }
    }
    this.end = stopAt;
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    for (const s of this.srcs) s.disconnect();
    for (const n of this.nodes) n.disconnect();
    this.out.disconnect();
  }
}

/**
 * Linear attack then exponential decay to 0.0001.
 * @param {AudioParam} p @param {number} t0 @param {number} peak @param {number} a @param {number} d seconds
 * @returns {number} end time
 */
function envAD(p, t0, peak, a, d) {
  p.setValueAtTime(0.0001, t0);
  p.linearRampToValueAtTime(peak, t0 + a);
  p.exponentialRampToValueAtTime(0.0001, t0 + a + d);
  return t0 + a + d;
}

/**
 * Linear attack then exponential approach to silence with time constant `tau`.
 * @param {AudioParam} p @param {number} t0 @param {number} peak @param {number} a @param {number} tau
 * @returns {number} end time (≈ −52 dB)
 */
function envAT(p, t0, peak, a, tau) {
  p.setValueAtTime(0.0001, t0);
  p.linearRampToValueAtTime(peak, t0 + a);
  p.setTargetAtTime(0.0001, t0 + a, tau);
  return t0 + a + tau * 6;
}

/** @param {AudioParam} p @param {number} t0 @param {number} f0 @param {number} f1 @param {number} dur */
function sweep(p, t0, f0, f1, dur) {
  p.setValueAtTime(f0, t0);
  p.exponentialRampToValueAtTime(f1, t0 + dur);
}

/**
 * Footstep make-up gains, dB, on the noise layers of each surface. Short bursts of narrow
 * filtered noise peak far below their envelope gain; these bring each step's peak to its spec
 * level (calibrated with the offline render check, seeded kit).
 */
export const STEP_MAKEUP_DB = Object.freeze({ sand: 5.5, rock: 14.3, salt: 9, water: 7 });

/**
 * Spec peak level (dBFS at the bus input) of each one-shot, checked by the dev render check
 * (`ctx.debug.audioCheck()`), which flags anything more than `PEAK_TOLERANCE_DB` away. Most
 * are the loudest layer's spec level. Exceptions: `breach` is the sum of its coincident
 * −4/−6/−6 dB onset layers (≈ −1 dB); `grit` is the middle of its −32…−26 dB range; `land`
 * is rendered at 8 m/s: the sand step ×(1 + 8/6) plus its doubled thud (≈ −8.5 dB). The roar, dive and creak have no spec
 * level and are only checked for silence and overs.
 */
export const PEAK_TARGET_DB = Object.freeze({
  stomp: -9,
  stompCall: -5,
  stompFail: -14,
  hookSet: -12,
  hookFree: -18,
  lineCreak: -30,
  reply: -20,
  exhale: -18,
  surge: -16,
  breach: -1,
  collide: -8,
  'step:sand': -20,
  'step:rock': -20,
  'step:salt': -22,
  'step:water': -20,
  jump: -30,
  land: -8.5,
  tether: -10,
  mountDone: -16,
  beaconStrike: -10,
  bloom: -22,
  toast: -26,
  grit: -29,
  uiHover: -30,
  uiSelect: -20,
  uiBack: -20,
  uiSlider: -30,
});

/** Allowed distance from `PEAK_TARGET_DB`, dB. */
export const PEAK_TOLERANCE_DB = 3;

/** Surfaces with their own footstep recipe. */
export const STEP_SURFACES = Object.freeze(['sand', 'rock', 'salt', 'water']);

/**
 * Names accepted by `play(name, opts)`; the dev render check renders each of them.
 */
export const ONE_SHOTS = Object.freeze([
  'stomp',
  'stompCall',
  'stompFail',
  'hookSet',
  'hookFree',
  'lineCreak',
  'reply',
  'roar',
  'exhale',
  'dive',
  'surge',
  'breach',
  'collide',
  'step',
  'jump',
  'land',
  'tether',
  'mountDone',
  'dismount',
  'beaconStrike',
  'bloom',
  'toast',
  'creak',
  'grit',
  'uiHover',
  'uiSelect',
  'uiBack',
  'uiSlider',
  'uiMap',
]);

/**
 * @typedef {Object} Buses
 * @property {AudioNode} world      wind, sand, steps, storm, tether
 * @property {AudioNode} creature   input of the creature chain (air lowpass + pan follow the Waker)
 * @property {AudioNode} beacon
 * @property {AudioNode} ui
 * @property {AudioNode} sendOpen   wet input of the open-desert slapback
 * @property {AudioNode} sendLong   wet input of the rock reverb
 * @property {BiquadFilterNode} [creatureLP]
 * @property {StereoPannerNode} [creaturePan]
 */

/**
 * Synth engine. With `ac === null` it is an inert stub (no audio yet: before the unlock
 * gesture, or in Node).
 * @param {BaseAudioContext|null} ac
 * @param {{ buses: Buses, budget?: ReturnType<typeof audioBudget>, kit?: ReturnType<typeof createKit> }} [opts]
 */
export function createSynths(ac, opts) {
  if (!ac || !opts) {
    return {
      update() {},
      play() {
        return null;
      },
      rumbleLevel: 0,
      voiceCount: 0,
      dispose() {},
    };
  }
  const kit = opts.kit ?? createKit(ac);
  const B = opts.buses;
  let budget = opts.budget ?? AUDIO_BUDGETS.medium;
  /** @type {Voice[]} */
  const voices = [];

  /** Admit a new voice under the cap, stealing the oldest lowest-priority one. */
  function voice(prio, dest) {
    let live = 0;
    for (let i = voices.length - 1; i >= 0; i--) {
      if (voices[i].dead || voices[i].end < ac.currentTime) voices.splice(i, 1);
      else live++;
    }
    if (live >= budget.voiceCap) {
      let victim = null;
      for (const v of voices) if (!victim || v.prio < victim.prio || (v.prio === victim.prio && v.born < victim.born)) victim = v;
      if (!victim || victim.prio > prio) return null;
      victim.kill();
      voices.splice(voices.indexOf(victim), 1);
    }
    const v = new Voice(kit, prio, dest);
    voices.push(v);
    return v;
  }

  // ---- one-shot recipes -------------------------------------------------------------------

  /**
   * One stomp of the call (v2-call-and-ride A.6). `call` is the third, deeper and longer.
   * @param {Voice} v @param {number} t0 @param {boolean} call
   */
  function stompVoice(v, t0, call) {
    // Spec peaks -5 / -9 dB; the trims bring the summed layers onto them (offline check).
    const L = dbToGain(call ? -5 - 3.3 : -9 - 2.2);
    // (1) Sub: a sine gliding down, 4 ms attack.
    glide(v, t0, call ? 52 : 62, call ? 27 : 34, call ? 0.28 : 0.16, 0.004, call ? 0.075 : 0.04, L);
    // (2) Body, so it exists on laptop speakers.
    glide(v, t0, call ? 120 : 150, call ? 70 : 95, 0.07, 0.003, call ? 0.035 : 0.025, L * dbToGain(-6));
    // (3) Blow: low brown noise.
    const gb = v.gain(0);
    v.noise('brown', t0, t0 + 0.12).connect(v.filter('lowpass', 180)).connect(gb).connect(v.out);
    envAD(gb.gain, t0, L * 2.5, 0.003, call ? 0.09 : 0.06);
    // (4) Sandy tail: pink noise through a bandpass swept down.
    const tail = call ? 0.6 : 0.35;
    const bp = v.filter('bandpass', 1800, 0.8);
    sweep(bp.frequency, t0, 1800, 700, tail);
    const gt = v.gain(0);
    v.noise('pink', t0, t0 + tail + 0.05).connect(bp).connect(gt).connect(v.out);
    envAD(gt.gain, t0, L * dbToGain(-15) * 2.5, 0.015, tail);
    // (5) Grit: scattered grains (skipped on the Low audio budget).
    if (budget.gritRate) {
      const n = 5 + Math.floor(kit.rand() * 4);
      for (let i = 0; i < n; i++) tick(v, t0 + 0.08 + kit.rand() * 0.32, 3000 + kit.rand() * 3000, 4, 0.0005, 0.004 + kit.rand() * 0.004, dbToGain(-30) * 3);
    }
  }

  /** Roar voice (spec 2.2). @param {Voice} v */
  function roarVoice(v, t0, level, dest = v.out) {
    const t1 = t0 + 4.2;
    const shaper = v.node(ac.createWaveShaper());
    shaper.curve = kit.shaper3;
    shaper.oversample = '2x';
    const pre = v.gain(0.45);
    for (const f of [P(2), P(3)]) {
      const o = v.osc('sawtooth', f, t0, t1);
      o.frequency.setValueAtTime(f, t0);
      o.frequency.linearRampToValueAtTime(f * 0.8, t0 + 2.2);
      o.connect(pre);
    }
    pre.connect(shaper);
    const am = v.gain(1);
    v.lfo(am.gain, 18, 0.25, t0, t1);
    for (const [f, q] of [[220, 4], [480, 5], [1100, 6]]) shaper.connect(v.filter('bandpass', f, q)).connect(am);
    v.noise('pink', t0, t1).connect(v.filter('bandpass', 700, 1)).connect(v.gain(dbToGain(-14) * 3)).connect(am);
    const vca = v.gain(0);
    am.connect(vca).connect(dest);
    vca.gain.setValueAtTime(0.0001, t0);
    vca.gain.linearRampToValueAtTime(level, t0 + 0.25);
    vca.gain.setValueAtTime(level, t0 + 1.45);
    vca.gain.setTargetAtTime(0.0001, t0 + 1.45, 0.5);
    const sub = v.osc('sine', 55, t0, t1);
    sub.frequency.setValueAtTime(55, t0);
    sub.frequency.exponentialRampToValueAtTime(30, t0 + 2.2);
    const sg = v.gain(0);
    sub.connect(sg).connect(dest);
    envAT(sg.gain, t0, level * 0.9, 0.25, 0.7);
  }

  /** Bandpassed noise tick. */
  function tick(v, t0, f, q, a, d, level, kind = 'white', dest = v.out) {
    const g = v.gain(0);
    v.noise(kind, t0, t0 + a + d + 0.02).connect(v.filter('bandpass', f, q)).connect(g).connect(dest);
    envAD(g.gain, t0, level, a, d);
  }

  /** Noise impulse ringing a set of resonators. */
  function knock(v, t0, freqs, q, d, level, dest = v.out) {
    const g = v.gain(0);
    const n = v.noise('white', t0, t0 + d + 0.05);
    n.connect(g);
    envAD(g.gain, t0, 1, 0.0005, 0.003);
    const out = v.gain(0);
    for (const f of freqs) g.connect(v.filter('bandpass', f, q)).connect(out);
    out.connect(dest);
    out.gain.setValueAtTime(level * q * 0.6, t0);
    out.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
  }

  /** Sine with exponential pitch glide. */
  function glide(v, t0, f0, f1, dur, a, tau, level, dest = v.out) {
    const o = v.osc('sine', f0, t0, t0 + a + tau * 6 + 0.02);
    sweep(o.frequency, t0, f0, f1, dur);
    const g = v.gain(0);
    o.connect(g).connect(dest);
    envAT(g.gain, t0, level, a, tau);
  }

  /** FM bell (beacon strike / answers). */
  function bell(v, t0, f, level, index, decay) {
    const t1 = t0 + decay + 0.1;
    const car = v.osc('sine', f, t0, t1);
    const mod = v.osc('sine', f * 1.41, t0, t1);
    const mg = v.gain(0);
    mod.connect(mg).connect(car.frequency);
    mg.gain.setValueAtTime(index * f * 1.41, t0);
    mg.gain.setTargetAtTime(0, t0, 0.8);
    const g = v.gain(0);
    car.connect(g).connect(v.out);
    envAD(g.gain, t0, level, 0.003, decay);
  }

  /** @param {number} r ±fraction @returns {number} */
  const jit = (r) => 1 + (kit.rand() * 2 - 1) * r;

  /** Footstep recipes (spec 2.2). */
  function step(v, t0, surface, sprint, mult = 1, thud = 1, drag = 0) {
    const mk = dbToGain(STEP_MAKEUP_DB[surface] ?? STEP_MAKEUP_DB.sand);
    const lv = (db) => dbToGain(db + (kit.rand() * 4 - 2) + (sprint ? 3 : 0)) * mult;
    const dk = (d) => d * jit(0.25) * (sprint ? 0.8 : 1);
    if (surface === 'rock') {
      tick(v, t0, 2800 * jit(0.2), 2, 0.001, 0.005, lv(-20) * mk);
      knock(v, t0, [310 * jit(0.2), 520 * jit(0.2)], 12, dk(0.05), lv(-20) * mk * thud);
      tick(v, t0 + 0.01, 3500 * jit(0.2), 1, 0.004, dk(0.06), lv(-32) * mk);
    } else if (surface === 'salt') {
      const n = 3 + Math.floor(kit.rand() * 3);
      for (let i = 0; i < n; i++) tick(v, t0 + kit.rand() * 0.07, 3200 + kit.rand() * 2300, 3, 0.001, 0.006 + kit.rand() * 0.006, lv(-22) * mk);
      glide(v, t0, 140, 140, 0.04, 0.002, 0.012, lv(-30) * thud);
    } else if (surface === 'water') {
      const g = v.gain(0);
      const lp = v.filter('lowpass', 3000);
      sweep(lp.frequency, t0, 3000, 500, 0.22);
      v.noise('white', t0, t0 + 0.3).connect(lp).connect(g).connect(v.out);
      envAD(g.gain, t0, lv(-20) * mk, 0.005, dk(0.22));
      const nb = 2 + Math.floor(kit.rand() * 2);
      for (let i = 0; i < nb; i++) glide(v, t0 + kit.rand() * 0.18, 400, 900, 0.035, 0.002, 0.009, lv(-30));
    } else {
      tick(v, t0, 1400 * jit(0.2), 0.7, 0.004, dk(0.11), lv(-20) * mk);
      glide(v, t0, 70, 45, 0.06, 0.003, 0.02, lv(-30) * thud);
      const g = v.gain(0);
      v.noise('white', t0, t0 + 0.25).connect(v.filter('highpass', 4000 * jit(0.2))).connect(g).connect(v.out);
      envAD(g.gain, t0, lv(-34) * mk, 0.004, dk(0.18));
      if (drag > 0.3) {
        // The foot brushed over the sand: a soft hiss that swells and dies away.
        const b = v.gain(0);
        v.noise('pink', t0, t0 + 0.5).connect(v.filter('bandpass', 2600 * jit(0.2))).connect(b).connect(v.out);
        envAD(b.gain, t0, lv(-30) * mk * drag, 0.07, dk(0.3));
      }
    }
  }

  let stepPan = 0.08;
  /** @type {Array<number>} */
  const litOrder = [];
  /** @param {number[]} hzs */
  const mergeLit = (hzs) => {
    for (const f of hzs) if (!litOrder.includes(f)) litOrder.push(f);
  };
  let duckOverrideUntil = 0;

  /**
   * One-shot recipes by name. Each receives (t0, opts) and returns its Voice (or null).
   * @type {Record<string, (t0: number, o: any) => Voice|null>}
   */
  const R = {
    // The stomping call (v2-call-and-ride A.6): a sub thud that laptop speakers still carry
    // through its body layer, a short blow of low noise, a sandy tail and a few grains.
    stomp(t0) {
      const v = voice(VOICE_PRIORITY.horn, B.world);
      if (!v) return null;
      stompVoice(v, t0, false);
      return v.done();
    },
    stompCall(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.horn, B.world);
      if (!v) return null;
      stompVoice(v, t0, true);
      v.out.connect(v.gain(dbToGain(-12))).connect(B.sendOpen);
      v.out.connect(v.gain(0.35 * (o.rockiness ?? 0))).connect(B.sendLong);
      return v.done();
    },
    stompFail(t0) {
      const v = voice(VOICE_PRIORITY.horn, B.world);
      if (!v) return null;
      knock(v, t0, [240 * jit(0.05), 610 * jit(0.05)], 10, 0.04, dbToGain(-14 + 6.8) * 1.6);
      const g = v.gain(0);
      v.noise('white', t0, t0 + 0.05).connect(v.filter('highpass', 2500)).connect(g).connect(v.out);
      envAD(g.gain, t0, dbToGain(-22 + 6.8), 0.001, 0.03);
      return v.done();
    },
    // The anchor hooks: iron biting hide, iron coming free, and a rein taking the strain.
    hookSet(t0) {
      const v = voice(VOICE_PRIORITY.tether, B.world);
      if (!v) return null;
      knock(v, t0, [310, 870, 1420], 14, 0.09, dbToGain(-12) * 0.55);
      glide(v, t0, 140, 90, 0.05, 0.002, 0.018, dbToGain(-14));
      return v.done();
    },
    hookFree(t0) {
      const v = voice(VOICE_PRIORITY.tether, B.world);
      if (!v) return null;
      knock(v, t0 + 0.03, [520, 1310], 20, 0.12, dbToGain(-18 + 9.5) * 0.5);
      const bp = v.filter('bandpass', 1600, 1.4);
      sweep(bp.frequency, t0, 2400, 900, 0.15);
      const g = v.gain(0);
      v.noise('pink', t0, t0 + 0.2).connect(bp).connect(g).connect(v.out);
      envAD(g.gain, t0, dbToGain(-22 + 9.5) * 2.2, 0.01, 0.15);
      return v.done();
    },
    lineCreak(t0, o = {}) {
      if (!budget.gritRate) return null;
      const v = voice(VOICE_PRIORITY.tether, B.world);
      if (!v) return null;
      const t1 = t0 + 0.27;
      const saw = v.osc('sawtooth', 70, t0, t1);
      sweep(saw.frequency, t0, 70, 110, 0.25);
      const am = v.gain(1);
      v.lfo(am.gain, 18 + kit.rand() * 12, 0.7, t0, t1);
      const g = v.gain(0);
      saw.connect(v.filter('bandpass', 600, 3)).connect(am).connect(g).connect(v.out);
      const lvl = dbToGain((o.db ?? -30) - 10.7) * 3;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(lvl, t0 + 0.04);
      g.gain.setValueAtTime(lvl, t0 + 0.18);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.25);
      return v.done();
    },
    reply(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.creature, B.world);
      if (!v) return null;
      const t = t0 + 1.2 + soundDelay(o.distance ?? 525);
      const p = v.pan(o.pan ?? 0);
      p.connect(v.out);
      const sub = v.osc('sine', 36.7, t, t + 2.7);
      sweep(sub.frequency, t, 36.7, 33, 2.5);
      const sg = v.gain(0);
      sub.connect(sg).connect(p);
      sg.gain.setValueAtTime(0.0001, t);
      sg.gain.linearRampToValueAtTime(dbToGain(-20), t + 1.2);
      sg.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
      const lp = v.filter('lowpass', 500);
      lp.connect(p);
      roarVoice(v, t + 0.2, dbToGain(-30), lp);
      return v.done();
    },
    roar(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.creature, B.creature);
      if (!v) return null;
      roarVoice(v, t0 + soundDelay(o.distance ?? 0), dbToGain(-6) * distGain(o.distance ?? 0, 200, 1.1));
      return v.done();
    },
    exhale(t0) {
      const v = voice(VOICE_PRIORITY.creature, B.creature);
      if (!v) return null;
      const lp = v.filter('lowpass', 1800, 0.7);
      sweep(lp.frequency, t0, 1800, 300, 1.6);
      const g = v.gain(0);
      v.noise('pink', t0, t0 + 2).connect(lp).connect(g).connect(v.out);
      envAD(g.gain, t0, dbToGain(-18) * 1.1, 0.3, 1.6);
      return v.done();
    },
    dive(t0) {
      const v = voice(VOICE_PRIORITY.creature, B.creature);
      if (!v) return null;
      glide(v, t0, 40, 22, 2.2, 0.1, 0.7, dbToGain(-10));
      const g = v.gain(0);
      v.noise('pink', t0, t0 + 2.4).connect(v.filter('bandpass', 900, 0.5)).connect(g).connect(v.out);
      envAD(g.gain, t0, 0.3, 0.05, 2);
      return v.done();
    },
    surge(t0) {
      const v = voice(VOICE_PRIORITY.creature, B.creature);
      if (!v) return null;
      const bp = v.filter('bandpass', 300, 1.2);
      sweep(bp.frequency, t0, 300, 1800, 0.7);
      const g = v.gain(0);
      v.noise('pink', t0, t0 + 1.2).connect(bp).connect(g).connect(v.out);
      envAD(g.gain, t0, dbToGain(-16) * 1.5, 0.15, 0.9);
      glide(v, t0, D1, D1, 0.8, 0.2, 0.3, dbToGain(-16));
      return v.done();
    },
    breach(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.creature, B.creature);
      if (!v) return null;
      const d = o.distance ?? 0;
      const t = t0 + soundDelay(d);
      const k = (0.5 + 0.5 * clamp(o.intensity ?? 1)) * distGain(d, 300, 1.1);
      duckOverrideUntil = t + 1.2;
      const g1 = v.gain(0);
      v.noise('white', t, t + 0.03).connect(v.filter('highpass', 1000)).connect(g1).connect(v.out);
      envAD(g1.gain, t, dbToGain(-6) * k, 0.0005, 0.008);
      glide(v, t, 60, 24, 1.2, 0.005, 0.6, dbToGain(-4) * k);
      const g3 = v.gain(0);
      v.noise('brown', t, t + 2).connect(v.filter('lowpass', 120)).connect(g3).connect(v.out);
      envAT(g3.gain, t, dbToGain(-6) * k * 1.5, 0.005, 0.3);
      const lp = v.filter('lowpass', 400, 0.7);
      lp.frequency.setValueAtTime(400, t);
      lp.frequency.exponentialRampToValueAtTime(5000, t + 0.25);
      lp.frequency.exponentialRampToValueAtTime(600, t + 2.75);
      const am = v.gain(1);
      v.lfo(am.gain, 35, 0.5, t, t + 6);
      const g4 = v.gain(0);
      v.noise('pink', t, t + 6).connect(lp).connect(am).connect(g4).connect(v.out);
      envAT(g4.gain, t, dbToGain(-12) * k * 1.5, 0.08, 0.9);
      return v.done();
    },
    collide(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.creature, B.creature);
      if (!v) return null;
      const k = 0.5 + 0.5 * clamp(o.intensity ?? 1);
      const g = v.gain(0);
      v.noise('brown', t0, t0 + 1.5).connect(v.filter('lowpass', 120)).connect(g).connect(v.out);
      envAT(g.gain, t0, dbToGain(-8) * k * 3, 0.005, 0.3);
      knock(v, t0, [180, 310, 470], 12, 0.35, dbToGain(-12) * k);
      for (let i = 0; i < 6; i++) tick(v, t0 + kit.rand() * 0.4, 400 + kit.rand() * 500, 6, 0.003, 0.04 + kit.rand() * 0.05, dbToGain(-14) * k);
      return v.done();
    },
    creak(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.grain, B.creature);
      if (!v) return null;
      tick(v, t0, 400 + kit.rand() * 500, 6, 0.003, 0.04 + kit.rand() * 0.05, dbToGain(-10) * (o.gain ?? 1));
      return v.done();
    },
    grit(t0) {
      const v = voice(VOICE_PRIORITY.grit, B.world);
      if (!v) return null;
      const p = v.pan((kit.rand() * 2 - 1) * 0.7);
      p.connect(v.out);
      tick(v, t0, 5000 + kit.rand() * 3000, 4, 0.0003, 0.001 + kit.rand() * 0.001, dbToGain(-32 + kit.rand() * 6) * 4, 'white', p);
      return v.done();
    },
    step(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.step, B.world);
      if (!v) return null;
      stepPan = -stepPan;
      v.out.disconnect();
      v.out.connect(v.pan(stepPan)).connect(B.world);
      // A careful step (weight under 1) is quieter, its thud most of all.
      const w = Math.min(1, Math.max(0, o.weight ?? 1));
      step(v, t0, o.surface ?? 'sand', !!o.sprint, 0.5 + 0.5 * w, 0.3 + 0.7 * w, o.drag ?? 0);
      return v.done();
    },
    jump(t0) {
      const v = voice(VOICE_PRIORITY.step, B.world);
      if (!v) return null;
      tick(v, t0, 2200, 0.8, 0.02, 0.07, dbToGain(-30) * 3.2, 'pink');
      return v.done();
    },
    land(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.step, B.world);
      if (!v) return null;
      const m = Math.min(1 + (o.speed ?? 0) / 6, dbToGain(9));
      step(v, t0, o.surface ?? 'sand', false, m, 2);
      return v.done();
    },
    tether(t0) {
      const v = voice(VOICE_PRIORITY.tether, B.world);
      if (!v) return null;
      // Two hooks thrown: two rope whooshes 60 ms apart, then the lines creak as they take
      // the Caller's weight (the bite itself is `hookSet`, on ride:hooks:set).
      for (const dt of [0, 0.06]) {
        const bp = v.filter('bandpass', 500, 2.5);
        sweep(bp.frequency, t0 + dt, 500, 3500, 0.18);
        const g = v.gain(0);
        v.noise('pink', t0 + dt, t0 + dt + 0.25).connect(bp).connect(g).connect(v.out);
        envAD(g.gain, t0 + dt, dbToGain(-13 + 5.8) * 3, 0.03, 0.18);
      }
      const tc = t0 + 0.24;
      const saw = v.osc('sawtooth', 90, tc, tc + 1.7);
      const am = v.gain(1);
      v.lfo(am.gain, 25, 0.6, tc, tc + 1.7);
      const gs = v.gain(0);
      saw.connect(v.filter('bandpass', 600, 5)).connect(am).connect(gs).connect(v.out);
      gs.gain.setValueAtTime(0.0001, tc);
      gs.gain.linearRampToValueAtTime(dbToGain(-28) * 2, tc + 0.2);
      gs.gain.setValueAtTime(dbToGain(-28) * 2, tc + 1.5);
      gs.gain.exponentialRampToValueAtTime(0.0001, tc + 1.65);
      return v.done();
    },
    mountDone(t0) {
      const v = voice(VOICE_PRIORITY.tether, B.world);
      if (!v) return null;
      glide(v, t0, 80, 50, 0.09, 0.003, 0.03, dbToGain(-16));
      tick(v, t0, 2200, 0.8, 0.02, 0.07, dbToGain(-30) * 3.2, 'pink');
      return v.done();
    },
    dismount(t0) {
      const v = voice(VOICE_PRIORITY.step, B.world);
      if (!v) return null;
      const bp = v.filter('bandpass', 1400, 0.7);
      sweep(bp.frequency, t0, 1400, 700, 0.5);
      const g = v.gain(0);
      v.noise('white', t0, t0 + 0.6).connect(bp).connect(g).connect(v.out);
      envAD(g.gain, t0, dbToGain(-20), 0.02, 0.48);
      return v.done();
    },
    beaconStrike(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.beacon, B.beacon);
      if (!v) return null;
      const f = o.hz ?? P(4);
      bell(v, t0, f, dbToGain(-10), 5, 3);
      const answers = o.answers ?? [];
      for (let i = 0; i < answers.length; i++) bell(v, t0 + 0.6 + 0.18 * i, answers[i], dbToGain(-20), 2, 1.5);
      v.out.connect(v.gain(0.35)).connect(B.sendLong);
      return v.done();
    },
    bloom(t0) {
      const v = voice(VOICE_PRIORITY.ui, B.world);
      if (!v) return null;
      for (let i = 0; i < 5; i++) {
        const o = v.osc('sine', P(16 + Math.floor(kit.rand() * 13)), t0 + 0.03 * i, t0 + 0.03 * i + 0.95);
        const g = v.gain(0);
        o.connect(g).connect(v.out);
        envAD(g.gain, t0 + 0.03 * i, dbToGain(-22) / 3, 0.002, 0.9);
      }
      v.out.connect(v.gain(0.4)).connect(B.sendLong);
      return v.done();
    },
    toast(t0) {
      const v = voice(VOICE_PRIORITY.ui, B.ui);
      if (!v) return null;
      for (const n of [8, 12]) {
        const o = v.osc('sine', P(n), t0, t0 + 0.65);
        const g = v.gain(0);
        o.connect(g).connect(v.out);
        envAD(g.gain, t0, dbToGain(-26) / 2, 0.008, 0.6);
      }
      return v.done();
    },
    uiHover(t0) {
      const v = voice(VOICE_PRIORITY.ui, B.ui);
      if (!v) return null;
      tick(v, t0, 2200, 6, 0.0015, 0.025, dbToGain(-30) * 4.8);
      return v.done();
    },
    uiSelect(t0, o = {}) {
      const v = voice(VOICE_PRIORITY.ui, B.ui);
      if (!v) return null;
      const [a, b] = o.back ? [440, 990] : [620, 1480];
      knock(v, t0, [a], 18, 0.07, dbToGain(-20));
      knock(v, t0, [b], 9, 0.07, dbToGain(-24));
      glide(v, t0, 110, 110, 0.03, 0.002, 0.01, dbToGain(-20));
      return v.done();
    },
    uiBack(t0) {
      return R.uiSelect(t0, { back: true });
    },
    uiSlider(t0) {
      return R.uiHover(t0);
    },
    uiMap(t0) {
      const v = voice(VOICE_PRIORITY.ui, B.ui);
      if (!v) return null;
      const g = v.gain(0);
      v.noise('pink', t0, t0 + 0.3).connect(v.filter('bandpass', 3000, 0.7)).connect(g).connect(v.out);
      const lobes = [0, 0.07 + kit.rand() * 0.03, 0.16 + kit.rand() * 0.04];
      g.gain.setValueAtTime(0.0001, t0);
      for (const l of lobes) {
        g.gain.linearRampToValueAtTime(dbToGain(-22) * (0.6 + 0.4 * kit.rand()), t0 + l + 0.025);
        g.gain.linearRampToValueAtTime(0.0001, t0 + l + 0.07);
      }
      return v.done();
    },
  };

  /**
   * Play a one-shot now (or at `opts.at`).
   * @param {string} name one of ONE_SHOTS @param {object} [o]
   * @returns {Voice|null}
   */
  function play(name, o = {}) {
    const fn = R[name];
    if (!fn) return null;
    return fn(o.at ?? ac.currentTime + 0.01, o);
  }

  // ---- continuous layers (spec 2.1), built once ------------------------------------------

  /** @type {AudioScheduledSourceNode[]} */
  const loops = [];
  const T0 = ac.currentTime;
  const lsrc = (buf, rate = 1) => {
    const s = loopSource(kit, buf, T0, rate);
    loops.push(s);
    return s;
  };
  const lfo = (param, hz, depth) => loops.push(randomLfo(kit, param, hz, depth, T0));
  const osc = (type, f) => {
    const o = ac.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.start(T0);
    loops.push(o);
    return o;
  };
  const sink = (dest, v = 0) => {
    const g = gainNode(ac, v);
    g.connect(dest);
    return g;
  };
  const nw = [lsrc(kit.white), lsrc(kit.white)];
  const np = [lsrc(kit.pink), lsrc(kit.pink)];
  const nb = [lsrc(kit.brown), lsrc(kit.brown)];

  // Make-up gains bring each filtered layer to the spec's dB at the bus input (calibrated with
  // the offline render check: narrow bands of noise carry far less energy than the source).
  const L = {
    body: sink(B.world),
    whoosh: gainNode(ac, 0),
    whooshBP: [biquad(ac, 'bandpass', 600, 0.8), biquad(ac, 'bandpass', 600, 0.8)],
    whistle: gainNode(ac, 0),
    whistlePan: ac.createStereoPanner(),
    whistleBP: [biquad(ac, 'bandpass', 1150, 14), biquad(ac, 'bandpass', 1730, 14)],
    buffet: sink(B.world),
    salt: sink(B.world),
    wake: sink(B.world),
    wakeBP: biquad(ac, 'bandpass', 6000, 0.6),
    roarMid: sink(B.world),
    roarLow: sink(B.world),
    stormRoar: sink(B.world),
    stormBlast: gainNode(ac, 0),
    stormBlastPan: ac.createStereoPanner(),
    stormHowl: sink(B.world),
    howlBP: [biquad(ac, 'bandpass', 500, 20), biquad(ac, 'bandpass', 700, 20)],
    howlB2: gainNode(ac, 1),
    sub: sink(B.creature),
    subOsc: [osc('sine', D1), osc('sine', D1 * 1.5 + 0.7)],
    grind: sink(B.creature),
    grindLP: biquad(ac, 'lowpass', 90),
    grindAM: osc('sine', 4),
  };
  nb[0].connect(biquad(ac, 'lowpass', 180, 0.7)).connect(gainNode(ac, 1.6)).connect(L.body);
  const flutter = sink(B.world, 1);
  lfo(flutter.gain, 7, 0.06);
  L.whoosh.connect(flutter);
  for (let k = 0; k < 2; k++) {
    const pn = ac.createStereoPanner();
    pn.pan.value = k ? 0.6 : -0.6;
    np[k].connect(L.whooshBP[k]).connect(gainNode(ac, 1.6)).connect(pn).connect(L.whoosh);
  }
  L.whistle.connect(L.whistlePan).connect(B.world);
  for (const bp of L.whistleBP) np[0].connect(bp).connect(gainNode(ac, 7)).connect(L.whistle);
  {
    const am = gainNode(ac, 1);
    lfo(am.gain, 9, 0.7);
    nb[1].connect(biquad(ac, 'lowpass', 120)).connect(gainNode(ac, 0.15)).connect(am).connect(L.buffet);
  }
  // One grain modulator shared by the saltation and wake hiss.
  const grainAM = gainNode(ac, 1);
  const wakeAM = gainNode(ac, 1);
  {
    const d = gainNode(ac, 0.5);
    lsrc(kit.slow, 35 / SLOW_FC).connect(d);
    d.connect(grainAM.gain);
    d.connect(wakeAM.gain);
  }
  nw[0].connect(biquad(ac, 'highpass', 5000)).connect(biquad(ac, 'bandpass', 7500, 0.7)).connect(gainNode(ac, 2.5)).connect(grainAM).connect(L.salt);
  nw[1].connect(biquad(ac, 'highpass', 2500)).connect(L.wakeBP).connect(gainNode(ac, 0.7)).connect(wakeAM).connect(L.wake);
  np[1].connect(biquad(ac, 'bandpass', 900, 0.5)).connect(gainNode(ac, 0.35)).connect(L.roarMid);
  nb[0].connect(biquad(ac, 'lowpass', 260)).connect(gainNode(ac, 0.3)).connect(L.roarLow);
  nb[1].connect(biquad(ac, 'lowpass', 400)).connect(gainNode(ac, 0.3)).connect(L.stormRoar);
  {
    const am = gainNode(ac, 1);
    lfo(am.gain, 12, 0.6);
    nw[0].connect(biquad(ac, 'bandpass', 3200, 0.5)).connect(gainNode(ac, 1)).connect(am).connect(L.stormBlast);
    L.stormBlast.connect(L.stormBlastPan).connect(B.world);
  }
  np[0].connect(L.howlBP[0]).connect(gainNode(ac, 5)).connect(L.stormHowl);
  np[1].connect(L.howlBP[1]).connect(L.howlB2).connect(gainNode(ac, 5)).connect(L.stormHowl);
  {
    const pre = gainNode(ac, 0.5);
    L.subOsc[0].connect(pre);
    L.subOsc[1].connect(pre);
    const sh = ac.createWaveShaper();
    sh.curve = kit.shaper25;
    sh.oversample = '2x';
    pre.connect(sh).connect(biquad(ac, 'lowpass', 140)).connect(gainNode(ac, 0.15)).connect(L.sub);
    const am = gainNode(ac, 1);
    const depth = gainNode(ac, 0.35);
    L.grindAM.connect(depth).connect(am.gain);
    nb[0].connect(L.grindLP).connect(gainNode(ac, 0.3)).connect(am).connect(L.grind);
  }

  // ---- beacon voices (spec 2.3) ----------------------------------------------------------

  const SONG_N = 6;
  /**
   * One live beacon voice (10 sources); retuned when it moves to another beacon. Built only
   * while a beacon is within hearing range and stopped after `SLOT_IDLE` s of silence.
   */
  function makeSlot(f) {
    const now = ac.currentTime;
    /** @type {AudioScheduledSourceNode[]} */
    const srcs = [];
    const so = (type, hz) => {
      const o = ac.createOscillator();
      o.type = type;
      o.frequency.value = hz;
      o.start(now);
      srcs.push(o);
      return o;
    };
    const out = gainNode(ac, 1);
    const lp = biquad(ac, 'lowpass', 18000);
    const pan = ac.createStereoPanner();
    out.connect(lp).connect(pan).connect(B.beacon);
    const hum = gainNode(ac, 0);
    hum.connect(out);
    const humOsc = [so('sine', f / 2), so('sine', f / 2 + 0.4)];
    for (const o of humOsc) o.connect(gainNode(ac, 0.5)).connect(hum);
    const song = gainNode(ac, 0);
    song.connect(out);
    const partials = [];
    // Two slow random modulators (odd / even partials) make the tone shimmer without beating.
    const mods = [0, 1].map(() => {
      const s = loopSource(kit, kit.slow, now, (0.07 + kit.rand() * 0.16) / SLOW_FC);
      srcs.push(s);
      return s;
    });
    for (let n = 1; n <= SONG_N; n++) {
      const amp = 0.35 / Math.pow(n, 1.2);
      const o = so('sine', f * n * Math.sqrt(1 + 0.0004 * n * n));
      const pg = gainNode(ac, amp);
      mods[n & 1].connect(gainNode(ac, 0.5 * amp)).connect(pg.gain);
      o.connect(pg).connect(song);
      partials.push(o);
    }
    const nbp = biquad(ac, 'bandpass', f, 30);
    const nIn = gainNode(ac, dbToGain(-18) * 6);
    np[0].connect(nbp).connect(nIn).connect(song);
    return { beacon: -1, want: -1, retuneAt: 0, silentAt: now, f, out, lp, pan, hum, humOsc, song, partials, nbp, srcs };
  }
  /** Seconds a beacon voice may stay silent and unassigned before its sources stop. */
  const SLOT_IDLE = 4;
  /** @param {ReturnType<typeof makeSlot>} s */
  function dropSlot(s) {
    for (const x of s.srcs) {
      x.stop();
      x.disconnect();
    }
    np[0].disconnect(s.nbp);
    s.out.disconnect();
    slots.splice(slots.indexOf(s), 1);
  }
  /** @param {ReturnType<typeof makeSlot>} s @param {number} f @param {number} t */
  function retune(s, f, t) {
    s.f = f;
    s.humOsc[0].frequency.setValueAtTime(f / 2, t);
    s.humOsc[1].frequency.setValueAtTime(f / 2 + 0.4, t);
    for (let n = 1; n <= SONG_N; n++) s.partials[n - 1].frequency.setValueAtTime(f * n * Math.sqrt(1 + 0.0004 * n * n), t);
    s.nbp.frequency.setValueAtTime(f, t);
  }
  /** Live beacon voices, built on demand up to the budget. @type {ReturnType<typeof makeSlot>[]} */
  const slots = [];
  const candIdx = [-1, -1, -1];
  const candD = [0, 0, 0];

  /** @type {{osc: OscillatorNode, bp: BiquadFilterNode, g: GainNode, last: number}|null} */
  let wakeVoice = null;
  let completeChord = false;

  // ---- per-tick state (no allocation) -----------------------------------------------------

  const inp = {
    w: 0, a: 0, s: 0, sandy: true, windDotRight: 0, v: 0, emergence: 0, riding: false, surge: false,
    sliding: false, slideSpeed: 0, wormPresent: false, wormD: 0, wormV: 0, ridden: false,
  };
  /** @type {Record<string, number>} */
  const T = {};
  const nrm = { x: 0, y: 1, z: 0 };
  let acc = 0;
  let lastHeading = 0;
  let surging = false;
  let rumbleLevel = 0;
  const walk = { k1: 1, k2: 1, h1: 500, h2: 700, nextWhistle: 0, nextHowl: 0 };
  let rx = 1;
  let rz = 0;

  /** @param {AudioParam} p @param {number} v @param {number} now @param {number} [tau] */
  const to = (p, v, now, tau = 0.1) => p.setTargetAtTime(v, now, tau);

  /**
   * 30 Hz refresh of every continuous parameter from `ctx.state` / `ctx.world`.
   * @param {number} dt @param {import('../main.js').Ctx} ctx
   */
  function update(dt, ctx) {
    acc += dt;
    if (acc < 1 / 30) return;
    const tick = acc;
    acc = 0;
    const now = ac.currentTime;
    const st = ctx.state;
    const W = ctx.world;
    const worm = st.worm;
    const pl = st.player;
    const riding = st.mode === 'riding' || worm.phase === 'ridden';
    const lis = riding ? worm.saddle : pl.position;
    const e = ctx.camera.matrixWorld.elements;
    const rl = Math.hypot(e[0], e[2]) || 1;
    rx = e[0] / rl;
    rz = e[2] / rl;

    const w = clamp(W.wind?.strength ?? 0);
    const wx = W.wind?.dir?.x ?? 1;
    const wz = W.wind?.dir?.y ?? 0;
    let vx = pl.velocity.x;
    let vz = pl.velocity.z;
    if (riding && vx * vx + vz * vz < 0.25) {
      vx = Math.sin(worm.heading) * worm.speed;
      vz = Math.cos(worm.heading) * worm.speed;
    }
    inp.w = w;
    inp.a = airspeed(vx, vz, wx, wz, w);
    inp.s = clamp(W.storm ?? 0);
    const surface = riding ? 'sand' : pl.surface;
    inp.sandy = surface === 'sand' || surface === 'salt';
    inp.windDotRight = wx * rx + wz * rz;
    inp.riding = riding;
    inp.v = riding ? worm.speed : 0;
    inp.emergence = worm.emergence ?? 1;
    inp.surge = surging;
    const hs = Math.hypot(pl.velocity.x, pl.velocity.z);
    inp.sliding = false;
    if (!riding && st.mode === 'foot' && hs > 2) {
      W.normalAt(pl.position.x, pl.position.z, nrm);
      inp.sliding = nrm.y < 0.788;
    }
    inp.slideSpeed = hs;
    inp.wormPresent = !!worm.present;
    inp.wormD = Math.hypot(worm.position.x - lis.x, worm.position.z - lis.z);
    inp.wormV = worm.speed;
    inp.ridden = riding;
    layerTargets(inp, T);
    rumbleLevel = T.rumble;

    to(L.body.gain, T.body, now, 0.2);
    to(L.whoosh.gain, T.whoosh, now, 0.2);
    for (let k = 0; k < 2; k++) to(L.whooshBP[k].frequency, T.whooshFc * (k ? 1.07 : 0.94), now, 0.3);
    to(L.whistle.gain, budget.whistle ? T.whistle : 0, now, 0.4);
    to(L.whistlePan.pan, T.whistlePan, now, 0.5);
    to(L.buffet.gain, T.buffet, now);
    to(L.salt.gain, T.salt, now, 0.3);
    to(L.wake.gain, T.wake, now);
    to(L.wakeBP.Q, T.wakeQ, now, 0.2);
    to(L.roarMid.gain, T.roarMid, now);
    to(L.roarLow.gain, T.roarLow, now);
    to(L.stormRoar.gain, T.stormRoar, now, 0.4);
    to(L.stormBlast.gain, T.stormBlast, now, 0.3);
    to(L.stormBlastPan.pan, -0.5 * inp.windDotRight, now, 0.5);
    to(L.stormHowl.gain, T.stormHowl, now, 0.5);
    to(L.howlB2.gain, budget.howlBands > 1 ? 1 : 0, now, 0.5);

    const ctau = worm.present ? 0.15 : 1.5;
    to(L.sub.gain, T.sub, now, ctau);
    to(L.grind.gain, T.grind, now, ctau);
    to(L.subOsc[0].frequency, T.subF0, now, 0.3);
    to(L.subOsc[1].frequency, T.subF0 * 1.5 + 0.7, now, 0.3);
    to(L.grindLP.frequency, T.grindLP, now, 0.3);
    to(L.grindAM.frequency, T.grindRate, now, 0.3);
    if (B.creatureLP) to(B.creatureLP.frequency, Math.min(T.creatureLP, B.creatureLP.context.sampleRate / 2), now, 0.2);
    if (B.creaturePan) {
      const p = riding || !worm.present ? 0 : panOf(worm.position.x - lis.x, worm.position.z - lis.z, rx, rz);
      to(B.creaturePan.pan, p, now, 0.1);
    }

    // Random walks (never periodic).
    if (now >= walk.nextWhistle) {
      walk.nextWhistle = now + 2 + kit.rand() * 3;
      to(L.whistleBP[0].frequency, 1150 * (0.88 + kit.rand() * 0.24), now, 1.5);
      to(L.whistleBP[1].frequency, 1730 * (0.88 + kit.rand() * 0.24), now, 1.5);
    }
    if (now >= walk.nextHowl) {
      walk.nextHowl = now + 3 + kit.rand() * 3;
      to(L.howlBP[0].frequency, 380 + kit.rand() * 240, now, 1.5);
      to(L.howlBP[1].frequency, 560 + kit.rand() * 340, now, 1.5);
    }

    // Poisson grains: plate creaks and storm grit.
    if (worm.present) {
      let turn = worm.heading - lastHeading;
      if (turn > Math.PI) turn -= 2 * Math.PI;
      if (turn < -Math.PI) turn += 2 * Math.PI;
      const rate = Math.min(budget.creakRate, budget.creakRate * (0.3 * clamp(worm.speed / 55) + (2 * Math.abs(turn)) / tick));
      const g = distGain(riding ? 0 : inp.wormD, 40);
      if (g > 0.02 && kit.rand() < rate * tick) play('creak', { gain: g });
    }
    lastHeading = worm.heading;
    if (inp.s > 0.2 && budget.gritRate > 0) {
      const n = budget.gritRate * inp.s * inp.s * tick;
      if (kit.rand() < n - Math.floor(n)) play('grit');
      for (let i = 0; i < Math.floor(n); i++) play('grit', { at: now + kit.rand() * tick });
    }

    updateBeacons(st.objectives?.beacons, lis, now);
    if (wakeVoice && now - wakeVoice.last > 0.25) to(wakeVoice.g.gain, 0, now, 0.3);
    if (wakeVoice && now - wakeVoice.last > 3) {
      for (const x of wakeVoice.srcs) {
        x.stop();
        x.disconnect();
      }
      wakeVoice.g.disconnect();
      wakeVoice = null;
    }
  }

  /** Assign live beacon voices to the nearest beacons within 700 m and drive their levels. */
  function updateBeacons(list, lis, now) {
    const n = Math.min(budget.beaconVoices, 3);
    candIdx[0] = candIdx[1] = candIdx[2] = -1;
    if (list && !completeChord) {
      for (let i = 0; i < list.length; i++) {
        const d = Math.hypot(list[i].x - lis.x, list[i].z - lis.z);
        // Lit beacons sing out to 700 m; an unlit one only hums within 120 m.
        if (d > (list[i].lit ? 700 : 150)) continue;
        for (let k = 0; k < n; k++) {
          if (candIdx[k] < 0 || d < candD[k]) {
            for (let j = n - 1; j > k; j--) {
              candIdx[j] = candIdx[j - 1];
              candD[j] = candD[j - 1];
            }
            candIdx[k] = i;
            candD[k] = d;
            break;
          }
        }
      }
    }
    for (let k = 0; k < slots.length; k++) {
      const s = slots[k];
      if (k >= n || (s.want >= 0 && candIdx.indexOf(s.want) < 0)) s.want = -1;
    }
    for (let c = 0; c < n; c++) {
      const b = candIdx[c];
      if (b < 0) continue;
      let held = false;
      for (const s of slots) if (s.want === b) held = true;
      if (held) continue;
      let free = null;
      for (let k = 0; k < slots.length && k < n; k++) {
        if (slots[k].want < 0) {
          free = slots[k];
          break;
        }
      }
      if (!free && slots.length < n) {
        free = makeSlot(beaconHz(list[b].name, b));
        slots.push(free);
      }
      if (!free) continue;
      free.want = b;
      free.retuneAt = now + (free.beacon < 0 ? 0 : 0.6);
    }
    for (let k = slots.length - 1; k >= 0; k--) {
      const s = slots[k];
      if (s.want < 0 && now - s.silentAt > SLOT_IDLE) dropSlot(s);
    }
    for (const s of slots) {
      let hum = 0;
      let song = 0;
      if (s.want >= 0 && s.beacon !== s.want && now >= s.retuneAt) {
        s.beacon = s.want;
        retune(s, beaconHz(list[s.beacon].name, s.beacon), now);
      }
      if (s.want >= 0 && s.beacon === s.want) {
        const b = list[s.beacon];
        const dx = b.x - lis.x;
        const dz = b.z - lis.z;
        const d = Math.hypot(dx, dz);
        if (b.lit) song = 0.18 * distGain(d, 120, 1.5);
        else if (d <= 120) hum = 0.06 * distGain(d, 25, 2);
        to(s.lp.frequency, airLowpass(d), now, 0.2);
        to(s.pan.pan, panOf(dx, dz, rx, rz), now, 0.1);
      }
      to(s.hum.gain, hum, now, 0.15);
      to(s.song.gain, song, now, 0.3);
      // Silent from 2 s after the last audible tick (the release has died away by then).
      if (hum > 0 || song > 0) s.silentAt = now + 2;
    }
  }

  return {
    kit,
    play,
    update,
    /** Creature rumble level 0..1 (feeds the music duck). */
    get rumbleLevel() {
      return rumbleLevel;
    },
    /** Audio-clock time until which the breach duck override holds. */
    get duckOverrideUntil() {
      return duckOverrideUntil;
    },
    get voiceCount() {
      return voices.length;
    },
    /** Live looping sources of the continuous layers, beacon voices and waking tone. */
    get loopCount() {
      let n = loops.length + (wakeVoice ? wakeVoice.srcs.length : 0);
      for (const s of slots) n += s.srcs.length;
      return n;
    },
    /** Live beacon voices. */
    get beaconSlots() {
      return slots.length;
    },
    /** @param {ReturnType<typeof audioBudget>} b */
    setBudget(b) {
      budget = b;
    },
    /** Surge state for the wake hiss (from `worm:surge:start/end`). @param {boolean} on */
    setSurge(on) {
      surging = on;
    },
    /**
     * Beacon waking tone, continuous while progress events arrive.
     * @param {number} hz @param {number} p 0..1
     */
    wake(hz, p) {
      const now = ac.currentTime;
      if (!wakeVoice) {
        const o = ac.createOscillator();
        o.frequency.value = hz;
        o.start(now);
        const bp = biquad(ac, 'bandpass', hz, 30);
        const g = sink(B.beacon);
        o.connect(g);
        const n = loopSource(kit, kit.pink, now);
        n.connect(bp).connect(gainNode(ac, 4)).connect(g);
        wakeVoice = { osc: o, bp, g, last: now, srcs: [o, n] };
      }
      const f = hz * (0.5 + 0.5 * clamp(p));
      to(wakeVoice.osc.frequency, f, now, 0.05);
      to(wakeVoice.bp.frequency, f, now, 0.05);
      to(wakeVoice.g.gain, 0.2 * clamp(p), now, 0.05);
      wakeVoice.last = now;
    },
    /**
     * Strike a newly lit beacon; every earlier one answers in lighting order. Beacons already
     * lit in the saved state but not heard this session (`prior`) join the answers first.
     * @param {number} hz @param {number[]} [prior] pitches of the other lit beacons
     */
    lit(hz, prior = []) {
      if (wakeVoice) to(wakeVoice.g.gain, 0, ac.currentTime, 0.1);
      mergeLit(prior);
      play('beaconStrike', { hz, answers: litOrder.filter((f) => f !== hz) });
      if (!litOrder.includes(hz)) litOrder.push(hz);
    },
    /**
     * Rebuild the answer order from saved state (Continue does not replay `beacon:lit`).
     * @param {number[]} lit pitches of every lit beacon, in saved or list order
     */
    syncLit(lit) {
      mergeLit(lit);
    },
    /** Forget the answer order (dev scenes restore their beacons; call `syncLit` after). */
    resetLit() {
      litOrder.length = 0;
    },
    /** Pitches the next strike will be answered by, in order. */
    get litOrder() {
      return litOrder.slice();
    },
    /** After `game:complete`: all seven beacon partials, non-positional, at −30 dB. */
    complete() {
      if (completeChord) return;
      completeChord = true;
      const now = ac.currentTime;
      const g = sink(B.beacon, dbToGain(-30) / 3);
      [4, 6, 9, 10, 11, 13, 14].forEach((n, i) => {
        const pg = sink(g);
        pg.gain.setValueAtTime(0, now + 1.1 * i);
        pg.gain.linearRampToValueAtTime(1, now + 1.1 * i + 3);
        osc('sine', P(n)).connect(pg);
        osc('sine', P(n) * Math.pow(2, 2 / 1200)).connect(pg);
      });
    },
    dispose() {
      for (const v of voices) v.kill();
      voices.length = 0;
      while (slots.length) dropSlot(slots[0]);
      if (wakeVoice) for (const x of wakeVoice.srcs) x.stop();
      wakeVoice = null;
      for (const s of loops) {
        s.stop();
        s.disconnect();
      }
      loops.length = 0;
    },
  };
}
