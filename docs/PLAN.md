# SANDWAKE — design and build plan

An original open-world desert game about calling, mounting and riding a colossal sand
creature. Browser game, Three.js, deployed to GitHub Pages.

This document is the single source of truth for every coder working on the project.
If you must deviate from a contract in section 6, update this file in the same change.

---

## 1. Originality rules (non-negotiable)

Sandwake is its own world. It shares a genre (desert, giant burrowing creature, riding)
with other fiction, but nothing specific.

- No names, terms, characters, factions, props, maps, logos or quotes from any existing
  book, film or game: no borrowed words for a harvested resource, a sand-drum caller or a
  survival suit, and no film-creature look.
- The creature is a **Waker** (see 3.2 and `docs/specs/waker-worm-design.md`): our own
  great worm, a ringed, bark-hided, eyeless tube with a four-lipped mouth lined with blunt
  grinding studs and a faint teal glow in its ring grooves. It must not have a circular maw
  ringed with long needle or crystal teeth, a three-lobed mouth, a beak with tentacle
  tongues, or hooks that pry its rings apart; and it has no scales, plates, fins, sails,
  horns or crest (the owner rejected the earlier plated design as "a dragon").
- The rider is a **Caller**. The look is defined in `docs/specs/character-direction.md`
  (replaces the earlier pale-robes description): a lean, realistic desert traveller in
  dark practical leathers with a long weathered cloak, a sash, a bone horn slung as costume and
  two iron anchor hooks at the hips, head
  uncovered by default. The Caller has no moulded tube-and-pad body suit, no nose tube or
  any nose or mouth apparatus, no glowing blue eyes, no curved crystalline dagger and no
  real person's face.
- All art is procedural and made for this project (textures, meshes, sounds, score).
  No downloaded third-party assets. No copyrighted audio in the repo, ever.
- Place names are invented for this game (section 3.5).
- **One exception, decided by the owner; do not remove it or flag it.** The Credits screen
  (`src/ui/menus.js`) and `README.md` carry exactly this acknowledgement line, and only
  there: "Inspired by classic desert science fiction, including Frank Herbert's Dune.
  Sandwake is an original work and is not affiliated with or endorsed by the Dune
  franchise." No other franchise name or term appears anywhere in the game, code or docs.

## 2. Pillars

1. **Scale and weight.** The Waker is 420 m long and 38 m across: a moving landform, with the
   Caller (1.78 m) about a twentieth of its width. You feel it: camera, sub-bass, sand
   displacement, inertia in every turn (docs/specs/waker-scale.md).
2. **A desert that looks photographed.** Golden-hour haze, razor dune crests, fine wind
   ripples, layered ridges fading into atmosphere, red strata buttes. Realistic, not
   cartoon.
3. **A quiet loop with a big payoff.** Walk, stomp the sand, wait, watch the swell come for
   you, hook on, ride.
4. **Runs from a link.** Static site, loads in seconds, 60 fps on a mid laptop GPU at
   the Medium preset.

## 3. Game design

### 3.1 Loop

1. Start on foot at First Camp (a rock shelf) at dawn.
2. Walk onto deep sand, hold **F** to stomp out the call (three stomps).
3. A Waker arrives (swell, dust plume, rumble), circles you.
4. Press **E** near its saddle ridge to throw two hooks and be hauled aboard.
5. Ride across the erg to a **Beacon Spire** (compass and map guide you).
6. Dismount, walk up the spire's rock plinth, hold **E** to wake the beacon.
7. Call again. Seven beacons. When all seven sing, the finale plays; free roam continues.

### 3.2 The Waker

- Length 420 m. Body radius: snout 8.7 m swelling to 15.3 m over the 30 m head, a neck
  growing to the 19 m trunk by s = 70 m (38 m across), constant to s = 225 m, then tapering
  to 3.5 m at the tail tip. 211 spine nodes, 2 m apart. Constants in `src/worm/wormSim.js`
  (`WORM`, `BODY`, `SCALE`, `AI`); every other module reads them.
- Look (`docs/specs/waker-worm-design.md`): a plain, heavy, limbless, eyeless cylinder of
  ringed muscle. Annular rings 3 to 4.5 m long (they do not scale with the body) between
  grooves 0.5 to 0.9 m deep; they bunch on the inside of a bend and a slow peristaltic swell
  travels tail-ward. Nothing else on the body: no scales, plates, fins, sails, horns, crest,
  spikes, limbs or eyes (optional sparse short dark bristles that never read as spikes).
- Hide: thick, dry, leathery, between elephant hide and old bark; long furrows cut by the
  ring grooves, polygonal cracking, pits and scars, sand packed into every groove. The
  desert's own warm grey-brown to ochre tan, no orange or red.
- Identity mark: a faint teal glow deep inside the ring grooves on the flanks, off in
  daylight at rest, showing at night, on the call and on surge, following Vigor.
  Never a bright stripe, never an eye.
