/**
 * Audio system (WP3): the WebAudio bus graph (limiter + soft clip, pause muffle, storm-darkened
 * and creature-ducked music, physical reverbs), autoplay unlock on the first gesture, the
 * event wiring for every sound, the generative score and the player's own track.
 *
 * Graph (spec 1.1):
 *   world, creature(air LP → pan), beacon → pauseLP → pauseGain → fxVol ┐
 *   ui ─────────────────────────────────────────────────────── fxVol ┤
 *   score(fade), user(fade) → musicBus → duck → stormLP → musicVol ───┼→ master → limiter → clip → out
 *   verbOpen, verbLong (wet only) ─────────────────────────────────────┘
 *
 * Dev check: with `?debug=1`, `ctx.debug.audioCheck()` renders every synth through an
 * `OfflineAudioContext` and shows peak / RMS per sound; `ctx.debug.audioMeter(true)` shows
 * live bus levels.
 * @module audio/audio
 */
import {
  createSynths,
  createKit,
  audioBudget,
  AUDIO_BUDGETS,
  biquad,
  gainNode,
  tanhCurve,
  sliderToGain,
  dbToGain,
  duckDb,
  smoothstep,
  clamp,
  panOf,
  beaconHz,
  BREACH_DUCK_DB,
  ONE_SHOTS,
  STEP_SURFACES,
  PEAK_TARGET_DB,
  PEAK_TOLERANCE_DB,
  P,
} from './synths.js';
import { createMusic, LAYERS } from './music.js';
import { createUserTrack, xfadeCurve } from './userTrack.js';

export { distGain, airLowpass, soundDelay, panOf, dbToGain, sliderToGain, duckDb } from './synths.js';

/** Crossfade length between the score and a user track, seconds. */
export const XFADE_TIME = 2.5;

/**
 * Master gain for a master-volume slider value: `0.8 · v²`.
 * @param {number} v 0..1
 * @returns {number}
 */
export const masterGain = (v) => 0.8 * sliderToGain(clamp(v));

/**
 * Build the bus graph on any (realtime or offline) context.
 * @param {BaseAudioContext} ac
 * @param {ReturnType<typeof createKit>} kit
 * @param {ReturnType<typeof audioBudget>} budget
 * @param {{master: number, music: number, sfx: number}} vol slider values 0..1
 */
export function buildGraph(ac, kit, budget, vol) {
  const g = (v = 1) => gainNode(ac, v);
  const master = g(masterGain(vol.master));
  const limiter = ac.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.25;
  const clip = ac.createWaveShaper();
  clip.curve = tanhCurve(1.5);
  clip.oversample = '2x';
  // The 2x oversampler's reconstruction filter overshoots by ~0.6 dB; trim to a −1 dBFS ceiling.
  const ceiling = g(dbToGain(-1));
  master.connect(limiter).connect(clip).connect(ceiling).connect(ac.destination);

  const fxVol = g(sliderToGain(vol.sfx));
  const musicVol = g(sliderToGain(vol.music));
  fxVol.connect(master);
  musicVol.connect(master);
  const pauseLP = biquad(ac, 'lowpass', 20000);
  const pauseGain = g(1);
  pauseLP.connect(pauseGain).connect(fxVol);
  const world = g();
  const beacon = g();
  world.connect(pauseLP);
  beacon.connect(pauseLP);
  const creature = g();
  const creatureLP = biquad(ac, 'lowpass', 18000);
  const creaturePan = ac.createStereoPanner();
  creature.connect(creatureLP).connect(creaturePan).connect(pauseLP);
  const ui = g();
  ui.connect(fxVol);

  const score = g();
  const user = g(0);
  const musicBus = g();
  const duck = g();
  const stormLP = biquad(ac, 'lowpass', 20000);
  score.connect(musicBus);
  user.connect(musicBus);
  musicBus.connect(duck).connect(stormLP).connect(musicVol);

  const sendOpen = g(sliderToGain(vol.sfx));
  const sendLong = g(sliderToGain(vol.sfx));
  const sendLongMusic = g(sliderToGain(vol.music));
  const dieOpen = g(0.22);
  const dieLong = g(0);
  pauseGain.connect(dieOpen).connect(sendOpen);
  pauseGain.connect(dieLong).connect(sendLong);

  /** @type {{open: {input: AudioNode, nodes: AudioNode[]}, long: {input: AudioNode, nodes: AudioNode[]}}|null} */
  let verbs = null;
  let verbIsConv = null;

  /** Reverbs: two convolvers, or two feedback delays on Low. */
  function makeVerb(kind, conv) {
    if (conv) {
      const c = ac.createConvolver();
      c.buffer = kit.impulse(kind);
      c.connect(master);
      return { input: c, nodes: [c] };
    }
    const input = g(1);
    const d = ac.createDelay(1);
    d.delayTime.value = kind === 'open' ? 0.21 : 0.47;
    const lp = biquad(ac, 'lowpass', 1500);
    const fb = g(kind === 'open' ? 0.25 : 0.2);
    input.connect(d).connect(lp).connect(fb).connect(d);
    lp.connect(master);
    return { input, nodes: [input, d, lp, fb] };
  }

  /** (Re)build the reverbs for a budget; a no-op when the kind is unchanged. */
  function installVerbs(b) {
    if (verbIsConv === b.convolver) return;
    if (verbs) {
      sendOpen.disconnect();
      sendLong.disconnect();
      sendLongMusic.disconnect();
      for (const n of [...verbs.open.nodes, ...verbs.long.nodes]) n.disconnect();
    }
    verbIsConv = b.convolver;
    verbs = { open: makeVerb('open', b.convolver), long: makeVerb('long', b.convolver) };
    sendOpen.connect(verbs.open.input);
    sendLong.connect(verbs.long.input);
    sendLongMusic.connect(verbs.long.input);
  }
  installVerbs(budget);

  return {
    master,
    limiter,
    clip,
    ceiling,
    fxVol,
    musicVol,
    pauseLP,
    pauseGain,
    world,
    beacon,
    creature,
    creatureLP,
    creaturePan,
    ui,
    score,
    user,
    musicBus,
    duck,
    stormLP,
    sendOpen,
    sendLong,
    sendLongMusic,
    dieOpen,
    dieLong,
    installVerbs,
  };
}

