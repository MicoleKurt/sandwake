# WP3 spec — audio, score, HUD, menus, tutorial, saving

Scope and ownership (PLAN 7): `src/audio/*`, `src/ui/hud.js`, `src/ui/menus.js`, `src/ui/styles.css`,
`src/game/tutorial.js`, `src/core/save.js`, `index.html`, `README.md`, `LICENSE`, `public/music/README.md`.
Nothing else is edited. Never add, move or commit any other file under `public/music/`.

## 0. Ground rules

- **Keep WP0's stub exports verbatim** (names, signatures, wiring in `main.js`). Add exports, never rename.
  `menus.js` and `save.js` are not in the system order (PLAN 6.1): if `main.js` does not create them,
  `createHudSystem` creates `createMenus(ctx)`, and `createMenus` creates `createSave(ctx)` and stores it
  on `ctx.systems.save`.
- **Pure logic is importable in Node.** No module touches `window`, `document`, `AudioContext`,
  `localStorage` or `indexedDB` at import time; only inside factories. Every formula in this spec marked
  *(pure)* is a named export so Vitest can test it.
- **Never write `param.value =` in an update loop.** Continuous params use
  `setTargetAtTime(v, ac.currentTime, tau)`; one-shots use scheduled ramps. Exponential ramps end at
  `0.0001`, never 0.
- **Contract additions requested** (each has a fallback so WP3 works without it; add to PLAN 6 when merged):

| Addition | Used for | Fallback if absent |
|---|---|---|
| event `ui:photo {on}` | photo mode (H) so camera/post can react | HUD still hides itself |
| event `save:loaded {data}` | beacons/map resync after Continue without replaying `beacon:lit` | systems read `ctx.state` each frame |
| `ctx.world.north` `{x,z}` unit vector | compass and map agree | assume north = −Z, east = +X |
| `ctx.systems.map.getFog()` → `{w,h,bits:Uint8Array,version}`, `setFog(w,h,bits)` | fog persistence | save omits `fog` |
| `ctx.quality.name` (`'low'`…`'ultra'`) | audio budgets | `'medium'` |
| camera system no-ops while `state.mode === 'title'` | title vista | menus.js writes the camera last anyway |
| `vite.config.js` build guard deleting `dist/music/*` except `README.md` | a local build must never ship the player's mp3 | README warns: deploy only through CI |

## 1. Audio engine — `src/audio/audio.js`

### 1.1 Graph

```
one-shots/loops ─┬─ worldBus ──┐                       (wind, sand, steps, storm, tether)
                 ├─ creatureBus┼─ pauseLP ─ fxVol ─────┐
                 ├─ beaconBus ─┘   │sends              │
                 ├─ uiBus ───────────────── fxVol ─────┤
 scoreBus ─┐                                           ├─ master(0.8·volMaster²) ─ limiter ─ clip ─ out
 userBus ──┴─ musicBus ─ duck ─ stormLP ─ musicVol ────┤
 verbOpen, verbLong (convolvers, wet only) ────────────┘
```

- `limiter`: `DynamicsCompressorNode` threshold −6 dB, knee 0, ratio 20, attack 0.003 s, release 0.25 s.
  `clip`: `WaveShaperNode`, curve `tanh(1.5x)/tanh(1.5)`, 1024 points, `oversample '2x'` (catches inter-sample overs).
- Volume sliders are perceptual: *(pure)* `sliderToGain(v) = v*v` (50 % = −12 dB). Defaults master 0.8, music 0.7, effects 0.9.
- `pauseLP`: lowpass 20 kHz normally; in `paused` or `map` mode → 700 Hz and bus gain −8 dB (tau 0.12 s). Music is not filtered by pause.
- `stormLP`: lowpass on music, `20000 · 2^(−4·storm)` Hz (1.25 kHz at full storm), tau 0.8 s.
- **Reverb is physical, not a hall.** Open desert is nearly dry with discrete slapback off dune faces; rock nearby gives dense reflections. Two generated impulse responses (seeded, built once, stereo):
  - `verbOpen` (1.9 s): five 30 ms noise bursts at 0.21, 0.47, 0.83, 1.31, 1.90 s with gains −14, −19, −24, −29, −34 dB, each one-pole lowpassed at 2400, 1700, 1200, 850, 600 Hz, left/right offset ±7 ms; plus a diffuse floor at −36 dB with T60 1.4 s.
  - `verbLong` (2.6 s): 8 early taps between 20 and 90 ms (−6…−15 dB), then noise × `exp(−6.91·t/2.6)` with a lowpass falling 6 kHz → 900 Hz over the tail.
  - Diegetic sends: `c = 1 − smoothstep(30, 200, world.rockDistance(player))`; send to long = `0.35·c`, to open = `0.22·(1−c)`. Score lead and beacons send 0.35 to `verbLong` regardless.
  - Low preset: no convolvers; two feedback `DelayNode`s (0.21 s fb 0.25, 0.47 s fb 0.2, each through LP 1500 Hz).
- **Noise buffers** (built at `ac.sampleRate` from a seeded RNG, last 50 ms crossfaded into the first so loops are click-free): `Nw` white 2 s; `Np` pink 4 s (3-pole: `b0=.99765b0+.0990460w; b1=.963b1+.2965164w; b2=.57b2+1.0526913w; out=(b0+b1+b2+.1848w)·0.2`); `Nb` brown 4 s (`b=(b+.02w)/1.02; out=3.5b`). Every looping source starts at a random offset; stereo layers use two sources with different offsets.

### 1.2 Unlock, lifecycle, listener

- `createAudioSystem(ctx)` builds nothing until the first `pointerdown` or `keydown` (capture, on `window`). In that handler: `new AudioContext({latencyHint:'interactive'})`, `resume()`, play a 1-sample silent buffer (iOS), build graph, start continuous layers with a 1.5 s fade-in, call `userTrack.onUnlock()`. Before that, `update` and all event handlers return immediately. The title menu click is normally this gesture (PLAN 3.8).
- `visibilitychange` hidden → `ac.suspend()` and pause the user track element; visible → resume. On `ac.onstatechange` to `'interrupted'`/`'suspended'` while visible, resume on next gesture.
- Continuous params are refreshed at 30 Hz (accumulate `dt`, run when ≥ 1/30 s). Budget ≤ 0.3 ms per frame.
- **Perspective rule:** distances are measured from the *player* (`state.player.position`, or the saddle when riding); panning uses the *camera* right vector. No `PannerNode`/HRTF: each positional voice is `gain → lowpass → StereoPanner`, driven by these *(pure)* functions:

```js
export const distGain   = (d, ref, exp = 1.3) => 1 / (1 + Math.pow(Math.max(0, d) / ref, exp));
export const airLowpass = (d) => 18000 * Math.pow(2, -Math.min(d, 2000) / 420); // air absorption, ~660 Hz at 2 km
export const soundDelay = (d) => Math.min(d / 343, 2.5);                         // seconds, speed of sound
export const panOf = (dx, dz, rx, rz) => { const l = Math.hypot(dx, dz) || 1;   // d = source − listener, r = camera right
  return Math.max(-0.85, Math.min(0.85, 0.85 * (dx * rx + dz * rz) / l)); };
export const dbToGain = (db) => Math.pow(10, db / 20);
```

- Distant one-shots (breach, roar, reply call, beacon strike) are **delayed by `soundDelay(d)`**: a breach 500 m away is heard 1.46 s after it is seen.
- **Ducking (the "sidechain").** WebAudio has no sidechain input, so compute it: `duckDb = −6·rumbleLevel − 4·storm` clamped to −9 dB, where `rumbleLevel` is the creature bus gain we already compute (0..1). Attack tau 0.15 s, release tau 0.6 s on `duck.gain`. `worm:breach:land` forces −10 dB for 1.2 s. With a user track the same duck is halved.
- Voice cap with priorities (drop the oldest lowest-priority voice when full): grit 0, footstep 1, sand grain 1, tether 2, UI 3, beacon 3, creature 4, horn 5. Every one-shot stops its sources and disconnects in `onended`.
- Public surface: `ctx.systems.audio = { update, dispose, ready, ac, buses, play(name, opts), ui(name) }`. `ui(name)` is what menus/HUD call for ticks.

## 2. Sound recipes — `src/audio/synths.js`