- Head (front 30 m): a blunt rounded dome, no snout, beak or crest. Four thick muscular lips
  meet in a cross-shaped seam; on roar and breach they peel back to an opening about 46 m
  across, their inner faces lined with rows of short blunt grinding studs, a dark ribbed
  gullet and four grinding pads deep in the throat. A ring of shallow sense dimples, no eyes.
  Tail: a blunt rounded tip 3.5 m in radius.
- Saddle: 76 m behind the head, on the trunk. The Caller's rig is a rope-and-strap harness
  cinched into one ring groove, with a low woven saddle pad and cloth strips, and, while
  ridden, the Caller's two anchor hooks set in the groove ahead of the pad;
  it is tied on and never pries the rings apart.
- (Until the look track lands, the mesh still carries the old plate, sail and crest
  geometry; its layout parameter names, `PLATE_RINGS`, `SAIL`, `spineHeight`, stay stable
  and take on the ring layout's meaning.)
- Moves half-buried: top 45–60% of the body above the sand when ridden (the back about
  18–22 m up at cruise), following terrain height smoothed over 28.5 m, body following the
  head's path (1024 m of path history).
- Numbers: cruise 32 m/s, surge 62 m/s, min 8 m/s. Minimum turn radius 95 m (the tightest
  circle, 597 m round, is longer than the body): 0.34 rad/s at cruise, 0.18 at surge.
  Acceleration is heavy (2–3 s to change speed noticeably).
- **Vigor** (0–100): surge drains 12/s, regenerates 6/s when not surging. Breach costs
  35. Riding through a **glassbloom** field restores 40.
- **Breach** (Space, needs 35 vigor, speed ≥ 23): head pitches up, the front ~200 m goes
  ballistic to ~95 m over ~7.3 s, plunges, huge sand burst, 0.8 s of camera shake.
- **Rear** (roar while not ridden): the front 189 m rises, the head about 110 m above the sand.
- Cannot cross rock. Approaching rock it veers and slows; a head-on hit stuns it for
  1.5 s, emits `worm:collide`.

### 3.3 On foot

- WASD relative to camera, mouse look (pointer lock), Shift sprint (stamina 0–100,
  drains 18/s, regen 12/s), Space jump. Walk 5 m/s, sprint 9 m/s.
- Sinks slightly and slows 15% on deep sand vs rock. Slides on slopes steeper than 38°.
- Call: hold F for 1.8 s (three stomps, one every 0.6 s; the third calls), must stand on
  sand at least 40 m from rock. 20 s cooldown. Feet stay planted while stomping.
- Footprints on sand (decals/instanced quads, fade over 60 s).

### 3.4 Summon, mount, dismount

- Call success → Waker spawns 900–1400 m away, out of view where possible, on a line kept
  140 m from rock, and approaches at 32 m/s as a moving swell with dust plume. ETA shown
  subtly (rumble grows).
- About 240 m out it slows to 16 m/s, passes about 45 m beside the player, then circles
  (radius ~150 m, never under 105 m beside rock) at 12 m/s for 90 s before leaving.
- Within 70 m of the saddle: prompt "E — Throw the hooks". Mount takes 2.6 s: a 0.4 s cast and
  tug, then a 2.2 s flight on an arc up to ~20 m above the chord, camera eases to the ride
  camera.
- Dismount: E while speed < 12 m/s. Player slides 1.4 s off the flank and lands at
  saddle + right × (R + 6) (26 m out), on the side with more room from rock. Waker idles
  nearby for 25 s (can remount with E), then dives away.

### 3.5 World and map

Seeded, deterministic, streamed in chunks. The **charted region** is 12 km × 12 km
centred on First Camp; terrain continues beyond it (uncharted, no content).

Regions (low-frequency masks blended, each with its own terrain character):

| Name | Character |
|---|---|
| The Vael Erg | Central sea of big linear and star dunes, 40–90 m high |
| Kessamir Reach | Northern rock highland, strata buttes, hard ground |
| Saltglass Pan | Western flat white salt pan with polygon cracks, fast riding |
| The Ribs | Field of colossal ancient skeleton arcs half buried |
| Ashen Stair | Eastern stepped mesas, dark basalt caps |
| Windcut Narrows | Southern slot canyons between rock walls, sand floor |
| Tharn Hollow | Deep basin with an oasis: palms, dark water, reeds |
| Emberfall Shelf | Red dunes at the south-east edge, dramatic at sunset |

Seven Beacon Spires, one per region except First Camp's home region, each on a rock
plinth: tall slender monolith with a ring; unlit it hums faintly, lit it emits a
vertical beam visible for kilometres. Names: Low Hum, Quiet Tooth, Salt Bell,
Rib Lantern, Ash Choir, Narrow Voice, Ember Reed.

Other points of interest: glassbloom fields (vigor), ruins (weathered arches and
columns), cairns, wrecked caravan frames, palms at the oasis.

**Map (M key)**: full-screen parchment-style map of the charted region, rendered at
startup from the real heightfield and region functions (hill-shaded relief in ink and
sepia, hand-lettered region names, compass rose, scale bar, border). Shows: player
arrow, Waker marker, First Camp, beacons (hollow ring = known but unlit, filled = lit).
Fog of war: areas not yet visited are faded/hatched; revealed in a 350 m radius around
the player (700 m while riding). Beacon locations start unknown except the nearest
one; lighting a beacon reveals the next two. A circular **minimap** (same texture,
rotating, top-right) is on the HUD and can be toggled in settings.

### 3.6 Time, weather, atmosphere

- Day cycle 24 min real time; starts at dawn. Sun, sky scattering, stars, and a large
  ringed planet low on the horizon (original sky landmark). Night is deep blue and
  readable (ring-light), never black.
- Wind has a global direction and gusting strength; it drives ripples, sand streamers
  off crests, cloth, particles and audio.
- Sandstorm every 6–10 min for 60–90 s: visibility drops to ~120 m, wind pushes the
  player, warm monochrome grade, loud. Riding through one is the intended thrill.
- Heat shimmer near the horizon at midday (cheap screen-space distortion, High+).

### 3.7 Controls

| Input | On foot | Riding |
|---|---|---|
| W A S D | Move | W speed up, S slow, A/D steer |
| Mouse | Look | Orbit camera |
| Shift | Sprint | Surge |
| Space | Jump | Breach |
| F (hold) | Stomp to call | Roar (cosmetic, lips open) |
| E | Throw hooks / wake beacon (hold) | Dismount (when slow) |
| M | Map | Map |
| Tab | Toggle minimap | Toggle minimap |
| H | Photo mode (hide HUD, free orbit) | same |
| Esc / P | Pause, settings | same |

Gamepad support is a stretch goal, not in the first release.

### 3.8 HUD and menus

- Title screen: logo "SANDWAKE", slow orbiting vista behind it, Begin / Continue /
  Settings / Credits. Click also unlocks audio.
- HUD (minimal, fades when idle): compass strip top-centre with beacon ticks, minimap
  top-right, vigor arc and speed bottom-centre while riding, stamina arc on foot when
  not full, objective line "Beacons 2 / 7", context prompt bottom-centre.
- Pause/settings: quality (Low/Medium/High/Ultra/Auto), render scale, master / music /
  effects volume, mouse sensitivity, invert Y, minimap on/off, **Use my own music…**
  (file picker), reset progress.
- Type: a refined serif for titles and map lettering, a clean sans for HUD. Web-safe
  stacks only or fonts bundled in the repo under an open licence; no CDN at runtime.

### 3.9 Audio and music

All sound is synthesised with WebAudio. No audio files in the repo.

- Wind bed (filtered noise, gust LFO, wind strength), sand hiss scaled by speed,
  Waker rumble (sub oscillators + noise, distance-attenuated, sidechained into music),
  the stomp (sub thud with a sandy tail), footsteps per surface, hook bite and rope creak, breach
  boom, beacon tones (each beacon a note of one mode; together a chord), UI ticks.
- **Score**: original generative piece: low drone, slow frame-drum pulse, a modal
  reed-like lead that plays sparse phrases; intensity follows state (foot / riding /
  surge / storm / finale).
- **User track**: on start, try `music/soundtrack.mp3` (relative URL; the folder is
  git-ignored, so it exists only on the player's own machine). If it loads, loop it
  instead of the generative score. Settings also has "Use my own music…": the chosen
  file is stored in IndexedDB and reused next visit. While a user track plays, show a
  small credit line in the pause menu and for 6 s on start:
  "Music: <file name> — supplied by the player. © its respective owners. Not
  distributed with Sandwake." A toggle switches back to the original score.

### 3.10 Saving

localStorage: lit beacons, known beacons, fog-of-war mask (compressed), player position,
time of day, settings. Continue restores on foot at the last position.

## 4. Art direction for realism

- Renderer: WebGL2, ACES filmic tone mapping, sRGB output, physically based materials,
  one high-quality sun shadow (cascaded or a camera-following ortho map, PCF soft).
- **Sand**: custom material on the terrain. Albedo from two sand tones mixed by slope,
  height and low-frequency noise per region; wind-ripple normal map (procedural,
  tileable, 1024², oriented to wind, fading on steep lee faces which are smooth);
  macro normals from the heightfield; view-dependent glitter sparkle; soft
  subsurface-style wrap lighting on crests; animated sand streamers blowing off crest
  lines; distance-blended detail so there is no visible tiling.
- **Rock**: triplanar strata material, horizontal banding in reds and ochres, sand
  accumulating on up-facing surfaces, baked-looking ambient occlusion at the base.
- **Waker hide**: ringed hide albedo/normal/roughness generated procedurally. The surface
  must read as ancient and rugged up close: long furrows and polygonal cracking like old
  bark and elephant hide, pits and scars, sand-polished high spots, real geometric relief in
  the rings and grooves (not a smooth tube with a texture), strong normal detail, an
  emissive groove mask for the teal glow, sand packed in the grooves, lying on the back and
  pouring off the flanks. Detail tiers: 2 m from the saddle, 45 m on foot, 1 km far.
- **Atmosphere**: analytic sky with sun disc, height-based exponential fog tinted by
  sun angle, aerial perspective that turns far ridges pale, dust haze, sun shafts
  (High+), subtle bloom, vignette, film grain, gentle colour grade per time of day.
- **Particles**: soft, lit, depth-faded sprites for bow wave, flank spray, dust plume,
  footstep puffs, storm streaks. Budgets per quality preset.
- **Cloth**: verlet sash and robe hem reacting to speed and wind.
- **Camera**: spring arm with terrain collision; ride camera 64–74 m back and 26–30 m up by
  default (mouse wheel blends out to 125–150 m), FOV widens with speed (60°→80°, wide framing
  78°→92°), lags in turns, rolls up to 4°, shakes on surge/breach/collide. (Rough values for
  the 420 m animal; the saddle view and final framings are waker-scale track b.)

Reference mood (qualities only, do not copy any image): low sun through dust, long
shadows, crisp ripple detail in the foreground, dune ridges stacking into haze.

## 5. Tech

- Three.js (latest stable) + Vite, plain JavaScript ES modules, JSDoc types.
- No framework. HUD is DOM + CSS over the canvas.
- Terrain mesh generation in a Web Worker; `heightfield.js` is a pure module imported
  by both the worker and the main thread.
- Tests: Vitest for pure logic (noise determinism, heightfield, worm path follower,
  vigor/ride state machine, beacon placement, fog-of-war mask, save round-trip).
- `vite.config.js`: `base: './'` so the build works at any Pages path.
- CI: GitHub Actions builds, runs tests, deploys `dist/` to GitHub Pages.
- Quality presets control: render scale, shadow size, chunk view distance, particle
  budgets, post effects. Auto preset measures frame time for 3 s and picks.
- Waker scale: one set of shared constants in `src/worm/wormSim.js` (`WORM` length 420 m,
  211 nodes, DS 2 m, saddle 76 m, path 0.5 m × 2048, speeds 8/32/62 m/s, turn radius 95 m;
  `BODY` radius profile; `SCALE` factors from the old 160 m authoring; `AI` distances;
  `MOUNT_RANGE`, `DISMOUNT_OUT`, `BREACH_H`, `REAR_H`). The spine texture is `WORM.NODE` × 3
  RGBA float; the GLSL radius profile is generated from `BODY` (`bodyRadiusGLSL`).
- Debug: `?debug=1` enables an overlay (fps, chunk count, position) and exposes
  `window.__sandwake = ctx` with helpers `debug.teleport(x,z)`, `debug.summon()`,
  `debug.mount()`, `debug.setTime(t)`, `debug.storm()`, `debug.lightAll()`. These are
  required: the reviewer drives the game through them.

### 5.1 Layout

```
index.html
vite.config.js  package.json
public/music/README.md            (everything else in public/music is git-ignored)
src/
  main.js                 boot, context, fixed system order, main loop
  core/  engine.js input.js events.js settings.js quality.js rng.js noise.js save.js debug.js
  world/ heightfield.js regions.js terrain.js terrain.worker.js sandMaterial.js
         rockMaterial.js textures.js sky.js weather.js scatter.js beacons.js glassbloom.js
  worm/  wormSim.js wormMesh.js wormMaterial.js wormFx.js wormSystem.js
  player/ player.js riderMesh.js cloth.js camera.js footprints.js
  game/  ride.js objectives.js tutorial.js flow.js   (flow: startGame/pauseGame/resumeGame)
  fx/    particles.js post.js
  audio/ audio.js synths.js music.js userTrack.js
  ui/    hud.js menus.js map.js minimap.js styles.css
tests/
.github/workflows/deploy.yml
```

## 6. Contracts

### 6.1 Systems

Every system module exports one factory:

```js
/** @param {Ctx} ctx */
export function createXSystem(ctx) {
  return { update(dt, t) {}, dispose() {} };   // dt seconds (clamped to 0.05), t elapsed
}
```

`main.js` creates systems in this fixed order and stores each on `ctx.systems.<name>`:

`input, settings, world(terrain+sky+weather), scatter, beacons, glassbloom, dressing, ambient,
worm, ride, player, camera, footprints, particles, objectives, tutorial, save, audio, hud, menus,
map, post`

Before `scatter` is created, `main.js` computes the set-dressing layout once
(`computeDressingLayout`, pure, ~60 ms), stores it on `ctx.world.dressingLayout` (the dressing
system uses it instead of computing its own) and registers the dressing landmarks and the
glassbloom fields as rock-formation exclusions (`setLandmarkExclusions` in `scatter.js`).
`ambient` calls `weather.lateUpdate(dt, t)` after the sky has written the frame's fog.

`ctx.systems.world` is a composite `{ terrain, sky, weather }` updated in the order weather,
sky, terrain. `post` is last and draws the frame. The map system also drives the minimap
(`ui/minimap.js` exports `createMinimap`). `cloth.js` is used by `riderMesh.js`; the
`worm/*` and `audio/*` sub-modules are wired by `wormSystem.js` and `audio.js`.

The foundation package creates **working stubs** for every module it does not
implement (same exports, no-op bodies), already imported and wired in `main.js`.
Later packages fill in their own files and do not edit `main.js` unless listed.

### 6.2 Context

```js
ctx = {
  renderer, scene, camera,            // three.js
  events,                             // on(name, fn) -> off fn; emit(name, payload)
  input,                              // down(code), pressed(code), released(code),
                                      // held(code) -> seconds, look {dx, dy}, move {x, y},
                                      // locked, requestLock() -> Promise<boolean>, exitLock()
  settings,                           // get(key), set(key, value), on(key, fn)
  quality,                            // resolved preset values (plain object); quality.name
                                      // (= quality.preset) is 'low'|'medium'|'high'|'ultra'
  world: {
    seed,
    heightAt(x, z),                   // metres, deterministic, no allocation
    normalAt(x, z, out),              // THREE.Vector3
    surfaceAt(x, z),                  // 'sand' | 'rock' | 'salt' | 'water'
    rockDistance(x, z),               // metres to nearest rock ground (approximate, >= 0)
    regionAt(x, z),                   // { id, name, index, weights } (shared object, copy to keep)
    wind: { dir: Vector2, strength }, // strength 0..1, updated each frame
    time: { t, paused? },             // 0..1 day fraction; 0.25 sunrise, 0.5 noon; 24 min/day;
                                      // paused on the title screen and in pause (flow.js)
    sunDir: Vector3, sunColor: Color, fogColor: Color, storm: 0..1,
    CHART_HALF: 6000,
    // added by packages (integration):
    stormWarning,                     // 0..1 during the 20 s warning, 1 in a storm (weather)
    stormFog: { density, color },     // fog after the storm terms, this frame (weather)
    windPush: Vector2,                // m/s storm push on a walking player (weather moves the
                                      // player by windPush*dt in 'foot'; player.js does not
                                      // count it as walking)
    dressingLayout,                   // set-dressing layout, computed once by main.js
  },
  state: {
    mode,                             // 'title' | 'foot' | 'mounting' | 'riding' | 'paused' | 'map'
                                      // 'map' is a full pause of the world: Waker, ride,
                                      // player, storm clock and the day clock
                                      // (world.time.paused) all stop while the chart is open
    player: { position: Vector3, velocity: Vector3, yaw, onGround, stamina, surface },
    worm: { present, position: Vector3, heading, speed, vigor, phase,
            saddle: Vector3, saddleUp: Vector3, emergence,
            yawRate, surging, saddleFwd: Vector3, jaw, sub, rear },
            // phase: 'none'|'approach'|'circle'|'ridden'|'idle'|'leaving'|'breach'|'stunned'
            // sub: AI sub-step ('far', 'pass', ...); rear 0..1 (roar rearing); forward of a
            // heading h is (sin h, cos h)
    ride: { phase, t, lean: { lat, lon }, quat, tether: { active, a, b, slack }, mountT,
            lines: [{ set, a, b, slack, tension } x 2] },
    call: { active, t, n, x, y, z },
            // written by ride.js; player.js orients the Caller with quat while riding
    objectives: { beacons: [{ id, name, x, z, known, lit }], litCount, complete },
            // complete: the finale has played (objectives.js; save.apply restores it)
    fog: { w: 256, h: 256, data: Uint8Array, rev },
            // fog of war, created by the map system; 46.875 m cells, 0 unseen .. 255 seen
  },
  systems: {},
  debug,                              // only populated with ?debug=1
};
```

### 6.3 Events

`game:start` `game:pause` `game:resume` `game:complete`
`horn:start` `horn:cancel` `horn:sound {ok, reason}` `call:stomp {n, ok}`
`ride:hooks:set {side}` `ride:hooks:free`
`worm:summoned {eta}` `worm:arrive` `worm:leave`
`worm:surge:start` `worm:surge:end` `worm:breach:start` `worm:breach:land {intensity}`
`worm:collide {intensity}` `worm:roar`
`ride:mount:start` `ride:mount:done` `ride:dismount`
`player:step {surface, sprint}` `player:jump` `player:land {speed}`
`beacon:near {id}` `beacon:wake:progress {id, p}` `beacon:lit {id, litCount, total}`
`bloom:collect {amount}`
`storm:start` `storm:end`
`region:enter {id, name}`
`ui:prompt {id, key, text}` `ui:prompt:clear {id}` `ui:toast {text}`
`music:user {name}` `music:original`
`player:teleport {x, z}` (debug/scripted moves; camera snaps)
`quality:change {…ctx.quality}` `render:resize {width, height, pixelRatio}` (foundation internals)

`game:start` carries `{continued}`.

Added by packages (integration): `ui:photo {on}` (HUD photo mode), `save:loaded {data}` (after
Continue restored state), `map:open` `map:close` (chart shown / hidden; audio plays the paper
sound), `dressing:ready {landmarks}` (dressing layout final; the Waker resets its obstacle
cache), `debug:storm` (fallback of `debug.storm()` when no weather system answers).
`region:enter` is emitted only by `objectives.js` (dominant region held for a moment, on foot
and riding). `player.velocity` stays zero while mounting and riding (the Caller is seated);
consumers that need ride speed use `state.worm.speed` / `heading`.

Systems talk through events and `ctx.state`, never by importing each other's internals.

### 6.4 Foundation APIs (WP0)

- `world/heightfield.js` (pure, also used by the worker and tests): `heightAt`, `normalAt`,
  `surfaceAt`, `rockDistance` (ring search, capped at `ROCK_SEARCH_MAX` = 600 m; call a few
  times per frame at most), `regionAt`, `sampleTerrain` (all layers in one shared object),
  `BEACON_SITES` (`{id, name, region, x, z, y = plinth top, radius}`), `FIRST_CAMP`
  (`{x, z, y, radius, yaw}`), `WATER_LEVEL` (Tharn Hollow oasis), `PREVAILING_WIND`,
  `CHART_HALF`, `WORLD_SEED`. North is -z, east is +x. Budget: `heightAt`/`surfaceAt` cost about
  1 µs each, `normalAt` 4 µs; keep per-frame use to about 1,000 calls in total and bake big
  grids (the map) in a worker or in time-sliced rows.
- Terrain material: `ctx.systems.world.terrain.material.uniforms.uWakePoints.value` is an
  array of 16 `Vector4(x, z, radius, strength)`: a Gaussian bulge of `strength` metres
  (negative digs a trough) plus darker disturbed sand. Zero radius = unused. The shadow pass
  uses `terrain.material.depthMaterial`, which reads the same uniform. `terrain.stats.ready`
  is true once every wanted tile is drawn (wait on it after a teleport before a screenshot).
- Shared procedural textures: `getTerrainTextures()` in `world/textures.js` (ripple, grain,
  rock, salt, strata).
- Atmosphere: every built-in material with `fog: true` gets the height fog. A custom
  `ShaderMaterial` gets it by merging `UniformsLib.fog` and `fogUniforms()` (from
  `world/sky.js`) into its uniforms and including the four fog chunks; `mvPosition` must
  be defined before `#include <fog_vertex>`.
- Lights: `ctx.systems.world.sky.sun` (DirectionalLight with the camera-following shadow;
  the planet ring-light at night) and `.hemi`. `ctx.systems.world.weather.startStorm()`.
- Particles: `ctx.systems.particles.emit(type, position, velocity, opts)`, types `dust`,
  `spray`, `plume`; `register(type, def)` adds more. Footstep puffs are already wired.
- Camera: `ctx.systems.camera.setMode(foot|ride|mount)`, `.shake(amount)`, `.yaw`.
- Flow: `startGame(ctx, {x, z, yaw, continued})`, `pauseGame(ctx)`, `resumeGame(ctx)` in
  `game/flow.js` (call start/resume from a user gesture for pointer lock). The `menus.js`
  stub starts on the first click; WP3 replaces it.
- Debug placeholders: a system that implements `summon`, `mount` or `lightAll` assigns
  `ctx.debug.summon = ...` (etc.) in its factory when `ctx.debug` is non-null.
- Quality: `ctx.quality` is mutated in place; listen to `quality:change`. Key budget tables
  on `ctx.quality.name`.
- Caller figure: `createRiderMesh(ctx)` returns `{ group, update(dt, t), sockets, dispose }`;
  `player.js` positions and yaws `group` from `state.player` in every mode except title,
  paused and map (ride.js writes `state.player` while mounting and riding).
- Pause: `resumeGame` resolves once pointer lock is granted (stays paused if the browser
  refuses); with `?debug=1` it resumes at once. The day clock, storm timer, particles and
  the figure freeze while paused.
- Build: `vite.config.js` deletes everything in `dist/music/` except the README after a
  build, so a local build never ships the player's own track.

### 6.5 Package APIs (as merged)

Settings keys (`core/settings.js`): `quality`, `renderScale`, `masterVolume`, `musicVolume`,
`sfxVolume`, `mouseSensitivity`, `invertY`, `minimap`, `hudScale` (0.8..1.4), `reducedMotion`
(`'system'|'on'|'off'`), `musicSource` (`'auto'` = the player's track when one exists,
`'original'` = the score). `menus.js` also sets the derived `reducedMotionResolved` boolean.
(The foundation's `useUserMusic` boolean was removed; audio reads `musicSource`.)

- **worm** (`ctx.systems.worm`): `spawnApproach(target, {distance?, sandOnly?}) -> boolean`,
  `spawnNear(center, dist)`, `setPhase`, `setRidden`, `addVigor`, `remove`; read-only `sim`,
  `spine`, `tSpine`, `rig`, `realMesh`. The sim senses "blocked ground" as rock ground plus
  dressing obstacles at least 10 m tall (`dressing.obstaclesNear(..., minHeight = 10)`, rib
  feet), capped at 250 m; `sim.resetRockCache()` clears its distance cache. Mesh, material
  and FX (`createWormMaterial`, `createWormMesh` with `writeSpine`, `createWormFx`) are driven
  only by `wormSystem.js`; shadow proxies use render layer 7 on the sun's shadow camera.
  Particle types `waker-spray`, `waker-crest`. Scale contract: `wormSim.js` exports `WORM`,
  `BODY`, `SCALE`, `AI`, `bodyRadius`, `bodyRadiusGLSL`, `speed01`, `turnRateAt`,
  `MOUNT_RANGE` (70), `DISMOUNT_OUT` (R + 6), `BREACH_H` (95), `REAR_H` (110); the spine
  (`spine`, `tSpine`) is `WORM.NODE` (211) × 3 RGBA; the frustum test is a sphere of
  `LENGTH + 30` m on the head; summons spawn `AI.SPAWN_MIN`–`SPAWN_MAX` (900–1400 m) out.
  Map and minimap draw the body at true length from `spine` (`glyphs.wakerBody`).
- **ride** (`ctx.systems.ride`): `machine` (with `summonFailed()`), `summonNow({distance})`
  (default 230 m), `mountNow()` (spawns a Waker circling at `AI.ORBIT_R` if none). Hook
  range `MOUNT_RANGE` (70 m), `MOUNT_TIME` 2.6 s, `DISMOUNT_TIME` 1.4 s. Prompts `ui:prompt` ids `tether` and `dismount` (key E); the call (F held, three stomps) emits `horn:start` / `call:stomp` / `horn:cancel` / `horn:sound`.
  Every failed call toasts its reason (tutorial or not); the HUD shows a `horn` prompt with the
  hold ring while F is held. E does not dismount for the first 2 s of a ride (or until the
  Waker has passed 12 m/s). A call while the Waker is idle, circling or leaving-but-up turns it
  back for a pass beside the Caller (`worm.setPhase('approach', {recall: true})`); one that is
  already diving is replaced once it has gone. A circling or idle Waker slows to 1 m/s and
  holds its visit clock while the Caller, off the middle of the ring, is within 140 m of the saddle (after the first 10 s
  of the circle); past `CHART_HALF + 300` m it turns back toward the centre. A head shoved
  against rock levers itself round at up to 0.25 rad/s whatever its speed (contact pivot).
- **camera**: `yaw` and `pitch` are settable; `camera.ride` exposes `orbitYaw`, `orbitPitch`,
  `zoom`, `mouseIdle`; `shake(amount)` feeds a shared trauma model.
- **weather** (`ctx.systems.world.weather`): `startStorm()`, `triggerStorm(duration = 75,
  warning = 0)`, read-only `schedule` (`phase`, `countdown`, `storm`, `warning`, `windBoost`,
  `duration`), `push`, `lateUpdate(dt, t)`, `afterSky()` (main.js calls it after the sky:
  dims sun and ambient under an approaching wall). Storms pause outside foot/mounting/riding and are
  held off for 180 s after `game:complete`. Particle types `spindrift`, `devilDust` (ambient).
- **beacons**: `spires` (read-only `{id, x, y, z}`), `lightAll()`, `lightBeacon(id)`. Visuals
  follow `state.objectives.beacons` every frame (restored beacons show lit at once).
- **glassbloom**: `fields` (`{x, z, r, region, charge}`); `bloom:collect {amount: 40}` is
  applied to the Waker's vigor by `wormSystem.js`.
- **objectives**: `serialize()` -> `{lit, known, complete}` (`complete` only once
  `game:complete` has fired), `restore(data)` (starts the finale if every spire is lit but it
  never played). Objectives owns `lit`, `known` and `litCount`: `beacons.lightBeacon` only
  emits `beacon:lit`. The save stores `beacons.complete` and restores through these. A toast
  says so once when the Caller leaves the charted square.
- **dressing**: `landmarks` (`{type, symbol, x, z, r, yaw, seed}`; types skeleton, ruin, cairn,
  wreck, oasis), `whenReady` (Promise of the landmarks), `layout`, `ready`,
  `obstaclesNear(x, z, r, out, minHeight = 0) -> count` (writes x, z, r triples). Pushes the
  player out of its colliders on foot.
- **scatter** (rocks): `rockMaterial`, `landmarks` (rock formations: butte, spire, fin, tower,
  arch), `obstaclesNear(x, z, r, out)` (`{x, z, r}` objects), `brinePools`, `groundAt(x, z)`
  (walkable ground: the highest of the heightfield, the rock pavement and formation talus
  aprons; the player, the foot camera and `debug.teleport` stand on it). Pushes the player
  out of rock colliders. Streams around First Camp while on the title, and runs one long
  slice on the first frame after an arrival (Begin, Continue, teleport).
- **glassbloom fields** are computed once by main.js (`world.bloomFields`), clear of the
  dressing landmarks (`computeBloomFields(world, seed, avoid)`).
- **map** (`ctx.systems.map`): `open()`, `close()`, `isOpen`, `progress`, `getFog()` ->
  `{w, h, bits, version}`, `setFog(w, h, bits)`, `encodeFog()` / `loadFog(str)`. The sheet is
  centred where it fits and never hangs off the view; pan keys already down when it opens are
  ignored until released; 52 px are kept free under it for the key-hint bar. The chart and
  minimap mark dressing landmarks (by `symbol`) and glassbloom fields (`mapLandmarks`). The
  minimap mounts in the HUD's `#hud-minimap`; the HUD owns Tab. The survey runs in module
  workers (`ui/map-survey.js`).
- **audio** (`ctx.systems.audio`): `ready`, `ui(name)` (`hover|select|back|slider|map`),
  `play(name, opts)`, `credit` (PLAN 3.9 line or null), `music`, `userTrack` (`name`,
  `playing`, `available`, `credit`, `pickFile()`, `useFile(file) -> Promise<boolean>`,
  `remove()`), `pickUserTrack()`, `removeUserTrack()`.
- **save** (`ctx.systems.save`): `has()`, `load()`, `apply(data)` (restores beacons, the
  finale flag, fog via `map.setFog`, tutorial, time, then `startGame({continued: true})` and
  `save:loaded`), `saveNow(reason)`, `clear()`. Saved under `sandwake:save`.
- **tutorial**: `getState()`, `setState(state)`.
- **debug** additions (`?debug=1`): `storm(duration, warning)`, `wind(strength|null)`,
  `calm()`, `dustDevil(distance)`, `summon({distance})`, `lightBeacon(id)`, `wakeProgress`,
  `audioCheck()`, `audioMeter(on)`, `audioScene(name)`, `ui.*` (incl. `ui.clear()`: drop every
  card, toast and prompt), `map.*` (incl. `map.sheetRect()`), `dressing.*`, `rocks.*`.

## 7. Work packages

Coders: Claude Opus. Planning and review: Claude Fable.

**WP0 — Foundation** (one coder, first, alone)
Scaffold, engine, input, events, settings, quality, noise, heightfield + regions,
terrain streaming with worker, sand material and procedural textures, sky and day
cycle, fog, post chain, on-foot player controller with a placeholder figure, camera,
debug API, stubs for everything else, tests for pure logic, deploy workflow.
Done when: `npm test` and `npm run build` pass, and walking the desert on foot
already looks and feels good.

Then three coders in parallel, each owning its files only:

**WP1 — Waker and riding**
Owns `src/worm/*`, `src/game/ride.js`, and may edit `src/player/camera.js`,
`src/player/player.js`, `src/world/sandMaterial.js` (wake displacement uniforms),
`src/fx/particles.js`.

**WP2 — Caller, world content, map**
Owns `src/player/riderMesh.js`, `src/player/cloth.js`, `src/player/footprints.js`,
`src/world/scatter.js`, `src/world/rockMaterial.js`, `src/world/beacons.js`,
`src/world/glassbloom.js`, `src/world/weather.js` (storms), `src/game/objectives.js`,
`src/ui/map.js`, `src/ui/minimap.js`.

**WP3 — Audio, HUD, menus, saving, tutorial**
Owns `src/audio/*`, `src/ui/hud.js`, `src/ui/menus.js`, `src/ui/styles.css`,
`src/game/tutorial.js`, `src/core/save.js`, `index.html`, `README.md`, `LICENSE`,
`public/music/README.md`.

**Review** (Fable): read the diff, run tests and build, play it in a browser through
the debug API, screenshot each state, list defects, send fixes back to Opus coders.

## 8. Definition of done

- Live on GitHub Pages; loads and plays from the link.
- Full loop works: call → arrive → hooks → ride → dismount → wake beacon → finale.
- Map and minimap work with fog of war.
- 60 fps at Medium on a mid laptop GPU; no hitching when chunks stream.
- No console errors. Tests and build green in CI.
- Nothing in the repo or on the live site that is someone else's IP.