const UI_SOUNDS = { hover: 'uiHover', select: 'uiSelect', back: 'uiBack', slider: 'uiSlider', map: 'uiMap' };

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createAudioSystem(ctx) {
  const ev = ctx.events;
  const settings = ctx.settings;
  /** @type {AudioContext|null} */
  let ac = null;
  /** @type {ReturnType<typeof buildGraph>|null} */
  let G = null;
  let synths = createSynths(null);
  let music = createMusic(null);
  let budget = audioBudget(ctx.quality);
  let ready = false;
  let acc = 0;
  let slowAcc = 1;
  let rockiness = 0;
  let paused = false;
  let lastDuck = 0;
  let lastDuckTau = 0;
  let lastSlider = 0;
  /** Crossfade position: 0 = score, 1 = user track. */
  const xf = { from: 0, to: 0, t0: 0 };
  /** Last rein creak (audio time), so a creak plays at most once per 0.8 s. */
  let lastCreak = -9;
  /** @type {ReturnType<typeof createMeter>|null} */
  let meter = null;
  /** Dev only: every live source on the context. @type {ReturnType<typeof countSources>|null} */
  let sourceCounter = null;

  const musicSetting = () => (settings.get('musicSource') === 'original' ? 'original' : 'auto');

  const userTrack = createUserTrack(null, {
    toast: (text) => ev.emit('ui:toast', { text }),
    setting: musicSetting,
    onChange(on) {
      fadeTo(on ? 1 : 0);
      if (on) ev.emit('music:user', { name: userTrack.name });
      else ev.emit('music:original');
    },
  });
  userTrack.init();

  /** Current crossfade position (linear in time between `from` and `to`). */
  function xfPos() {
    if (!ac) return xf.to;
    const k = clamp((ac.currentTime - xf.t0) / XFADE_TIME);
    return xf.from + (xf.to - xf.from) * k;
  }

  /** Equal-power crossfade to `target` over 2.5 s (33-point curves). @param {0|1} target */
  function fadeTo(target) {
    if (!ac || !G) return;
    const from = xfPos();
    const now = ac.currentTime;
    xf.from = from;
    xf.to = target;
    xf.t0 = now + 0.01;
    const curves = [xfadeCurve(from, target, 0), xfadeCurve(from, target, 1)];
    [music.out.gain, G.user.gain].forEach((p, i) => {
      if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(now);
      else {
        p.cancelScheduledValues(now);
        p.setValueAtTime(curves[i][0], now);
      }
      p.setValueCurveAtTime(curves[i], now + 0.01, XFADE_TIME);
    });
    music.setActive(target === 0, XFADE_TIME + 0.1);
  }

  // ---- unlock -----------------------------------------------------------------------------

  /** Resume, quietly: a phone refuses it outside a gesture, and the next touch asks again. */
  function wake() {
    try {
      ac.resume()?.catch?.(() => {});
    } catch {
      /* the context is closed */
    }
  }

  function unlock() {
    if (ready) {
      if (ac && ac.state !== 'running' && !document.hidden) wake();
      return;
    }
    const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AC) return;
    ac = new AC({ latencyHint: 'interactive' });
    wake();
    if (ctx.debug) sourceCounter = countSources(ac);
    const blip = ac.createBufferSource();
    blip.buffer = ac.createBuffer(1, 1, ac.sampleRate);
    blip.connect(ac.destination);
    blip.start();
    const kit = createKit(ac);
    budget = audioBudget(ctx.quality);
    G = buildGraph(ac, kit, budget, {
      master: settings.get('masterVolume') ?? 0.8,
      music: settings.get('musicVolume') ?? 0.7,
      sfx: settings.get('sfxVolume') ?? 0.9,
    });
    const now = ac.currentTime;
    G.master.gain.setValueAtTime(0.0001, now);
    G.master.gain.linearRampToValueAtTime(masterGain(settings.get('masterVolume') ?? 0.8), now + 1.5);
    synths = createSynths(ac, { kit, budget, buses: G });
    music = createMusic(ac, { kit, budget, sendLong: G.sendLongMusic });
    music.out.connect(G.score);
    music.start();
    ready = true;
    syncBeacons();
    userTrack.onUnlock(ac, G.user);
    api.ac = ac;
    api.buses = G;
  }
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);
  // A finger counts as a gesture only when it lifts: sound made on the press can stay silent
  // until then. A mouse has unlocked on the press already.
  function unlockTouch(/** @type {any} */ e) {
    if (e.pointerType !== 'mouse') unlock();
  }
  window.addEventListener('pointerup', unlockTouch, true);
  window.addEventListener('touchend', unlockTouch, true);

  function onVisibility() {
    if (!ac) return;
    if (document.hidden) ac.suspend();
    else wake();
    userTrack.setHidden(document.hidden);
  }
  document.addEventListener('visibilitychange', onVisibility);

  // ---- settings and quality -----------------------------------------------------------------

  const offs = [
    settings.on('masterVolume', (v) => ready && G.master.gain.setTargetAtTime(masterGain(v), ac.currentTime, 0.05)),
    settings.on('musicVolume', (v) => {
      if (!ready) return;
      G.musicVol.gain.setTargetAtTime(sliderToGain(v), ac.currentTime, 0.05);
      G.sendLongMusic.gain.setTargetAtTime(sliderToGain(v), ac.currentTime, 0.05);
    }),
    settings.on('sfxVolume', (v) => {
      if (!ready) return;
      for (const n of [G.fxVol, G.sendOpen, G.sendLong]) n.gain.setTargetAtTime(sliderToGain(v), ac.currentTime, 0.05);
    }),
    settings.on('musicSource', () => userTrack.refresh()),
    ev.on('quality:change', () => {
      budget = audioBudget(ctx.quality);
      if (!ready) return;
      synths.setBudget(budget);
      music.setBudget(budget);
      G.installVerbs(budget);
    }),
  ];

  // ---- events → sounds --------------------------------------------------------------------

  const st = ctx.state;
  /** Distance and pan of the Waker from the listener. */
  function wormGeom() {
    const w = st.worm;
    if (!w.present || w.phase === 'ridden' || st.mode === 'riding') return { distance: 0, pan: 0 };
    const p = st.player.position;
    const dx = w.position.x - p.x;
    const dz = w.position.z - p.z;
    const e = ctx.camera.matrixWorld.elements;
    return { distance: Math.hypot(dx, dz), pan: panOf(dx, dz, e[0], e[2]) };
  }
  /** Pitch of a beacon by id. @param {string} id */
  function beaconPitch(id) {
    const list = st.objectives?.beacons ?? [];
    const i = list.findIndex((b) => b.id === id);
    return beaconHz(list[i]?.name, Math.max(0, i));
  }
  /**
   * Pitches of the lit beacons in state (list order: the save keeps no lighting order).
   * @param {string} [except] id to leave out
   */
  function litPitches(except) {
    const list = st.objectives?.beacons ?? [];
    const out = [];
    for (let i = 0; i < list.length; i++) if (list[i].lit && list[i].id !== except) out.push(beaconHz(list[i].name, i));
    return out;
  }
  /** Beacon audio from saved state: answer order, and the completion chord when all are lit. */
  function syncBeacons() {
    if (!ready) return;
    const list = st.objectives?.beacons ?? [];
    synths.syncLit(litPitches());
    if (list.length && list.every((b) => b.lit)) synths.complete();
  }
  const on = (name, fn) => offs.push(ev.on(name, (p) => ready && fn(p ?? {})));
  // The call is three stomps (v2-call-and-ride A.6): the third carries the call's sound (its
  // `ok` is the call's real result); `horn:sound` itself plays nothing any more.
  on('call:stomp', (p) => {
    if (p.ok === false) synths.play('stompFail');
    else if ((p.n ?? 1) >= 3) synths.play('stompCall', { rockiness });
    else synths.play('stomp');
  });

  on('ride:hooks:set', () => synths.play('hookSet'));
  on('ride:hooks:free', () => synths.play('hookFree'));
  on('ride:line:creak', (p) => {
    const now = ac?.currentTime ?? 0;
    if (now - lastCreak < 0.8) return;
    lastCreak = now;
    synths.play('lineCreak', { db: p.db ?? -30 });
  });
  on('worm:summoned', () => {
    const g = st.worm.present ? wormGeom() : { distance: 525, pan: (Math.random() * 2 - 1) * 0.5 };
    synths.play('reply', g);
  });
  on('worm:roar', () => synths.play('roar', wormGeom()));
  on('worm:breach:start', () => synths.play('roar', wormGeom()));
  on('worm:arrive', () => synths.play('exhale'));
  on('worm:leave', () => synths.play('dive'));
  on('worm:surge:start', () => {
    synths.setSurge(true);
    music.setSurge(true);
    synths.play('surge');
  });
  on('worm:surge:end', () => {
    synths.setSurge(false);
    music.setSurge(false);
  });
  on('worm:breach:land', (p) => synths.play('breach', { ...wormGeom(), intensity: p.intensity ?? 1 }));
  // Teeth meeting: the knock of the collision, at its quietest.
  on('worm:bite', () => synths.play('collide', { intensity: 0 }));
  on('worm:collide', (p) => synths.play('collide', { intensity: p.intensity ?? 1 }));
  on('player:step', (p) => synths.play('step', { surface: p.surface ?? st.player.surface, sprint: !!p.sprint, weight: p.weight, drag: p.drag }));
  on('player:jump', () => synths.play('jump'));
  on('player:land', (p) => synths.play('land', { surface: st.player.surface, speed: p.speed ?? 0 }));
  on('ride:mount:start', () => synths.play('tether'));
  on('ride:mount:done', () => synths.play('mountDone'));
  on('ride:dismount', () => synths.play('dismount'));
  on('beacon:wake:progress', (p) => synths.wake(beaconPitch(p.id), p.p ?? 0));
  on('beacon:lit', (p) => {
    synths.lit(beaconPitch(p.id), litPitches(p.id));
    music.muteLead(6);
  });
  on('game:start', () => syncBeacons());
  on('save:loaded', () => syncBeacons());
  on('bloom:collect', () => synths.play('bloom'));
  on('ui:toast', () => synths.play('toast'));
  on('region:enter', () => synths.play('toast'));
  // The chart's paper sound (map.js emits map:open / map:close).
  on('map:open', () => synths.play(UI_SOUNDS.map));
  on('map:close', () => synths.play(UI_SOUNDS.map));
  on('game:complete', () => {
    synths.complete();
    music.finale();
  });

  // ---- per frame ------------------------------------------------------------------------

  /** 30 Hz: pause muffle, storm darkening, duck, diegetic reverb sends. */
  function refresh(now) {
    const mode = st.mode;
    const p = mode === 'paused' || mode === 'map';
    if (p !== paused) {
      paused = p;
      G.pauseLP.frequency.setTargetAtTime(Math.min(p ? 700 : 20000, ac.sampleRate / 2), now, 0.12);
      G.pauseGain.gain.setTargetAtTime(p ? dbToGain(-8) : 1, now, 0.12);
    }
    const storm = clamp(ctx.world.storm ?? 0);
    G.stormLP.frequency.setTargetAtTime(Math.min(20000 * Math.pow(2, -4 * storm), ac.sampleRate / 2), now, 0.8);
    let db = duckDb(synths.rumbleLevel, storm, userTrack.playing);
    if (now < synths.duckOverrideUntil) db = userTrack.playing ? BREACH_DUCK_DB / 2 : BREACH_DUCK_DB;
    const tau = db < lastDuck ? 0.15 : 0.6;
    if (Math.abs(db - lastDuck) > 0.05 || tau !== lastDuckTau) {
      G.duck.gain.setTargetAtTime(dbToGain(db), now, tau);
      lastDuck = db;
      lastDuckTau = tau;
    }
  }

  const api = {
    /** @type {AudioContext|null} */
    ac: null,
    /** @type {ReturnType<typeof buildGraph>|null} */
    buses: null,
    /** True once the first gesture has created and started the audio graph. */
    get ready() {
      return ready;
    },
    userTrack,
    /** The score controller (null-object until unlock). */
    get music() {
      return music;
    },
    /** Credit line while a user track plays (pause menu, HUD), else null. */
    get credit() {
      return userTrack.credit;
    },
    /**
     * Play a named one-shot (see `ONE_SHOTS` in synths.js).
     * @param {string} name @param {object} [opts]
     */
    play(name, opts) {
      if (!ready) return null;
      return synths.play(name, opts);
    },
    /**
     * UI tick for menus/HUD: 'hover' | 'select' | 'back' | 'slider' | 'map'.
     * @param {string} name
     */
    ui(name) {
      if (!ready) return;
      if (name === 'slider') {
        if (ac.currentTime - lastSlider < 1 / 12) return;
        lastSlider = ac.currentTime;
      }
      const n = UI_SOUNDS[name];
      if (n) synths.play(n);
    },
    /** "Use my own music…" (call from a click). */
    pickUserTrack: () => userTrack.pickFile(),
    /** "Remove my music". */
    removeUserTrack: () => userTrack.remove(),
    /** @param {number} dt */
    update(dt) {
      // Dev scenes hold a full storm; weather.js rewrites world.storm from its scheduler
      // every frame (before audio runs), so the hold is reapplied here.
      if (heldStorm >= 0) ctx.world.storm = heldStorm;
      if (!ready) return;
      synths.update(dt, ctx);
      music.update(dt, ctx);
      acc += dt;
      if (acc < 1 / 30) return;
      acc = 0;
      const now = ac.currentTime;
      refresh(now);
      slowAcc += 1 / 30;
      if (slowAcc >= 0.2) {
        slowAcc = 0;
        const pos = st.mode === 'riding' ? st.worm.saddle : st.player.position;
        rockiness = 1 - smoothstep(30, 200, ctx.world.rockDistance(pos.x, pos.z));
        G.dieLong.gain.setTargetAtTime(0.35 * rockiness, now, 0.5);
        G.dieOpen.gain.setTargetAtTime(0.22 * (1 - rockiness), now, 0.5);
      }
      if (meter) meter.update();
    },
    dispose() {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
      window.removeEventListener('pointerup', unlockTouch, true);
      window.removeEventListener('touchend', unlockTouch, true);
      document.removeEventListener('visibilitychange', onVisibility);
      for (const off of offs) off();
      synths.dispose();
      music.dispose();
      userTrack.dispose();
      meter?.dispose();
      if (ac) ac.close();
    },
  };

  if (ctx.debug) {
    ctx.debug.audioCheck = () =>
      runAudioCheck().catch((e) => {
        panel('audio-check').textContent = `audio check failed: ${e?.message ?? e}`;
        throw e;
      });
    ctx.debug.audioMeter = (show = true) => {
      if (!ready) unlock();
      meter?.dispose();
      meter = show && ready ? createMeter(ac, G, () => synths, () => music, sourceCounter, ctx, () => budget) : null;
    };
    ctx.debug.audioScene = (name) => audioScene(name);
  }

  // ---- dev scenes for the shot views ------------------------------------------------------

  /** @type {(() => void)|null} */
  let sceneRestore = null;
  /** Storm level a dev scene holds (-1: none). */
  let heldStorm = -1;

  /** Switch the audio budget (dev scenes). @param {ReturnType<typeof audioBudget>} b */
  function useBudget(b) {
    budget = b;
    if (!ready) return;
    synths.setBudget(b);
    music.setBudget(b);
    G.installVerbs(b);
  }

  /**
   * Put the game into a state that exercises the audio (shot views). Self-contained: it
   * snapshots what it changes and restores it on the next `player:teleport` (the harness
   * teleports at the start of every view), or when another scene starts.
   * @param {'check'|'storm'|'waker'|'surge'|'beacon'} name
   */
  function audioScene(name) {
    if (!ready) unlock();
    sceneRestore?.();
    const w = st.worm;
    const beacons = st.objectives?.beacons ?? [];
    const snap = {
      storm: ctx.world.storm ?? 0,
      mode: st.mode,
      worm: { present: w.present, phase: w.phase, speed: w.speed, emergence: w.emergence, heading: w.heading },
      wormPos: w.position.clone(),
      saddle: w.saddle?.clone(),
      beacons: beacons.map((b) => ({ lit: b.lit, known: b.known })),
    };
    const timers = [];
    const later = (ms, fn) => timers.push(setTimeout(fn, ms));
    let offTeleport = () => {};
    sceneRestore = () => {
      sceneRestore = null;
      offTeleport();
      for (const t of timers) clearTimeout(t);
      heldStorm = -1;
      ctx.world.storm = snap.storm;
      if (st.mode === 'riding' && snap.mode !== 'riding') ev.emit('worm:surge:end');
      st.mode = snap.mode === 'title' ? 'foot' : snap.mode;
      Object.assign(w, snap.worm);
      w.position.copy(snap.wormPos);
      if (snap.saddle) w.saddle.copy(snap.saddle);
      beacons.forEach((b, i) => Object.assign(b, snap.beacons[i]));
      if (ready) {
        synths.setSurge(false);
        music.setSurge(false);
        synths.resetLit();
        syncBeacons();
        useBudget(audioBudget(ctx.quality));
      }
      meter?.dispose();
      meter = null;
      document.getElementById('audio-check')?.remove();
    };
    // Live scenes run the High audio budget whatever preset the renderer is on, so the source
    // count is measured against the spec's worst case; only audio's own budget changes.
    if (name !== 'check') useBudget(AUDIO_BUDGETS.high);
    const meterOn = () => ctx.debug.audioMeter(true);
    const p = st.player.position;
    if (name === 'check') {
      ctx.debug.audioCheck();
    } else if (name === 'storm') {
      // A held full storm (the debug storm would keep ramping after the view).
      ctx.world.storm = heldStorm = 1;
      meterOn();
    } else if (name === 'waker') {
      Object.assign(w, { present: true, phase: 'approach', speed: 24, emergence: 1 });
      w.position.set(p.x + 80, p.y, p.z);
      ev.emit('worm:roar');
      ev.emit('player:step', { surface: 'sand' });
      meterOn();
    } else if (name === 'surge') {
      ctx.world.storm = heldStorm = 1;
      Object.assign(w, { present: true, phase: 'ridden', speed: 52, emergence: 1 });
      w.position.copy(p);
      w.saddle.copy(p);
      st.mode = 'riding';
      ev.emit('worm:surge:start');
      later(1200, () => ev.emit('call:stomp', { n: 3, ok: true }));
      later(2200, () => ev.emit('worm:breach:land', { intensity: 1 }));
      meterOn();
    } else if (name === 'beacon') {
      const [a, , b] = beacons;
      if (a && b) {
        ctx.debug.teleport(b.x + 35, b.z);
        b.known = true;
        // Beacon a is lit in saved state only (as after Continue: no `beacon:lit` replay).
        a.lit = true;
        later(2500, () => {
          b.lit = true;
          ev.emit('beacon:lit', { id: b.id, litCount: 2, total: beacons.length });
        });
      }
      meterOn();
    }
    offTeleport = ev.on('player:teleport', () => sceneRestore?.());
  }
  return api;
}