Notation: `BP(f,Q)` `LP(f)` `HP(f)` `PK(f,Q,dB)` biquads; `sin/saw/tri(f)` oscillators; `→` series, `+` summed; envelope `A/D` in ms; `w` wind strength, `s` storm, `v` speed m/s, `vn = v/55`. Levels are dBFS at the bus input. All pitched material is tuned to the harmonic series of **D1 = 36.708 Hz** (`P(n) = 36.708·n`), the same series as the score and the beacons, so nothing in the world is out of tune with anything else.

### 2.1 Continuous layers (state-driven, started at unlock)

Airspeed couples wind and motion: `a = clamp(|playerVel − wind.dir·14·w| / 60, 0, 1)` (riding at surge is loud even in calm air).

| Layer | Chain | Level and modulation |
|---|---|---|
| Wind body | `Nb → LP(180, Q .7)` | gain `dbToGain(−30 + 16·max(w, a))`; no LFO, the body is steady |
| Wind whoosh (stereo pair, pan ±0.6) | `Np → BP(fc, .8)`, `fc = 300 + 900·w^1.5 + 500·a` | `−34 + 20·max(w,a)` dB; flutter: gain × (1 + 0.06·n(t)), `n` = `Nw → LP(7)` routed to the gain param (random, not a sine) |
| Wind whistle | `Np → BP(1150·k1, 14) + BP(1730·k2, 14)`; `k1,k2` drift ±12 % as random walks, new target every 2–5 s, tau 1.5 s | gain `0.2·max(0, w−0.55)²`; pan `−0.4·dot(wind.dir, camRight)` (upwind side) |
| Ear buffet | `Nb → LP(120)` amplitude-modulated by `Nw → LP(9)` depth 0.7 | gain `0.35·a²`; this is the "riding fast" cue |
| Saltation hiss (sand skittering) | `Nw → HP(5000) → BP(7500, .7)` × grain AM (`Nw → LP(35)`, depth 0.5) | on sand/salt only: `0.12·max(0, w−0.35)` ; ×0 on rock |
| Wake hiss (riding) | `Nw → HP(2500) → BP(6000, .6)` × grain AM as above | `0.22·vn^1.6·emergence`; surge: +3 dB and Q → 0.4 |
| Wake roar (moving sand mass) | `Np → BP(900, .5)` + `Nb → LP(260)` | `0.30·vn` and `0.25·vn`; both ×`emergence` |
| Slope slide (foot) | wake hiss chain at −12 dB | on while sliding (speed > 2 m/s on slope > 38°), gain ∝ slide speed/9 |
| Storm roar | `Nb → LP(400)` | `0.5·s^1.5` |
| Storm blast | `Nw → BP(3200, .5)` × AM `Nw → LP(12)` depth 0.6 | `0.25·s`; pan follows wind side |
| Storm howl | `Np → BP(f1, 20) + BP(f2, 20)`, `f1` 380–620 Hz and `f2` 560–900 Hz random walks (target every 3–6 s) | `0.10·s²` |
| Storm grit (grains on goggles) | one-shots: 1–2 ms `Nw → BP(5–8 kHz, 4)`, random pan ±0.7, −32…−26 dB | Poisson rate `gritRate·s²` per second (table 11), only when `s > 0.2` |
| Waker sub | `sin(f0) + sin(1.5·f0 + 0.7)` → `WaveShaper tanh(2.5x)` → `LP(140)`; `f0 = 36.708·(0.94 + 0.06·v/28)` (exactly D1 at cruise) | the shaper adds 2nd/3rd harmonics (73–110 Hz) so laptop speakers reproduce the weight; gain `distGain(d, 250, 1.2)·(0.25 + 0.75·vn)` |
| Waker grind | `Nb → LP(90 + 130·vn)` × AM `sin(rate)`, depth 0.35, `rate = clamp(v/1.78, 4, 24)` Hz (1.78 m = one body segment passing) | `distGain(d, 60)·(0.2 + 0.6·vn)` |
| Plate creak | one-shots: `Nw → BP(400–900, 6)`, 40–90 ms, A 3 ms, exponential decay | Poisson rate `creakRate·(0.3·vn + 2·abs(turnRate))`, `distGain(d, 40)`, pan by position |

- Creature bus: `LP(airLowpass(d))`, pan `panOf(...)`; when `phase === 'ridden'` use `d = 0`, pan 0, and add +2 dB. `rumbleLevel = clamp(sub gain + grind gain, 0, 1)` feeds the duck. Far away only the sub survives (ref 250 m vs 60 m): this is the "ETA shown subtly, rumble grows" of PLAN 3.4.
- `worm.present === false` → all creature layers fade to 0 with tau 1.5 s.

### 2.2 One-shots (event-driven)

| Event → sound | Recipe |
|---|---|
| `horn:start` → breath and charge | `Np → BP(1800, 1.5)` at −30 dB, A 250 ms; plus the horn voice below at −24 dB, cutoff held at 500 Hz, swelling linearly over the 1.8 s hold. `horn:cancel` → release 120 ms. |
| `horn:sound {ok:true}` → **horn call** (2.9 s + tail) | Source: two `saw` at `P(4)=146.83 Hz`, +0 and +4 cents, plus `tri` one octave down at −12 dB. Brass cue = brightness follows loudness: `→ LP(fc, Q 1.1)` with `fc = 400 + 2000·env`. Body: `→ PK(480, 3, +8) → PK(1250, 4, +6) → PK(2700, 5, +3)`. Pitch: starts −70 cents, reaches +12 cents at 120 ms, settles at 0 by 260 ms; at 1.15 s slurs up a fifth to `P(6)=220.25 Hz` over 140 ms and holds. Vibrato 5.2 Hz, depth 0 → ±9 cents from 0.6 s. Lip jitter: `Nw → LP(30)` into detune, ±4 cents. Breath: `Np → BP(1800, 1.5)` −24 dB, doubled during the first 150 ms. Amplitude `env`: A 90 ms to 1.0, dip to 0.8 at 1.1 s, 1.0 at 1.3 s, release from 2.3 s with tau 0.25 s. Peak −8 dB. Sends: `verbOpen` 0.6 (the five slapbacks are the long tail), `verbLong` `0.35·c`. |
| `horn:sound {ok:false}` → stifled note | same voice, 0.4 s, `fc` max 900 Hz, pitch wobble ±40 cents at 11 Hz, −16 dB, no slur |
| `worm:summoned {eta}` → distant reply | after `1.2 s + soundDelay(spawnDist)` (use 525 m if unknown): sub swell `sin(36.7→33 Hz)` 2.5 s at −20 dB + roar voice at −30 dB through `LP(500)`, panned toward the worm |
| `worm:roar`, and at `worm:breach:start` | two `saw` at `P(2)=73.4` and `P(3)=110.1 Hz`, both gliding −20 % over the note → `WaveShaper tanh(3x)` → parallel `BP(220,4) + BP(480,5) + BP(1100,6)`; `Np → BP(700, 1)` breath at −14 dB rel.; AM flutter `Nw → LP(18)` depth 0.25; A 250 ms, hold 1.2 s, release tau 0.5 s; sub `sin(55→30)` under it; `soundDelay` applied |
| `worm:arrive` → exhale | `Np → LP(sweep 1800→300 Hz in 1.6 s)` −18 dB, A 300 ms, D 1600 ms |
| `worm:leave` → dive | sub `sin(40→22 Hz)` 2.2 s + wake roar burst fading 2 s |
| `worm:surge:start` | `Np → BP(sweep 300→1800 Hz in 0.7 s, 1.2)` −16 dB + sub swell +4 dB for 0.8 s |
| `worm:breach:land {intensity i}` → **boom** | four layers after `soundDelay(d)`: (1) crack: 8 ms `Nw → HP(1000)` −6 dB; (2) sub drop: `sin`, 60 → 24 Hz exponential in 1.2 s, A 5 ms, decay tau 0.6 s, −4 dB; (3) thump: `Nb → LP(120)`, A 5 ms, decay tau 0.3 s, −6 dB; (4) sand fall: `Np → LP(fc)`, `fc` 400 → 5000 Hz in 0.25 s then → 600 Hz over 2.5 s, grain AM depth 0.5, −12 dB, decay tau 0.9 s. All ×`(0.5 + 0.5·i)`. |
| `worm:collide {intensity}` | thump layer (3) at −8 dB + three `BP(180/310/470, 12)` rung by a 3 ms noise impulse (rock knock), decay 0.35 s + creak burst of 6 grains |
| `player:step {surface, sprint}` | **sand**: `Nw → BP(1400, .7)` A 4/D 110, −20 dB; + `sin(70→45 Hz)` 60 ms −30 dB; + `Nw → HP(4000)` D 180, −34 dB. **rock**: 5 ms `Nw → BP(2800, 2)` −20 dB; + impulse → `BP(310, 12) + BP(520, 12)` D 50; + scuff `Nw → BP(3500, 1)` D 60 at −32 dB. **salt**: 3–5 micro-grains (6–12 ms `Nw → BP(3200–5500, 3)`) spread over 70 ms, −22 dB; + `sin(140 Hz)` 40 ms −30 dB. **water**: `Nw → LP(3000→500 Hz in 220 ms)` −20 dB; + 2–3 bubbles `sin(400→900 Hz)` 35 ms each at random offsets up to 180 ms. Per step randomise filter freq ±20 %, gain ±2 dB, decay ±25 %; alternate pan ∓0.08; sprint +3 dB and decay ×0.8. |
| `player:jump` / `player:land {speed}` | jump: cloth rustle `Np → BP(2200, .8)` 90 ms −30 dB. land: that surface's step ×(1 + speed/6) with the thud layer doubled, capped +9 dB |
| `ride:mount:start` → **tether whip** | whoosh `Np → BP(sweep 500→3500 Hz in 180 ms, 2.5)` A 30/D 180, −16 dB; crack at 180 ms: 3 ms `Nw → HP(2000)` −10 dB + `BP(1200, 8)` ring D 40; rope strain for the 1.6 s pull: `saw(90 Hz) → BP(600, 5)` × AM `Nw → LP(25)`, −28 dB |
| `ride:mount:done` | thud `sin(80→50 Hz)` 90 ms −16 dB + cloth rustle |
| `ride:dismount` | 0.5 s slide: sand step tail ×3 with `BP` sweep 1400→700 Hz |
| `beacon:wake:progress {id,p}` | continuous while events arrive: `sin(f·(0.5+0.5p))` + `Np → BP(same, 30)`, gain `0.2·p`; released (tau 0.3 s) if no event for 0.25 s |
| `beacon:lit {id}` | strike: FM bell, carrier `f`, modulator `1.41·f`, index 5 → 0 with tau 0.8 s, D 3 s, −10 dB; then every already-lit beacon note answers in lighting order, 0.18 s apart, −20 dB, D 1.5 s (the chord grows by one voice each time) |
| `bloom:collect` | 5 `sin` at random `P(16…28)`, 30 ms apart, A 2 ms, D 900 ms, −22 dB, sent 0.4 to `verbLong` |
| `ui:toast`, `region:enter` | `sin(P(8)) + sin(P(12))`, A 8 ms, D 600 ms, −26 dB |
| UI hover / select / back / slider / map | hover: 1.5 ms `Nw → BP(2200, 6)` D 25, −30 dB. select: impulse → `BP(620, 18) + BP(1480, 9)` D 70 + `sin(110)` 30 ms, −20 dB (a bone "tock", not a beep). back: same at 440/990 Hz. slider: hover tick, max 12 per second. map open/close: `Np → BP(3000, .7)` with three irregular amplitude lobes over 260 ms (paper). |

