# Audio package (wp/audio): notes for the integrator

Package files: `src/audio/audio.js`, `synths.js`, `music.js`, `userTrack.js`, `tests/audio-*.test.js`,
`tools/views/audio.json`. This notes file (`docs/notes/audio.md`) is the one file outside that
list; it is new and touches nothing else. No shared file was edited.

## Act on these at merge

1. **Music-source setting name.** The spec calls it `musicSource` (`'auto' | 'original'`); the
   foundation's `core/settings.js` ships `useUserMusic: true`. Audio reads `useUserMusic`
   (`false` means original score only) and listens to it. The menus package should drive the
   "Music source" toggle through `settings.set('useUserMusic', bool)`. If `musicSource` is added
   to `DEFAULT_SETTINGS` instead, change `musicSetting()` in `audio.js` (one line).
2. **Credit line on the HUD.** Audio emits `music:user {name}` when the player's track becomes
   the heard music and `music:original` when the score returns (also after a track fails). The
   HUD shows `ctx.systems.audio.credit` (exact PLAN 3.9 text, or `null`) in `#hud-credit` for
   6 s after `music:user`. The pause menu shows the same string permanently while it is non-null.
3. **Menu and HUD API** (all no-ops before the first gesture):
   - `ctx.systems.audio.ui('hover' | 'select' | 'back' | 'slider' | 'map')` for UI ticks (slider is rate-limited to 12/s)
   - `ctx.systems.audio.pickUserTrack()` opens "Use my own music…" (call it from a click handler), resolves `true` if accepted
   - `ctx.systems.audio.removeUserTrack()` handles "Remove my music"
   - `ctx.systems.audio.userTrack.available` says whether a user track exists, which enables the "My music" option
   - `ctx.systems.audio.userTrack.playing` / `.name`
   - `ctx.systems.audio.play(name, opts)` plays any named one-shot (`ONE_SHOTS` in synths.js)
4. **Quality name.** `ctx.quality.name` does not exist; audio reads `ctx.quality.name ?? ctx.quality.preset`,
   so nothing is needed.
5. **Riding velocity.** While riding, the wind and airspeed layers use `state.player.velocity`. If
   the ride system leaves it at zero, audio falls back to `worm.speed` along `worm.heading`, with
   the assumption `x = sin(heading)`, `z = cos(heading)`. WP1/ride: either keep `player.velocity`
   updated while riding or confirm the heading convention.
6. **Build guard** (spec contract table): `vite.config.js` should delete `dist/music/*` except
   `README.md`. That file is not owned by audio, so it was not changed. The local-soundtrack
   probe now only runs on the dev server or a localhost / 127.0.0.1 / [::1] host, so a static
   host never logs a 404 for `music/soundtrack.mp3`.
7. **Beacons after Continue.** Audio rebuilds the beacon answer order from
   `state.objectives.beacons[].lit` on unlock, `game:start` and `save:loaded`, and starts the
   completion chord there if every beacon is lit. The save keeps no lighting order, so answers
   to beacons lit before the reload follow list order. If the save system later stores the
   order, `litPitches()` in `audio.js` is the one place to use it.
8. **Storm in dev scenes.** The audio shot views set `ctx.world.storm = 1` directly instead of
   calling `debug.storm()` (the placeholder storm cannot be stopped from outside and would leak
   into later views). They restore it on the next teleport. When WP2 replaces the weather
   system, keep `ctx.world.storm` writable for this, or give it a stop call.

## Deliberate deviations from the spec (measured, see below)

- **−1 dBFS ceiling after the soft clip.** The 2× oversampler's reconstruction filter on the
  `tanh` clip overshot to +0.6 dBFS in the offline full-mix render. A fixed −1 dB gain after
  `clip` brings the worst case to −0.7 dBFS.
- **Beacon shimmer.** Each live beacon voice uses two slow random modulators (one for the odd
  partials, one for the even), not six sine LFOs. The noise band shares a pink source that is
  already looping.
- **Beacon voices are built on demand.** A voice (10 sources) exists only while a lit beacon is
  within 700 m or an unlit one within 150 m, and is stopped after 4 s of silence. The waking
  tone stops 3 s after the last progress event. Standing on foot with no beacon near now runs
  21 sources (it was 44–48).
- **Make-up gains.** Narrow filtered noise carries far less energy than the formula's nominal
  gain suggests, so each continuous layer and each noise-based one-shot has a fixed make-up gain
  calibrated with the render check (`STEP_MAKEUP_DB` for footsteps: sand +5.5, rock +14.3,
  salt +9, water +7 dB). The spec's formulas still drive the relative motion.
- **On-foot score balance.** The spec's score levels put the reed lead and the frame-drum tek
  right in the 1–4 kHz band at about the footsteps' level. On foot only: the whole score is
  trimmed −5 dB (`LEVEL_TRIM_DB`), the lead plays at −28 dB with its filter closed
  (`LEAD_TONE.foot`), and the tek is −6 dB. Every other level is unchanged.
- **Pluck.** Partials stop after 4 decay constants (−35 dB) instead of 6, and only 4 partials
  play while a storm or surge masks the rest.
- **Test file names.** The tests are `tests/audio-math.test.js`, `audio-music.test.js`,
  `audio-usertrack.test.js`, `audio-usertrack-state.test.js` and `audio-levels.test.js`.

## Dev checks (`?debug=1`)

- `ctx.debug.audioCheck()` renders every one-shot, seven continuous-layer states, every score
  level, a full mix through the real master chain, the finale theme at +10 s and +40 s (stepped
  updates, the finale's own theme output), and sand / rock footsteps over the on-foot bed in the
  1–4 kHz band. It flags `SILENT`, `NaN`, `OVER` (> 0 dBFS at the bus input), `CLIP` (> 0 dBFS
  after the limiter), and `LOW` / `HOT` when a one-shot peak is more than 3 dB from its spec
  level (`PEAK_TARGET_DB`), the finale theme is under −40 dB RMS, or a footstep is less than
  6 dB above the bed. Shot view: `audio-check`.
- `ctx.debug.audioMeter(true)` shows live per-bus RMS/peak, the duck, the storm lowpass, the
  rumble level, the true live source count (every started source on the context until it ends,
  with the peak over the last 4 s), the persistent count, beacon voices and the score level.
- `ctx.debug.audioScene('check' | 'storm' | 'waker' | 'beacon' | 'surge')` sets up a shot state
  and restores everything it changed (storm, mode, worm, beacon flags, meter and panels, the
  audio budget) on the next `player:teleport`. Live scenes run the High audio budget.

Last run (headless Chrome, renderer auto-dropped to Low, audio budget High):
- Render check: 47 renders, 0 flagged. Footsteps: sand −20.5, rock −19.5, salt −22.2, water
  −19.9 dBFS peak. Sand step +7.1 dB and rock step +6.1 dB over the on-foot bed (1–4 kHz,
  loudest 50 ms). Finale theme −23.8 / −23.4 dB RMS at +10 / +40 s. Full mix after the limiter
  −0.7 dBFS peak.
- Live sources: surge in a full storm with a horn and a breach, 46–55 live (peak 49–57 in 4 s;
  the higher figure had a beacon voice from the previous scene still releasing). Beacon scene
  35 (peak 37). Storm on foot 26 (peak 28). Budget 60.