/**
 * Dev only: count every source started on `ac` until it ends (the meter's true source count).
 * Wraps `AudioScheduledSourceNode.prototype.start` for this context.
 * @param {BaseAudioContext} ac
 */
function countSources(ac) {
  const c = { live: 0, peak: 0 };
  // AudioBufferSourceNode declares its own start(); wrap every prototype that owns one.
  for (const k of ['AudioScheduledSourceNode', 'AudioBufferSourceNode', 'OscillatorNode', 'ConstantSourceNode']) {
    const proto = globalThis[k]?.prototype;
    if (!proto || !Object.prototype.hasOwnProperty.call(proto, 'start')) continue;
    const start = proto.start;
    proto.start = function (...args) {
      const r = start.apply(this, args);
      if (this.context === ac) {
        c.live++;
        if (c.live > c.peak) c.peak = c.live;
        this.addEventListener('ended', () => c.live--, { once: true });
      }
      return r;
    };
  }
  return c;
}

// ---------------------------------------------------------------------------------------------
// Dev tools (only reached through ctx.debug)
// ---------------------------------------------------------------------------------------------

/** @param {number} v @returns {string} */
const dbStr = (v) => (v > 1e-7 ? (20 * Math.log10(v)).toFixed(1) : '-inf');

/** Overlay panel used by the dev tools. @param {string} id */
function panel(id) {
  document.getElementById(id)?.remove();
  const el = document.createElement('pre');
  el.id = id;
  Object.assign(el.style, {
    position: 'fixed',
    [id === 'audio-meter' ? 'left' : 'right']: '12px',
    top: '12px',
    margin: '0',
    padding: '10px 12px',
    font: '12px/1.35 ui-monospace, Consolas, monospace',
    color: '#f4ead8',
    background: 'rgba(16, 12, 9, 0.82)',
    borderRadius: '6px',
    zIndex: '60',
    whiteSpace: 'pre',
    pointerEvents: 'none',
  });
  document.body.appendChild(el);
  return el;
}