### 2.3 Beacon voices (`beaconBus`)

Each beacon is one partial of the D series; together they form the chord 4:6:9:10:11:13:14. Map by name, else by index:

| Beacon | Partial | Hz | Beacon | Partial | Hz |
|---|---|---|---|---|---|
| Low Hum | 4 | 146.83 | Ash Choir | 6 | 220.25 |
| Quiet Tooth | 9 | 330.37 | Narrow Voice | 13 | 477.20 |
| Salt Bell | 10 | 367.08 | Ember Reed | 14 | 513.91 |
| Rib Lantern | 11 | 403.79 | | | |

- Unlit hum: `sin(f/2) + sin(f/2 + 0.4)` (0.4 Hz beat), audible ≤ 120 m: `0.06·distGain(d, 25, 2)`.
- Lit song: 6 partials `sin(f·n·sqrt(1 + 0.0004·n²))`, amplitudes `1/n^1.2`, each with its own amplitude LFO (0.07–0.23 Hz, depth 0.5) so the tone shimmers; plus `Np → BP(f, 30)` at −18 dB rel. Gain `0.18·distGain(d, 120, 1.5)`, `LP(airLowpass(d))`, panned.
- Only the nearest `beaconVoices` (table 11) beacons within 700 m have live voices. After `game:complete` all seven play non-positionally at −30 dB under the score.

## 3. Original score — `src/audio/music.js`

An original piece built from the game's own acoustics, not modelled on any existing soundtrack. Do not add "desert film" tropes (no Phrygian-dominant wailing, no vocal ululation, no taiko hits).

- **Mode ("Waker mode")**: just-intonation overtone scale on D, the natural scale of the Caller's horn. Degrees 0..6 = ratios `[1, 9/8, 5/4, 11/8, 3/2, 13/8, 7/4]` *(pure `degreeHz(deg, rootHz)`; `deg` may exceed 6 for upper octaves)*. Degrees 3 and 5 (partials 11 and 13) sit between piano keys; that is the signature colour. Root registers: D2 73.42, D3 146.83, D4 293.66 Hz.
- **Metre and tempo**: 7/4 grouped 2+2+3 at a constant 56 BPM (quarter = 1.0714 s, bar = 7.5 s, 14 eighth-steps per bar). Tempo never changes; intensity changes density, so every transition is seamless.
- **Scheduler**: `update` schedules every event with start time < `ac.currentTime + 0.3` using a running `nextStepTime`. If the tab stalled and `nextStepTime < currentTime`, advance it to the next step boundary and drop the missed events (never burst). All randomness comes from `rng(seed ^ barIndex)` so a bar is reproducible in tests.

### 3.1 Instruments (all synthesised, all on `scoreBus`)

| Voice | Recipe |
|---|---|
| Drone | `sin(36.708)` −14 dB + two `saw(73.42)` at ±3 cents → `LP(fc, 1)`, `fc` random-walks 180–320 Hz (target every 20 s); + `tri(110.12)` fading between −40 and −20 dB over 20–40 s cycles |
| Air | `Np → BP(P(8), 40) + BP(P(12), 40) + BP(P(16), 40)` at −26 dB: pitched breath, like wind across a pipe; band gains drift independently |
| Frame drum | **D** (dum): `sin` 92 → 61 Hz in 60 ms, A 2 ms, decay tau 0.18 s, + 15 ms `Nw → LP(900)` hand slap at −10 dB rel. **t** (tek): `Nw → BP(1900, 4)` D 40 + `sin(320)` 30 ms. **k** (ka): tek at −8 dB, `BP(1400)`. Humanise: time ±12 ms, velocity ±15 %. Send 0.15 to `verbLong`. |
| Reed lead | `PeriodicWave` with harmonic amplitudes `[1, .08, .55, .05, .30, .04, .16, .03, .09]` (odd-dominant, reed-like) → `LP(900 + 1800·breath, 1.2)` → `PK(1100, 3, +5)`. Breath noise `Np → BP(2f, 2)` at −22 dB rel., leading each note by 30 ms. A 90 ms, release tau 0.15 s. Legato: glide 60–140 ms between notes of a phrase. Vibrato 4.8 Hz, ±14 cents, starts 0.5 s into a note and grows over 0.8 s. 25 % of notes get a 70 ms upper-neighbour grace note. Send 0.35. |
| Pluck (riding) | additive string: partials `n = 1..pluckPartials`, `f·n·sqrt(1 + 0.0006·n²)`, amplitude `sin(n·π·0.18)/n`, decay tau `1.1/n^0.9` s, A 2 ms; pitch D2/A2/C3/D3 = degrees 0, 4, 6, 7 of the D2 root |
| Shaker (surge) | 25 ms `Nw → HP(6000)`, −24 dB, accents +6 dB on group starts (16th steps 0, 8, 16) |
| Pad (surge, finale) | `sin` at partials 8, 9, 10, 12, 14, each with ±2 cent twin, A 3 s, −24 dB total |

### 3.2 Material