/** Name of an audio budget. @param {object} [b] */
const budgetName = (b) => Object.keys(AUDIO_BUDGETS).find((k) => AUDIO_BUDGETS[k] === b) ?? '?';

/** Live per-bus level meter (RMS / peak over the last analysis window). */
function createMeter(ac, G, getSynths, getMusic, counter, ctx, getBudget) {
  if (counter) counter.peak = counter.live;
  const el = panel('audio-meter');
  const taps = ['world', 'creature', 'beacon', 'ui', 'score', 'user', 'ceiling'].map((k) => {
    const a = ac.createAnalyser();
    a.fftSize = 2048;
    G[k].connect(a);
    return { k, a, buf: new Float32Array(a.fftSize) };
  });
  let t = 0;
  /** Peak live sources per audio-clock second; the meter shows the last 4 s. */
  const peaks = [];
  let sec = Math.floor(ac.currentTime);
  return {
    update() {
      if ((t = (t + 1) % 3)) return;
      const sy = getSynths();
      const mu = getMusic();
      let live = `sources ${sy.loopCount + mu.sourceCount} persistent`;
      if (counter) {
        const s2 = Math.floor(ac.currentTime);
        if (s2 !== sec) {
          sec = s2;
          peaks.push(counter.peak);
          if (peaks.length > 3) peaks.shift();
          counter.peak = counter.live;
        }
        live = `sources ${counter.live} live (peak ${Math.max(counter.peak, ...peaks)} in 4 s, budget 60)`;
      }
      let s = `audio  ${ac.state}  t=${ac.currentTime.toFixed(1)}s  quality ${ctx?.quality?.preset ?? '?'}  audio budget ${budgetName(getBudget?.())}  score ${mu.level}\n`;
      s += `voices ${sy.voiceCount}  ${live}  persistent ${sy.loopCount + mu.sourceCount}  beacon voices ${sy.beaconSlots}  lit order ${sy.litOrder?.length ?? 0}\n`;
      s += `duck ${dbStr(G.duck.gain.value)} dB  stormLP ${G.stormLP.frequency.value.toFixed(0)} Hz  rumble ${getSynths().rumbleLevel.toFixed(2)}\n`;
      for (const tap of taps) {
        tap.a.getFloatTimeDomainData(tap.buf);
        let pk = 0;
        let sum = 0;
        for (const x of tap.buf) {
          pk = Math.max(pk, Math.abs(x));
          sum += x * x;
        }
        const rms = Math.sqrt(sum / tap.buf.length);
        const bar = '#'.repeat(Math.max(0, Math.round((60 + 20 * Math.log10(rms + 1e-9)) / 2)));
        s += `${(tap.k === 'ceiling' ? 'master' : tap.k).padEnd(9)} rms ${dbStr(rms).padStart(6)}  pk ${dbStr(pk).padStart(6)}  ${bar}\n`;
      }
      el.textContent = s;
    },
    dispose() {
      for (const tap of taps) tap.a.disconnect();
      el.remove();
    },
  };
}

/** A fake game context for offline renders of the continuous layers. */
function fakeCtx(over) {
  const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
  const c = {
    camera: { matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } },
    world: {
      wind: { dir: { x: 1, y: 0 }, strength: 0.4 },
      storm: 0,
      time: { t: 0.5 },
      normalAt: (x, z, o) => ((o.x = 0), (o.y = 1), (o.z = 0), o),
    },
    state: {
      mode: 'foot',
      player: { position: v3(), velocity: v3(), surface: 'sand' },
      worm: { present: false, position: v3(300, 0, 0), heading: 0, speed: 0, phase: 'none', saddle: v3(), emergence: 1 },
      objectives: { beacons: [] },
    },
  };
  over(c);
  return c;
}

/**
 * Measure a rendered buffer between `from` and the end (seconds).
 * @param {AudioBuffer} buf @param {number} from
 */
function measure(buf, from = 0, to = Infinity) {
  let pk = 0;
  let sum = 0;
  let n = 0;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    const end = Math.min(d.length, Math.floor(to * buf.sampleRate));
    for (let i = Math.floor(from * buf.sampleRate); i < end; i++) {
      const x = d[i];
      if (!Number.isFinite(x)) return { peak: Infinity, rms: Infinity };
      const a = Math.abs(x);
      if (a > pk) pk = a;
      sum += x * x;
      n++;
    }
  }
  return { peak: pk, rms: Math.sqrt(sum / Math.max(1, n)) };
}