- **Theme** (the only fixed melody; `deg:eighths`): Call `0:4 4:2 6:6 4:2` then Answer `5:2 4:2 2:3 1:1 0:6`. Its first interval (D up to A) is the horn call, so the horn "quotes" the score.
- **Phrase generator** *(pure `genPhrase(rng, intensity)` → `{kind:'theme'|'free', notes:[{deg, dur}]}`)*; rules 4 and 5 are a repair pass applied to every phrase, theme variations included:
  1. 50 %: a variation of the theme's Call or Answer (pick one: transpose by ±1 or ±2 degrees, reverse the rhythm, or drop the first or last note). Else a free phrase:
  2. length 3–6 notes; first degree from `{0, 4, 6}` with weights 5:3:2;
  3. motion per note from `{−2, −1, +1, +2, +4}` degrees with weights 2:5:5:2:1; after a move of ≥ 3 degrees the next move is one step in the opposite direction; range clamped to degrees −3…9;
  4. degree 3 (the 11th partial) may only be approached by step and must move up to degree 4; a degree 3 that breaks this is replaced by degree 4;
  5. durations from `{1, 2, 3, 4}` eighths with weights 3:4:2:1; the final note is 6–8 eighths and must be degree 0, 4 or 7 (move the last note to the nearest of these);
  6. rests between phrases: `lerp(3, 0.5, intensity)` bars ± 50 %. Phrases start on a group start (step 0, 4 or 8).
- **Drum patterns** (14 steps, `.` = rest):

| Level | Pattern | Notes |
|---|---|---|
| foot | `D.......t.....` | played every second bar |
| approach | `DD............` | "heartbeat"; also on step 8 when the worm is within 250 m; velocity `1 − d/600` |
| riding | `D..tD.t.D.t.kt` | every bar; pluck plays degrees `0 . 4 . 0 . 6 . 0 . 4 . 7 .` on eighths at −18 dB |
| surge | `D.ktD.tkD.tDkt` | + shaker on all 28 sixteenths, + pad |

### 3.3 Intensity and transitions

*(pure)* `targetIntensity(s)`: title 0.10; foot 0.20; foot with worm `approach`/`circle` `0.20 + 0.25·(1 − clamp(d/600))`; mounting 0.50; riding `0.55 + 0.15·(v/28 clamped 0..1)`; surging or breach 0.90; finale 1.0. Smoothed with tau 2 s.

| Layer | title | foot | approach | riding | surge | storm (modifier) | finale |
|---|---|---|---|---|---|---|---|
| Drone | −20 dB | −20 | −18 | −18 | −16 | +3 dB, `fc` ×1.5 | −14 |
| Air | −26 | −28 | −28 | −30 | −30 | +6 dB, add `BP(P(11))` and `BP(P(13))` (tension) | −26 |
| Drum | off | foot | approach | riding | surge | off on foot; kept when riding | surge |
| Lead | theme every 30 s, D3 | D3 register | silent | D4 register | long notes only (dur ×2) | silent | theme |
| Pluck / shaker / pad | off | off | off | pluck | all | pluck kept when riding | all |

- Layer gains ramp with tau 2.5 s up, 5 s down. Pattern and register changes take effect at the next bar line. Night (`time.t` outside 0.23–0.77): lead one register lower, rests ×1.5, lead send 0.5.
- `beacon:lit`: lead is muted for 6 s so the beacon strike and answer (2.2) are heard alone.
- **Finale** (`game:complete`, 90 s, then back to state-driven): 0–8 s the seven beacon partials enter bottom-up, one every 1.1 s (pad timbre); 8 s drum `surge` pattern, theme Call+Answer in D4 doubled at D3; 38 s theme again one register up with shaker and pad; 68 s one last `D`, drums stop, partials 11 and 13 fade over 6 s leaving 4:6:9:10:14; 90 s release. If a user track is playing, the finale plays only the beacon chord on `beaconBus` and leaves the music alone.

## 4. Player-supplied track — `src/audio/userTrack.js`

- **Source priority** *(pure `chooseSource({setting, hasStored, hasProbe})`)*: `musicSource === 'original'` → score; else stored IndexedDB file → probe file → score. `musicSource` (`'auto'` default or `'original'`) is a setting.
- **Probe**: `const url = new URL('music/soundtrack.mp3', document.baseURI)` (relative, works under any Pages path). `fetch(url, {method:'HEAD', cache:'no-store'})`; accept only if `res.ok` **and** `content-type` does not start with `text/` (dev servers answer missing files with `index.html`). If HEAD is rejected (405), fall back to an `<audio preload="metadata">` and wait for `loadedmetadata` or `error` (5 s timeout). Never log an error for a missing file.
- **Playback**: `HTMLAudioElement` (streamed; never `decodeAudioData`, a long track would cost > 100 MB) with `loop = true` → `ac.createMediaElementSource(el)` → `userBus`. `play()` is called from the unlock gesture. Stored files play from `URL.createObjectURL(blob)`; revoke the old URL when replaced.
- **File picker** ("Use my own music…"): hidden `<input type="file" accept="audio/*,.mp3,.ogg,.m4a,.wav,.flac">`. Reject if `!file.type.startsWith('audio/')` and `el.canPlayType(file.type) === ''`; warn by toast above 150 MB but allow.
- **IndexedDB**: database `sandwake`, version 1, object store `userTrack`, single key `'current'`, value `{ blob, name, type, size, savedAt }`. All calls wrapped; if IndexedDB is unavailable (private mode) the file plays for this session only and a toast says so. "Remove my music" deletes the record.
- **Crossfade** with the score, equal power over 2.5 s *(pure `xfade(x)` → `[cos(x·π/2), sin(x·π/2)]`)*, applied with `setValueCurveAtTime` (33 points). When the score reaches 0 its scheduler stops (no CPU); when toggled back it restarts on a bar line and fades in. Beacons, SFX and the finale chord are unaffected.
- **Credit line**, exact text: `Music: <file name> — supplied by the player. © its respective owners. Not distributed with Sandwake.` *(pure `creditLine(name)`; trims, strips control characters, truncates the name to 60 characters with `…`)*. Set with `textContent` only. Shown in `#hud-credit` for 6 s after the track starts and permanently in the pause menu. Name is the picked file's name or `soundtrack.mp3`.
- **Toggle**: pause menu row "Music source": `Original score` / `My music` (second option disabled when no user track exists). Emits `music:user {name}` when the user track becomes audible, `music:original` when the score returns.
- **Failure**: on element `error` or a rejected `play()` → toast "That file could not be played.", fall back to the score, delete a stored record that failed.

## 5. HUD — `src/ui/hud.js`, `src/ui/styles.css`

### 5.1 Look

Restrained and cinematic: no panels, boxes or gradients during play; hairlines, small tracked capitals, one accent colour. Legibility over bright sand comes from a two-layer text shadow, not from backgrounds.

```css
:root{
  --ink:#f3ead8; --ink-dim:rgba(243,234,216,.62); --line:rgba(243,234,216,.28);
  --sand:#d9b77e; --teal:#58d6c4; --ember:#c8643c; --sash:#a8322a; --shade:#0e0a07;
  --serif:"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua","URW Palladio L",P052,Georgia,serif;
  --sans:"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,"Helvetica Neue","Noto Sans",Arial,sans-serif;
  --m:clamp(16px,2.6vh,34px); --hud-scale:1;
  --shadow:0 1px 2px rgba(0,0,0,.55),0 0 14px rgba(0,0,0,.35);
}
#hud{position:fixed;inset:0;pointer-events:none;color:var(--ink);font:500 13px/1.3 var(--sans);
  text-shadow:var(--shadow);font-variant-numeric:tabular-nums;transform-origin:50% 50%}
.label{font-size:11px;letter-spacing:.22em;text-transform:uppercase;color:var(--ink-dim)}
.hud-group{transition:opacity .2s linear} .hud-group.idle{opacity:.25;transition-duration:1.5s}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
@media (prefers-reduced-motion:reduce){*{animation-duration:.01ms!important;transition-duration:.15s!important}}
```

- Fonts: the two system stacks above. No web fonts, no CDN, no `@import`. Serif is used only for the logo, title cards, menu headings and credits.
- Only `opacity`, `transform` and `stroke-dashoffset` are animated. No `backdrop-filter` during play.
- `--hud-scale` (setting `hudScale`, 0.8–1.4) scales each corner group from its own corner (`transform: scale()` with matching `transform-origin`).

### 5.2 Layout (16:9 reference; all offsets use `--m`)

| Element | Position | Content |
|---|---|---|
| `#hud-compass` (canvas) | top centre, `top: var(--m)`, width `min(520px, 44vw)`, height 44 px | compass strip, 5.3 |
| `#hud-objective` | top left | `.label` "BEACONS 2 / 7" + seven 6 px diamonds (lit = filled `--ink`, known = outline, unknown = `--line` dot) |
| `#hud-minimap` | top right, 168 × 168 px circle | empty slot; WP2's `minimap.js` mounts its canvas here. HUD draws only a 1 px `--line` ring and a north tick. Hidden when setting `minimap` is false. |
| `#hud-gauge` | bottom centre, `bottom: calc(var(--m) + 8px)` | vigor arch + speed, riding only, 5.4 |
| `#hud-stamina` | bottom centre | 40 px ring, on foot only, 5.4 |
| `#hud-prompt` | bottom centre, 96 px above the gauge | keycap + text, 5.5 |
| `#hud-toast` | top centre, 64 px below the compass | one line, 5.5 |
| `#hud-card` | centred horizontally at 30 % height | region and beacon title cards, 5.6 |
| `#hud-credit` | bottom left | user-track credit line (11 px, `--ink-dim`, max-width 46vw) |

### 5.3 Compass strip *(pure maths, canvas 2D drawing)*

```js
// north n = ctx.world.north ?? {x:0, z:-1}; east e = {x:-n.z, z:n.x}; f = camera forward on the XZ plane
export const headingDeg = (fx, fz, n) => (Math.atan2(fx * -n.z + fz * n.x, fx * n.x + fz * n.z) * 180 / Math.PI + 360) % 360;
export const bearingDeg = (px, pz, tx, tz, n) => headingDeg(tx - px, tz - pz, n);
export const relDeg = (bearing, heading) => ((bearing - heading + 540) % 360) - 180;       // −180..180, 0 = dead ahead
export const compassX = (rel, W) => W / 2 + rel * (W / 180);                                 // strip shows 180°
export const edgeFade = (rel) => 1 - Math.min(1, Math.max(0, (Math.abs(rel) - 70) / 20));    // fade 70°..90°
```

- Ticks: every 5° (4 px, alpha 0.35), every 15° (8 px, 0.6), every 45° (12 px, 1.0) with letters N NE E SE S SW W NW in `--serif` 13 px (N in `--ember`). A fixed 1 px centre notch marks the heading.
- Markers (drawn above the ticks): beacon known-unlit = hollow diamond 8 px, lit = filled diamond at alpha 0.5; First Camp = small square 5 px; Waker (present and not ridden) = filled `--teal` dot 6 px. If `|rel| > 90` the marker pins to the nearer edge at alpha 0.45 with a 4 px chevron pointing outward.
- Target = nearest known unlit beacon: drawn 11 px with its distance under it. *(pure)* `formatDistance(m)`: `< 1000` → nearest 10 m as `"640 m"`; else one decimal `"1.4 km"`.
- Canvas is sized `W·dpr × 44·dpr`; redraw only when heading changed by > 0.1°, a marker moved by > 0.5 px, or state changed. Edges use `mask-image: linear-gradient(90deg, transparent, #000 12%, #000 88%, transparent)`.

### 5.4 Gauges (inline SVG, `pathLength="100"` so offsets are in game units)

```html
<svg id="hud-gauge" viewBox="0 0 200 120" width="200" height="120" aria-hidden="true">
  <path class="track" d="M21.07 71.27 A84 84 0 0 1 178.93 71.27" pathLength="100"/>
  <path class="fill"  d="M21.07 71.27 A84 84 0 0 1 178.93 71.27" pathLength="100" stroke-dasharray="100"/>
  <line class="notch" x1="69.9" y1="21.6" x2="72.1" y2="27.2"/>   <!-- breach threshold, 35 -->
  <text class="speed" x="100" y="92" text-anchor="middle">28</text>
  <text class="label" x="100" y="110" text-anchor="middle">M/S</text>
</svg>
```

- `.track` stroke `--line` 2 px; `.fill` stroke `--teal` 3 px, `stroke-linecap: round`, `stroke-dashoffset = 100 − vigor`. Below 35 the fill turns `--sand` at 70 % (breach unavailable). While surging: `filter: drop-shadow(0 0 6px var(--teal))` pulsing 0.6 → 1 opacity at 1.2 Hz (static glow under reduced motion). On `bloom:collect` the fill flashes `--ink` for 300 ms.
- Speed: `Math.round(worm.speed)`, `--sans` 300 weight 30 px, updated at most 10 times per second.
- Stamina: circle r 18, `pathLength="100"`, rotated −90°, `stroke-dashoffset = 100 − stamina`, stroke `--ink` 2 px. Appears (150 ms) when stamina < 100; hides 600 ms after refilling. Below 20 the stroke is `--ember`.
- Visibility: gauge fades in over 400 ms on `ride:mount:done`, out on `ride:dismount`.

### 5.5 Prompts and toasts

- `ui:prompt {id, key, text}` pushes onto a stack keyed by `id`; `ui:prompt:clear {id}` removes it. The top entry is shown; gameplay prompts outrank ids starting with `tut:`. Markup: `<kbd>E</kbd><span>Throw tether</span>`; `kbd` is a 26 px rounded square, 1 px `--ink` border, `--sans` 600 13 px. Swap animation: 120 ms fade.
- Hold prompts: a ring around the keycap (r 17, `pathLength="100"`) shows progress. Source: `beacon:wake:progress.p` for the beacon; `ctx.input.held('KeyF')/1.8` between `horn:start` and `horn:sound`/`horn:cancel`.
- `ui:toast {text}`: FIFO queue, one visible; duration `2.2 s + 45 ms per character` (max 6 s); 300 ms fades; identical consecutive texts are dropped. Mirrored into `#live` (`aria-live="polite"`).
- All text is set with `textContent`.

### 5.6 Title cards

- `region:enter {id, name}` → name in `--serif` 400, uppercase, `clamp(26px, 3.4vw, 44px)`, letter-spacing 0.32em, with a 1 px `--line` rule 120 px long on each side; beneath it a `.label` subtitle from a table in `hud.js` (original, ≤ 5 words each, e.g. The Vael Erg → "the great sand sea"; write one per PLAN 3.5 region from its "Character" column).
- Timing: fade in 1.2 s while letter-spacing eases 0.5em → 0.32em, hold 2.6 s, fade out 1.4 s. Rules: at most one card per 8 s; the same region not again within 90 s; deferred while mode is `mounting`, during `breach`, or while a beacon card is showing; the first card is suppressed until 4 s after `game:start`.
- `beacon:lit` → card with the beacon name and `.label` "wakes · 3 of 7" (hold 3.5 s), priority over region cards. `game:complete` → "All seven sing" (hold 6 s).

### 5.7 Fade rules and photo mode

| Situation | Nav group (compass, objective, minimap) | Gauges | Prompts, toasts |
|---|---|---|---|
| playing, input in the last 6 s | 1.0 | per 5.4 | shown |
| no move/look input and no event for 6 s | 0.25 (1.5 s fade); back to 1.0 in 0.2 s on any input | unchanged | shown |
| `mounting`, `breach`, finale first 12 s | 0 | 0 during mounting only | toasts held in queue |
| storm > 0.5 | 1.0, compass heading jitters ±1.5° at 3 Hz (grit in the instrument) | unchanged | shown |
| `map`, `paused`, `title` | hidden (`#ui[data-mode]`) | hidden | hidden |
| photo mode | 0 | 0 | 0 |

- "Look input" = `|look.dx| + |look.dy| > 2` px in a frame. `#ui` gets `data-mode="<state.mode>"` each time the mode changes; CSS does the rest.
- **Photo mode** (`H`, only in `foot`/`riding`): toggles `#ui[data-photo]`, emits `ui:photo {on}`, whole HUD to opacity 0 in 250 ms, tutorial prompts suspended. On entry a single line "H — leave photo mode" shows for 2.5 s, then nothing is on screen. Any of `H`, `Esc`, `P`, `M` leaves it. Film grain/vignette stay (they belong to the image).
- `hud.js` also owns `Tab` → `settings.set('minimap', !current)` with `preventDefault` in play modes only (in menus Tab keeps its focus role).
- Budget: ≤ 120 DOM nodes; ≤ 4 DOM/canvas writes per frame; every write is guarded by a cached last value.