/**
 * Loudest short-term (50 ms window, channel-summed) RMS of a buffer from `from` on.
 * @param {AudioBuffer} buf @param {number} from
 */
function shortTermMax(buf, from = 0) {
  const w = Math.round(0.05 * buf.sampleRate);
  const chs = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  let best = 0;
  for (let i0 = Math.floor(from * buf.sampleRate); i0 + w <= buf.length; i0 += w >> 1) {
    let s = 0;
    for (const d of chs) for (let i = i0; i < i0 + w; i++) s += d[i] * d[i];
    best = Math.max(best, Math.sqrt(s / (w * chs.length)));
  }
  return best;
}

/**
 * Render every synth, layer state and score level offline; report peak / RMS (dBFS at the
 * bus input) and flag silence or overs. The full-mix case runs through the real master
 * chain and must stay at or below 0 dBFS.
 * @returns {Promise<Array<{name: string, peak: number, rms: number, flag: string}>>}
 */
export async function runAudioCheck() {
  const el = panel('audio-check');
  el.textContent = 'audio check: rendering…';
  const t0 = performance.now();
  const SR = 44100;
  const budget = audioBudget({ preset: 'high' });
  const results = [];

  /** @param {string} name @param {number} dur @param {(oc: OfflineAudioContext, kit: any, buses: any) => void} setup @param {number} [from] @param {boolean} [mix] */
  async function render(name, dur, setup, from = 0, mix = false) {
    const oc = new OfflineAudioContext(2, Math.ceil(dur * SR), SR);
    const kit = createKit(oc, 0xc0ffee);
    let buses;
    if (mix) buses = buildGraph(oc, kit, budget, { master: 1, music: 1, sfx: 1 });
    else {
      const sum = gainNode(oc, 1);
      sum.connect(oc.destination);
      const wet = gainNode(oc, 0);
      buses = { world: sum, creature: sum, beacon: sum, ui: sum, sendOpen: wet, sendLong: wet, score: sum, sendLongMusic: wet };
    }
    setup(oc, kit, buses);
    const m = measure(await oc.startRendering(), from);
    let flag = !(m.peak < Infinity) ? 'NaN' : m.peak < 1e-4 ? 'SILENT' : m.peak > 1.0001 ? (mix ? 'CLIP' : 'OVER') : 'ok';
    const target = PEAK_TARGET_DB[name];
    let note = '';
    if (flag === 'ok' && target !== undefined) {
      const off = 20 * Math.log10(m.peak) - target;
      note = `target ${target} (${off >= 0 ? '+' : ''}${off.toFixed(1)})`;
      if (off > PEAK_TOLERANCE_DB) flag = 'HOT';
      else if (off < -PEAK_TOLERANCE_DB) flag = 'LOW';
    }
    results.push({ name, peak: m.peak, rms: m.rms, flag, note });
    el.textContent = `audio check: rendering… ${results.length} done`;
  }

  const shotDur = { stompCall: 1.5, reply: 5, roar: 4.5, breach: 4, beaconStrike: 4, dive: 3, exhale: 2.2, tether: 2.2 };
  for (const name of ONE_SHOTS) {
    const variants = name === 'step' ? STEP_SURFACES : [null];
    for (const surface of variants) {
      await render(surface ? `step:${surface}` : name, shotDur[name] ?? 1.5, (oc, kit, buses) => {
        const s = createSynths(oc, { kit, budget, buses });
        s.play(name, { at: 0.05, surface, distance: 0, intensity: 1, speed: 8, hz: P(4), answers: [P(6), P(9), P(10)] });
      });
    }
  }

  const layerStates = {
    'layers:calm': (c) => (c.world.wind.strength = 0.25),
    'layers:gale': (c) => (c.world.wind.strength = 0.95),
    'layers:storm': (c) => ((c.world.storm = 1), (c.world.wind.strength = 1)),
    'layers:waker-300m': (c) => Object.assign(c.state.worm, { present: true, phase: 'approach', speed: 20 }),
    'layers:waker-60m': (c) => Object.assign(c.state.worm, { present: true, phase: 'circle', speed: 25, position: { x: 60, y: 0, z: 0 } }),
    'layers:ride-surge': (c) => {
      c.state.mode = 'riding';
      Object.assign(c.state.worm, { present: true, phase: 'ridden', speed: 52, position: { x: 0, y: 0, z: 0 } });
    },
    'layers:beacon-lit-40m': (c) => (c.state.objectives.beacons = [{ id: 'b', name: 'Salt Bell', x: 40, z: 0, lit: true }]),
  };
  for (const [name, set] of Object.entries(layerStates)) {
    await render(
      name,
      3,
      (oc, kit, buses) => {
        const s = createSynths(oc, { kit, budget, buses });
        const c = fakeCtx(set);
        if (name === 'layers:ride-surge') s.setSurge(true);
        s.update(1, c);
      },
      1.5,
    );
  }

  for (const level of Object.keys(LAYERS)) {
    await render(
      `score:${level}`,
      16,
      (oc, kit, buses) => {
        const m = createMusic(oc, { kit, budget, sendLong: buses.sendLongMusic });
        m.out.connect(buses.score);
        m.forceLevel = level;
        m.start();
        m.update(0.01, fakeCtx(() => {}));
        m.advance(0, 16);
      },
      6,
    );
  }

  await render(
    'MIX: surge+storm+breach+stomp+score',
    6,
    (oc, kit, G) => {
      const s = createSynths(oc, { kit, budget, buses: G });
      const c = fakeCtx((x) => {
        x.state.mode = 'riding';
        x.world.storm = 1;
        x.world.wind.strength = 1;
        Object.assign(x.state.worm, { present: true, phase: 'ridden', speed: 52, position: { x: 0, y: 0, z: 0 } });
      });
      s.setSurge(true);
      s.update(1, c);
      s.play('breach', { at: 1, distance: 0, intensity: 1 });
      s.play('stompCall', { at: 0.5 });
      s.play('roar', { at: 1.2, distance: 0 });
      const m = createMusic(oc, { kit, budget, sendLong: G.sendLongMusic });
      m.out.connect(G.score);
      m.forceLevel = 'surge';
      m.start();
      m.update(0.01, c);
      m.advance(0, 6);
    },
    0,
    true,
  );

  // Finale: the theme must be heard at both statements (+8 s and +38 s), whatever the lead
  // group does. Stepped updates (every 0.25 s) drive the real layer logic; only the finale
  // theme's own destination is rendered.
  {
    const SRf = 22050;
    const dur = 56;
    const oc = new OfflineAudioContext(2, dur * SRf, SRf);
    const kit = createKit(oc, 0xc0ffee);
    const m = createMusic(oc, { kit, budget, sendLong: gainNode(oc, 0) });
    m.taps.finLead.connect(oc.destination);
    m.start();
    const c = fakeCtx(() => {});
    const dt = 0.25;
    for (let k = 1; k * dt < dur - 0.5; k++) {
      const t = k * dt;
      oc.suspend(t).then(() => {
        if (t === 2) m.finale();
        m.update(dt, c);
        oc.resume();
      });
    }
    const buf = await oc.startRendering();
    const fs = m.finaleAt ?? 2;
    for (const [label, a] of [['+10 s', 9], ['+40 s', 39]]) {
      const r = measure(buf, fs + a, fs + a + 5);
      const db = 20 * Math.log10(r.rms + 1e-12);
      results.push({ name: `score:finale theme ${label}`, peak: r.peak, rms: r.rms, flag: db < -40 ? 'LOW' : 'ok', note: 'rms ≥ −40' });
    }
  }

  // Footsteps over the on-foot bed (calm wind + foot score) at the default volumes, in the
  // 1–4 kHz band where steps are heard: loudest 50 ms of the steps vs loudest of the bed.
  /** @param {{steps?: string, wind?: boolean, score?: boolean}} what */
  const renderBand = async (what) => {
    const oc = new OfflineAudioContext(2, 15 * 22050, 22050);
    const kit = createKit(oc, 0xc0ffee);
    const Gm = buildGraph(oc, kit, budget, { master: 0.8, music: 0.7, sfx: 0.9 });
    Gm.ceiling.disconnect();
    Gm.ceiling.connect(biquad(oc, 'highpass', 1000, 0.7)).connect(biquad(oc, 'lowpass', 4000, 0.7)).connect(oc.destination);
    const s = createSynths(oc, { kit, budget, buses: Gm });
    const c = fakeCtx((x) => (x.world.wind.strength = 0.25));
    if (what.steps) for (let i = 0; i < 14; i++) s.play('step', { at: 6.2 + i * 0.55, surface: what.steps });
    if (what.wind) s.update(1, c);
    if (what.score) {
      const m = createMusic(oc, { kit, budget, sendLong: Gm.sendLongMusic });
      m.out.connect(Gm.score);
      m.forceLevel = 'foot';
      m.start();
      m.update(0.01, c);
      m.advance(0, 15);
    }
    return shortTermMax(await oc.startRendering(), 6);
  };
  const bedWind = await renderBand({ wind: true });
  const bedScore = await renderBand({ score: true });
  const bed = await renderBand({ wind: true, score: true });
  for (const surface of ['sand', 'rock']) {
    const stp = await renderBand({ steps: surface });
    const margin = 20 * Math.log10(stp / bed);
    results.push({
      name: `MIX step:${surface} over calm+foot`,
      peak: stp,
      rms: bed,
      flag: margin < 6 ? 'LOW' : 'ok',
      note: `1–4k 50ms: step ${dbStr(stp)} / bed ${dbStr(bed)} (wind ${dbStr(bedWind)}, score ${dbStr(bedScore)}) ${margin >= 0 ? '+' : ''}${margin.toFixed(1)} dB, need +6`,
    });
  }

  let txt = 'AUDIO CHECK (offline render, dBFS at bus input; MIX = after limiter; LOW/HOT = > 3 dB from the spec peak)\n';
  txt += `${'sound'.padEnd(36)}${'peak'.padStart(8)}${'rms'.padStart(8)}  ${'flag'.padEnd(6)} note\n`;
  for (const r of results) txt += `${r.name.padEnd(36)}${dbStr(r.peak).padStart(8)}${dbStr(r.rms).padStart(8)}  ${r.flag.padEnd(6)} ${r.note ?? ''}\n`;
  const bad = results.filter((r) => r.flag !== 'ok').length;
  txt += `\n${results.length} renders, ${bad} flagged, ${((performance.now() - t0) / 1000).toFixed(1)} s`;
  el.textContent = txt;
  /** @type {any} */ (window).__audioCheck = results;
  return results;
}