## 6. Title and menus — `src/ui/menus.js`, `index.html`

### 6.1 `index.html` skeleton

```html
<canvas id="game"></canvas>                       <!-- keep WP0's id/mount if it differs -->
<div id="ui" data-mode="title">
  <div id="hud" aria-hidden="true"> …elements of 5.2… </div>
  <div id="map-root"></div>                       <!-- WP2 -->
  <main id="title"> logo svg, <h1 class="sr-only">Sandwake</h1>, <nav aria-label="Main"> buttons </nav> </main>
  <section id="pause" role="dialog" aria-modal="true" aria-labelledby="pause-h" hidden></section>
  <div id="live" class="sr-only" aria-live="polite"></div>
  <div id="fade"></div>                           <!-- full-screen #0e0a07, opacity-animated -->
</div>
<noscript>Sandwake needs JavaScript and WebGL2.</noscript>
```

`<head>`: `lang="en"`, `<title>Sandwake</title>`, viewport, `theme-color #0e0a07`, a description, an inline SVG data-URI favicon (a single dune curve), one module script. No external URL of any kind. If WebGL2 is missing show a plain message in `#title` instead of the menu.

### 6.2 Logo (original treatment: the word is half-claimed by the sand, with one wake line under it)

```html
<svg class="logo" viewBox="0 0 1200 260" aria-hidden="true">
  <defs>
    <linearGradient id="lg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3ead8"/><stop offset="1" stop-color="#d9b77e"/></linearGradient>
    <filter id="grit"><feTurbulence baseFrequency=".9" numOctaves="2" seed="7" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="4" xChannelSelector="R" yChannelSelector="G"/></filter>
    <mask id="dune"><path filter="url(#grit)" fill="#fff" d="M0 0H1200V156C1010 146 800 142 600 154S180 150 0 158Z"/></mask>
  </defs>
  <text mask="url(#dune)" x="600" y="170" text-anchor="middle" textLength="1060" lengthAdjust="spacing"
        font-size="150" font-weight="400" fill="url(#lg)">SANDWAKE</text>   <!-- CSS: .logo text{font-family:var(--serif)} -->
  <path class="crest" d="M0 158C180 150 400 166 600 154S1010 146 1200 156" fill="none" stroke="#f3ead8" stroke-opacity=".7" stroke-width="1.5"/>
  <path class="wake"  d="M0 166C180 158 400 174 600 162S1010 154 1200 164" fill="none" stroke="#58d6c4" stroke-opacity=".45" stroke-width="1" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/>
</svg>
```

- The mask cuts the bottom ~15 % of the letters along a dune profile with a gritty edge; `.crest` traces that line; `.wake` (teal, the seam colour) draws left to right once, 2.4 s ease-out, 0.8 s after load (`stroke-dashoffset 100 → 0`; already drawn under reduced motion). Width `min(72vw, 1100px)`, centred, top at 22 vh. `textLength` keeps the width identical across fallback fonts.
- Under it a `.label` line: `CALL · TETHER · RIDE`.

### 6.3 Title screen

- **Vista**: the live world. While `mode === 'title'`, `menus.js` writes `ctx.camera` last in the frame: orbit centre `C = (180, heightAt, −260)` (open erg beside First Camp; if `surfaceAt(C) !== 'sand'` step outward along +X in 40 m steps until it is), radius 140 m, eye height `max(heightAt(C) + 38, heightAt(eye) + 6)`, angular speed 0.012 rad/s, look at `C + (0, 12, 0)`, FOV 55°. `world.time.t` is held at 0.27 (low sun, long shadows); no storm while on the title. Under reduced motion the orbit speed is 0.
- **Scrim**: `#title::before` = `linear-gradient(180deg, rgba(14,10,7,.25) 0%, rgba(14,10,7,0) 30%, rgba(14,10,7,.45) 100%)` keeps the vista visible; the `<nav>` carries its own feathered backdrop `radial-gradient(closest-side, rgba(14,10,7,.66) 0 72%, rgba(14,10,7,0))` with padding `28px 72px`, so every menu label sits on alpha ≥ 0.62 (6.5).
- **Menu**: centred column starting at 62 vh; `<button>`s in `--sans` 15 px, letter-spacing 0.26em, uppercase, 44 px tall hit area, colour `--ink-dim` → `--ink` on hover/focus with a 1 px underline growing from the centre (width 0 → 100 % in 180 ms). Order: **Continue** (only when `save.has()`, focused by default), **Begin** (focused when there is no save; with a save it asks "Start over? Your progress will be erased." Confirm / Cancel, Cancel focused), **Settings**, **Credits**. Buttons are disabled with a `.label` "Reading the dunes…" until the first terrain chunks are ready (poll a WP0 ready flag; else enable after the first rendered frame).
- **Begin/Continue flow** (inside the click/keydown handler, so it is a user gesture): unlock audio → `canvas.requestPointerLock()` → `#fade` to 1 in 0.6 s → `save.apply(data)` or fresh state → `state.mode = 'foot'`, emit `game:start` → `#fade` to 0 in 1.2 s.
- **Credits**: a panel stating: design, code, procedural art, sound and score are original to Sandwake and generated at runtime; built with three.js (MIT) and Vite (MIT); no third-party art or audio is distributed; music supplied by a player stays on that player's device.

### 6.4 Pause and settings

- Open: `Esc` or `P` in `foot`/`riding`/`mounting`, **or** `pointerlockchange` reporting the lock was lost while in those modes (the browser consumes Esc itself). Store `prevMode`, set `mode = 'paused'`, emit `game:pause`, `save.saveNow('pause')`.
- Resume: button, `Esc` or `P` → `requestPointerLock()`; browsers reject a re-lock shortly after an Esc exit, so catch the rejection, stay paused and show `.label` "Click to resume"; on success restore `prevMode`, emit `game:resume`.
- Layout: full-screen scrim `rgba(14,10,7,.72)`; when not reduced-motion add `backdrop-filter: blur(6px) saturate(.8)`. Left column (serif heading "Paused", then Resume / Map / Settings / Credits / Quit to title); right column: the active panel, max-width 520 px. Credit line (section 4) at the bottom when a user track is active.
- Settings (keys as below; if WP0's `settings.js` already uses other names, map them in one `KEYS` constant):

| Label | Key | Control | Range, step | Default |
|---|---|---|---|---|
| Quality | `quality` | radio group | auto, low, medium, high, ultra | auto |
| Render scale | `renderScale` | slider | 0.5–1.5, 0.05 (shown as %) | 1.0 |
| Master volume | `volMaster` | slider | 0–1, 0.01 (shown 0–100) | 0.8 |
| Music volume | `volMusic` | slider | 0–1, 0.01 | 0.7 |
| Effects volume | `volEffects` | slider | 0–1, 0.01 | 0.9 |
| Mouse sensitivity | `mouseSens` | slider | 0.2–3.0, 0.05 | 1.0 |
| Invert Y | `invertY` | checkbox | — | off |
| Minimap | `minimap` | checkbox | — | on |
| HUD size | `hudScale` | slider | 0.8–1.4, 0.05 | 1.0 |
| Reduce motion | `reducedMotion` | radio | system, on, off | system |
| Music source | `musicSource` | radio | Original score, My music | auto |
| Use my own music… | — | button (file picker); shows current file name and "Remove" | — | — |
| Reset progress | — | button → inline "Erase all progress? Confirm / Cancel" (Cancel focused) → `save.clear()`, return to title; settings are kept | — | — |

  Changes apply immediately via `ctx.settings.set`; sliders play the slider tick. `reducedMotion` resolved value (`system` → media query) is exposed as `ctx.settings.get('reducedMotionResolved')` for camera shake scaling by WP1 (optional consumer).

### 6.5 Accessibility

- Every control is a native `<button>`, `<input>` or radio in a `<fieldset><legend>`; sliders have `<label for>` and `aria-valuetext` (e.g. "80 percent").
- Keyboard: Tab/Shift+Tab everywhere; Up/Down move between menu items; Left/Right adjust sliders and radios; Enter/Space activate; Esc goes back one level. Focus is trapped inside `#pause` while open and restored to the opener on close. Opening a menu focuses its first item; mouse hover does not move focus.
- Contrast: `--ink` on any text smaller than 24 px must sit on a scrim of alpha ≥ 0.62 over the scene. Method: worst-case sunlit sand ≈ `#e6e6e6`; `#0e0a07` at 0.62 over it gives ≈ `#606060`-or-darker (luminance ≤ 0.12), contrast with `#f3ead8` (luminance 0.83) ≥ 5.1:1. Pause and settings use 0.72. HUD text during play is exempt from a background but must keep `--shadow`.
- `prefers-reduced-motion` (or setting `on`): no letter-spacing animation, no gauge pulse, no compass storm jitter, no title orbit, fades ≤ 150 ms.
- Nothing conveys state by colour alone: lit vs unlit differs by fill, breach availability by the notch position.

## 7. Tutorial — `src/game/tutorial.js`

Pure reducer *(pure `tutorialReduce(state, input)` → `{state, effects}`)* wrapped by `createTutorialSystem(ctx)`, which feeds it events plus a per-frame sample and turns effects into `ui:prompt` (ids `tut:<step>`), `ui:prompt:clear`, `ui:toast`. State `{ step, done, shownAt, acc }` is saved (section 8).

| # | Step | Shown when | Text | Completes when |
|---|---|---|---|---|
| 1 | look | 1.5 s after `game:start` | "Move the mouse — look around" | 40° of accumulated look |
| 2 | move | after 1 | key `W A S D` "Walk" then, after 6 m, key `Shift` "Sprint" | 14 m travelled |
| 3 | sand | on rock, or `rockDistance < 40` | "Walk out onto open sand" | `surface === 'sand'` and `rockDistance ≥ 40` |
| 4 | horn | after 3 | key `F` (hold) "Sound the horn" | `horn:sound {ok:true}` |
| 5 | wait | on `worm:summoned` | toast "Wait. Watch the sand." | `worm:arrive` |
| 6 | tether | 12 s after `worm:arrive` if still unmounted and > 24 m from the saddle | "Get close to the ridge behind its head" | `ride:mount:done` |
| 7 | steer | 1.5 s after mounting | key `W S` "Speed" · key `A D` "Steer" | 8 s riding and a steer input |
| 8 | surge | after 7 | key `Shift` "Surge" | `worm:surge:start` (or skipped after 45 s) |
| 9 | breach | vigor ≥ 35 and speed ≥ 20 | key `Space` "Breach" | `worm:breach:start` (or skipped after 60 s) |
| 10 | find | after 9 | "Follow the diamond on the compass" · key `M` "Map" | within 150 m of a known unlit beacon |
| 11 | dismount | after 10, riding | key `S` "Slow down", then key `E` "Dismount" once speed < 12 | `ride:dismount` |
| 12 | wake | after 11 | "Climb the plinth and wake the beacon" | `beacon:lit` → toast "Six remain. Call again." → `done = true` |

Rules:
- One tutorial prompt at a time; each shows for at least 2.5 s; a completed step never returns. Gameplay prompts ("E — Throw tether", "Hold E — Wake", issued by WP1/WP2) take the slot; the tutorial never duplicates their text.
- **Skip-ahead**: any completion event advances past all earlier steps (mounting through `debug.mount()` jumps to 7; `beacon:lit` finishes the tutorial).
- **Recovery**: `horn:sound {ok:false, reason}` → toast by reason (`rock`/too close: "The horn needs open sand, away from rock."; `cooldown`: "Not yet. Let the last call fade."; other: "The horn will not sound here."). `worm:leave` before step 7 → back to step 4 with toast "It will come again. Sound the horn."
- A pending prompt re-appears after 45 s of no progress. Suspended in photo mode, `map` and `paused`. Does nothing once `done`.

## 8. Saving — `src/core/save.js`

Progress lives in `localStorage['sandwake:save']`. Settings are persisted by `core/settings.js` under its own key and are never touched here (so Reset progress keeps them). The user track lives in IndexedDB (section 4).

```js
export const SAVE_KEY = 'sandwake:save', SAVE_VERSION = 1;
/** @typedef {{ v:1, seed:number, savedAt:number, playSeconds:number,
 *   player:{x:number, z:number, yaw:number}, time:number,
 *   beacons:{lit:string[], known:string[]},
 *   fog?:{w:number, h:number, enc:'rle'|'raw', data:string},   // base64
 *   tutorial:{step:number, done:boolean} }} SaveV1 */
export function encodeFog(bits, w, h) {}   // bits: Uint8Array, one 0/1 per cell, row-major
export function decodeFog(fog) {}          // -> Uint8Array(w*h) or null if malformed
export function serialize(ctx) {}          // -> SaveV1
export function migrate(raw) {}            // -> SaveV1 | null
export function validate(data, seed, chartHalf) {} // -> SaveV1 | null
export function createSave(ctx) {}         // { has(), load(), apply(data), saveNow(reason), clear(), update(dt), dispose() }
```

- **Fog compression**: threshold the map's mask to 1 bit per cell, then run-length encode along rows, runs alternating 0-run, 1-run, 0-run… (first run may be 0 long), each length as LEB128 varint, then base64. If the RLE is longer than the bit-packed form (`ceil(w·h/8)` bytes) store that instead with `enc:'raw'`. A 256 × 256 mask (46.9 m cells) is 8 192 bytes raw and typically < 1.5 kB as RLE. `decodeFog` rejects a stream whose runs do not sum to exactly `w·h`.

```js
function rle(bits){ const out=[]; let cur=0, run=0;
  for (let i=0;i<bits.length;i++){ const b=bits[i]?1:0;
    if (b===cur) run++; else { varint(out,run); cur=b; run=1; } }
  varint(out,run); return Uint8Array.from(out); }
function varint(out,n){ while(n>127){ out.push((n&127)|128); n>>>=7; } out.push(n); }
```

- **Versioning**: `migrate` runs `MIGRATIONS[v]` in a chain up to `SAVE_VERSION`. A save with `v > SAVE_VERSION`, unparsable JSON, or a `seed` different from `ctx.world.seed` is copied to `sandwake:save:bak` and treated as "no save" (never thrown, never overwritten silently before the copy).
- **Validation**: every number finite; `|x|,|z| ≤ 1.5·CHART_HALF` else the default spawn; `time` wrapped into 0..1; beacon ids filtered to ids that exist; `lit ⊆ known`. `load()` returns `null` on any failure and never throws.
- **Apply (Continue)**: mode `foot`; position `(x, heightAt(x,z), z)` (stored y is not trusted); if `surfaceAt` is `'water'` search an outward spiral (8 m steps, up to 80 m) for sand or rock; velocity 0; `yaw`; `world.time.t`; set `known`/`lit` and `litCount` on `state.objectives.beacons`; `map.setFog`; tutorial state; emit `save:loaded {data}`. The Waker is never restored (PLAN 3.10: restore on foot).
- **When to save**: immediately on `beacon:lit`, `ride:dismount`, `game:pause`, `game:complete`, `pagehide`, and `visibilitychange` → hidden; autosave every 30 s while mode is `foot` or `riding`. While riding the stored position is the saddle's XZ. Throttle to one write per 5 s except for `beacon:lit` and `pagehide`. Re-encode fog only when `map.getFog().version` changed. Never save in `title`.
- **Failure**: `setItem` is wrapped in try/catch; on the first failure toast once "Progress cannot be saved in this browser mode." and keep playing.
- `clear()` removes `sandwake:save` and `sandwake:save:bak` only.

## 9. `README.md`, `LICENSE`, `public/music/README.md`

**README.md** sections, in order: (1) one-paragraph pitch and a screenshot placeholder; (2) Play: the Pages link; (3) Controls: the PLAN 3.7 table; (4) The loop in five lines; (5) Run locally: `npm install`, `npm run dev`, `npm test`, `npm run build`; debug flags from PLAN 5; (6) **Music**: all sound and the score are synthesised at runtime, the repository contains no audio files; how to use your own track (drop `public/music/soundtrack.mp3` locally, or Settings → "Use my own music…"), that such a file is git-ignored, stays on your machine/browser, and is credited on screen as player-supplied; **"Deploy only through the CI workflow: a local `npm run build` copies your private `public/music` file into `dist/`. Never publish a locally built `dist/`."**; (7) Originality statement (PLAN 1 in two sentences: original world, names, creature, art; no third-party assets); (8) Tech and project layout; (9) Licence.

**LICENSE**: standard MIT text, year 2026, holder = `git config user.name` if set, else "The Sandwake authors". Append after the MIT text a short "Scope" note: the licence covers the source code and everything it generates (procedural textures, meshes, sounds, score); the project distributes no third-party art or audio; any audio a player places in `public/music/` or selects in the game is that player's own material, is not part of Sandwake, and is not licensed by this file.

**public/music/README.md**: what the folder is for; the exact file name `soundtrack.mp3`; everything here except this README is git-ignored; only use music you have the right to play; it is never uploaded or distributed; how to switch back to the original score.

## 10. Unit tests (Vitest, Node, no browser APIs)

| File | Cases |
|---|---|
| `tests/audioMath.test.js` | `distGain` is 1 at 0, 0.5 at `ref`, monotonic; `airLowpass(0)=18000`, `airLowpass(2000)` within 600–700; `soundDelay(343)=1`, capped at 2.5; `panOf` sign (source to camera-right is positive), clamped ±0.85, 0 at zero distance; `sliderToGain(0.5)=0.25`; `dbToGain(−6)≈0.501`; duck law never below −9 dB (−10 only via breach override); `xfade` satisfies `a²+b²=1` at 0, 0.5, 1 |
| `tests/music.test.js` | `degreeHz(4, 146.832)≈220.25`, `degreeHz(7, r)=2r`, degree 3 = `11/8`; beacon table = `36.708·[4,9,10,11,6,13,14]`; `genPhrase` deterministic for a seed; over 500 seeds, all phrases: 3–6 notes, final degree ∈ {0,4,7}, final duration 6–8, every degree 3 is approached by step and followed by degree 4, range −3…9; free phrases only: a ≥ 3-degree move is followed by one opposite step (the move into the final note excepted); drum pattern strings are 14 characters; theme durations sum to 14 + 14; scheduler helper drops missed steps instead of bursting; `targetIntensity` is within 0..1 and ordered foot < riding < surge < finale |
| `tests/userTrack.test.js` | `creditLine('a.mp3')` equals the exact PLAN sentence; long names truncate to 60 + `…`; control characters stripped; `chooseSource` truth table (setting × stored × probe); probe decision: `ok + audio/mpeg` → true, `ok + text/html` → false, 404 → false |
| `tests/compass.test.js` | `headingDeg` gives 0 facing `n` and 90 facing `e = (−n.z, n.x)`, for both `n = −Z` and `n = +Z`; `relDeg(350, 10) = −20`, `relDeg(10, 350) = 20`, `relDeg(190, 10) = −180` or 180; `compassX(0, 520) = 260`, `compassX(90, 520) = 520`; `edgeFade` 1 at 0°, 0 at 90°; `formatDistance(644) = '640 m'`, `(1449) = '1.4 km'` |
| `tests/save.test.js` | fog round-trip for empty, full, checkerboard (falls back to `raw`), and random blob masks at 256²; RLE of a blob mask < 2 kB; malformed/truncated base64 → `null`; `serialize → JSON → migrate → validate` deep-equals; wrong seed, future version, `NaN` position, non-JSON → `null` without throwing; out-of-range position → default spawn; `lit ⊄ known` repaired; throttle logic (5 s rule, forced reasons bypass) with a fake clock and an in-memory storage stub |
| `tests/tutorial.test.js` | happy path 1 → 12 from a scripted event list; skip-ahead on `ride:mount:done` from step 2; `worm:leave` at step 6 returns to step 4; failed horn produces the right toast per reason; no effects after `done`; a completed step never re-emits; state survives `JSON` round-trip |

## 11. Budgets per quality preset (audio; HUD is identical on all presets)

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| One-shot voice cap | 12 | 20 | 28 | 32 |
| Reverb | 2 feedback delays | 2 convolvers | 2 convolvers | 2 convolvers |
| `gritRate` (per s at full storm) | 0 | 25 | 45 | 60 |
| `creakRate` (max per s) | 3 | 6 | 9 | 9 |
| `beaconVoices` (live at once) | 1 | 2 | 2 | 3 |
| `pluckPartials` | 4 | 6 | 8 | 8 |
| Score "Air" bands | 0 | 3 | 3 | 5 |
| Wind whistle / storm howl | off / 1 band | on / 2 | on / 2 | on / 2 |

CPU targets on a mid laptop: audio `update` ≤ 0.3 ms/frame, HUD `update` ≤ 0.5 ms/frame, music scheduling ≤ 0.2 ms/frame; ≤ 60 live `AudioNode` sources in the heaviest state (surge inside a storm).

## 12. Acceptance checklist (reviewer)

Audio
- [ ] Repo contains no audio file other than the git-ignored local one; Network panel shows only same-origin requests and no request for any audio except the single `music/soundtrack.mp3` probe.
- [ ] No sound and no console warning before the first click; sound starts within 1.5 s after it.
- [ ] Standing still at dawn: wind is broadband and irregular (no audible periodic LFO), louder and whistling when `wind.strength` > 0.55.
- [ ] `debug.summon()`: a low reply call ~3 s after the horn; rumble is sub-only far away, gains grind and creaks under ~150 m; music audibly dips as it passes.
- [ ] On laptop speakers (no sub) the Waker is still clearly audible (harmonics at 73–110 Hz present in a spectrum view).
- [ ] Horn: scoop into the note, brightens as it swells, rises a fifth, distinct echoes after release. Failed horn sounds stifled.
- [ ] Footsteps differ clearly on sand, rock, salt, water; no two consecutive steps identical.
- [ ] Breach seen from 500 m is heard ~1.5 s late; ridden, it is immediate, hits the limiter without crackle, and ducks the music.
- [ ] `debug.storm()`: roar, blast, howl and grit rise with `storm`; music darkens; nothing clips.
- [ ] `debug.lightAll()`: each beacon adds its note; all seven form a steady consonant chord; finale runs 90 s and returns to the state-driven score.
- [ ] Score: 7-beat pulse, sparse lead on foot, pluck + drums riding, shaker + pad on surge; transitions land on bar lines with no click; 10 minutes of play without an identical phrase sequence repeating back to back.
- [ ] Pausing muffles the world, tab hidden silences everything, returning resumes without a pop.

User track
- [ ] With a local `public/music/soundtrack.mp3`: it loops instead of the score, credit line shows 6 s and in the pause menu with the exact wording. Without the file: no console error.
- [ ] File picker track survives a reload (IndexedDB); "Original score" toggles back with a 2.5 s crossfade; "Remove" deletes it.

HUD and menus
- [ ] Compass: N is at centre when facing north; beacon diamond matches the map bearing; off-screen markers pin to the edge.
- [ ] Vigor arch drains at 12/s on surge, changes colour below the 35 notch; stamina ring appears only when below 100.
- [ ] HUD dims after 6 s idle and returns within 0.2 s; hidden during mounting; `H` leaves a completely clean frame.
- [ ] Region card appears once per region entry with correct timing; never overlaps a beacon card.
- [ ] Title: logo renders identically (width, cut line) in Chrome, Firefox, Safari with fallback fonts; vista orbits behind; Continue appears only with a save.
- [ ] Whole menu operable by keyboard alone; focus ring always visible; focus trapped in pause; Esc exits pointer lock into pause and Resume re-locks (or shows "Click to resume").
- [ ] Every PLAN 3.8 setting is present and applies immediately; Reset progress needs a second confirmation and keeps settings.
- [ ] With OS reduced motion: no orbit, no pulsing, no letter-spacing animation.

Tutorial and save
- [ ] Fresh game: prompts lead through look → walk → sand → horn → tether → ride → beacon without ever showing two prompts at once; using debug helpers out of order never leaves a stale prompt.
- [ ] Light a beacon, reload, Continue: on foot at the same place, same time of day, beacon lit, fog and known beacons restored, tutorial not replayed.
- [ ] Corrupt `localStorage['sandwake:save']` by hand: game still boots, shows Begin only, and the bad data is kept under `sandwake:save:bak`.
- [ ] `npm test` and `npm run build` pass; `dist/` from CI contains `music/README.md` and no other file under `music/`.
