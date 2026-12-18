# Storm and wind realism: direction for the look/weather track

Scope: the sandstorm front, the air inside a storm, blowing sand on the ground, crest streamers,
and what the wind does to the light and to the Caller. This file is direction only; the build
happens on branch `look/weather`.

Files the build may touch: `src/world/weather.js`, `src/fx/particles.js` (exported API unchanged),
new files under `src/world/weatherLook/`, `tools/views/weather.json`,
`tools/views/look-weather.json`, weather tests, `docs/notes/look-weather.md`. Everything else is
read only; section 6 gives the interface and the fallback wherever the storm needs something from
a file it does not own.

The bar (owner): "make all super realistic like playing premium game like super realistic".
Anything that looks procedural, flat, toy-like, tiled or plastic is a fault. All art stays
procedural and original.

Evidence used: the ten captures `wx-*.png` in `integration/shots`, the code at commit `c7720c7`,
and two CPU-only checks of the heightfield (crest detection at the streamer view; heightAt timing).
Where a cause was measured it says "measured"; where it is read from the code it says "code".
Nothing here was verified by a new GPU capture; the cost figures in section 5 are estimates until
the perf views in section 7 are run.

---

## 1. What the real thing looks like

### 1.1 The front (a haboob)

A haboob is the dust lifted by the gust front of a storm outflow: a density current of cold air
that runs along the ground and throws up everything loose. What matters for the picture:

- **Size.** 300 m to more than 1 km tall, tens of kilometres wide. From the ground it never has
  ends: it spans the whole upwind horizon and both sides curve away into haze.
- **Speed.** 10 to 28 m/s (35 to 100 km/h). At 2 to 3 km it seems not to move at all; only the
  texture boils. Big is slow: a 300 m billow takes a minute or more to turn over.
- **Shape.** One connected mass. The leading surface is a *nose* a little above the ground
  (surface drag holds the foot back), near vertical or overhanging low down, leaning back with
  height. Along the front the face is cut into *lobes and clefts* a few hundred metres wide. The
  upper surface carries billows that roll backward over the top. The crown is cauliflower: crisp
  against the sky, bulging, with deep self-shadowed creases. The lower third is denser, smoother
  and darker, with ragged skirts and streaks at the foot where the surface wind is already
  stripping the sand.
- **The air ahead is clear and often still.** There is no long pre-haze. The change is abrupt:
  wall, then wind, then dark, within some tens of seconds.

| Distance | What you see |
|---|---|
| 3 km and more | A low tan band on the upwind horizon, taller than any dune, pale and hazed toward the sky colour, top edge lumpy but soft. No visible motion. |
| 1 to 2.5 km | A wall. Crown billows resolve, lit on the sun side with shadowed creases; the base is a darker, flatter band that dunes stand in front of. It fills 10 to 30 degrees of elevation and all of the horizon on that side. |
| 300 m to 1 km | It towers. Lobes and clefts read as relief with real parallax; the foot rolls; streamers of sand run along the ground ahead of it; the crown leans over you. |
| Under 300 m | It is overhead. The sky upwind is gone; a shrinking strip of clear sky remains downwind. When the canopy crosses the sun the light drops in about a second. Then the wind and the sand arrive. |

| Time of day | Front lit by the sun (sun behind the viewer) | Sun behind the front |
|---|---|---|
| Noon | Pale tan to ochre crown, a little greyer and less saturated than the sand under it; brown-grey shadowed creases; darker base. | Dull brown-grey wall, thin bright rim on the crown, the sun becomes a pale disc and goes out. |
| Golden hour | Orange-gold crown faces, purple-brown shadowed folds, strong relief. The most dramatic case. | Dark red-brown silhouette, burning rim, shafts between crown lobes. |
| Dusk | Rose-brown, low contrast, the top still catching light after the ground is in shade. | Near-black wall against the afterglow. |
| Night | A darker mass that takes the stars and the ringed planet away from the horizon upward; no detail. Inside: black, 20 to 60 m of sight. |

### 1.2 Inside the storm

- **The air is not one colour.** It is brightest toward the sun (a broad glow, sometimes a dull
  pale disc with no rays, appearing and vanishing as density changes), darker and redder away from
  it, and usually lighter overhead than at the horizon because the dust column is shorter upward.
  Colour runs yellow-ochre (thin) to orange-brown to deep red-brown (thick).
- **Light is diffuse.** Cast shadows are gone or barely there. Nothing sparkles. Near objects are
  low in contrast, not black cut-outs.
- **It streams.** Everything visible in the air is stretched along the wind: sheets and streaks,
  5:1 to 20:1, moving at wind speed, densest in the lowest two metres. Nothing is a round puff.
  Smoke rises and curls; blowing sand runs flat and fast.
- **It breathes.** Sight swings between about 30 m and 300 m in bands a few seconds long. Dunes
  and rocks 50 to 150 m away appear as soft silhouettes in a lull and vanish in the next band. The
  light dims and reddens as a dense band passes. That swing, plus near layers crossing the screen
  faster than far ones, is the depth cue.

### 1.3 Blowing sand on the ground (saltation)

- Above a threshold wind (about 5 to 6 m/s) sand grains hop along the surface. Nearly all of the
  mass moves in the lowest 10 to 30 cm; in a storm the layer thickens to 1 to 2 m.
- It does not move as a uniform carpet. It runs in **streamers** ("sand snakes"): sinuous bands
  roughly 0.2 to 1 m wide, metres to tens of metres long, aligned with the wind, sliding
  sideways, forming and dying in seconds. They hug the surface, climb windward slopes, thicken
  toward crests and are absent in the dead air just under a slip face.
- From above in front light they are a faint pale veil that softens the ripples. At grazing angles
  and against the light they are bright and obvious. In a dune's shadow they are dull grey-blue.
- Around an obstacle the sheet parts: a clear wedge in the lee, brighter streams round the sides.
  Sand comes off the downwind edge of the obstacle in a short trail.
- After minutes of it: ripples are softened and re-cut, prints are gone, small drifts lie in the
  lee of every stone, a paler veneer of fresh fine sand covers the surface.

### 1.4 Crest streamers

At a sharp crest the flow separates. The sheet climbing the windward side shoots off the lip as a
plume: 0.2 to 2 m thick, launched nearly level, carried 3 to 15 m while it sinks onto the slip
face. Along the crest it is one ragged curtain that pulses with the gusts, not separate jets.
Seen against sunlit sand from the windward side it is nearly invisible. Seen against the shaded
slip face or the sky, with the sun behind it, it is the brightest dust in the frame, and it goes
dark where it sinks below the crest's own shadow line.

---

## 2. Faults in the captures and their cause in code

`W` = `src/world/weather.js`, `A` = `src/fx/ambient.js`, `S` = `src/world/sky.js`,
`L` = `src/world/lightTable.js`, `P` = `src/fx/post.js`.

### 2.1 The wall (`wx-storm-wall`, `wx-storm-wall-near`)

| # | Fault seen | Cause |
|---|---|---|
| W1 | The crown is a row of separate balls; sky shows between them. | (code) The wall is about 236 camera-facing discs (`buildWallLobes`, W:644). Each fragment discards outside its circle and fades from half radius (`1 - smoothstep(0.25, 0.9, r2)`, W:530), so the opaque core of a lobe is half its diameter. Crown lobes are 120 to 240 m wide at 65 m spacing but scattered over 180 m of depth and about 100 m of height; the 34 sub-lobes have 11 to 24 m opaque cores at 76 m spacing. They cannot join. |
| W2 | An arc of puffs floats in clear sky above the mass. | (code) The crown line reaches about 580 m (`crown(u)`, W:647) but the upper body row is capped at 280 m (`Math.min(crown(u) - 120, 170 + 110 * rand())`, W:671) and the curtain behind it is opaque only to about 60% of 190 to 260 m (W:605 to 611). Where the crown is high there is a gap of 100 to 180 m with nothing in it. |
| W3 | Every lobe is lit as its own ball; rows show as bands of fixed brightness. | (code) Each billboard uses a sphere normal (W:535) blended toward one mass normal, and self-shadow is a constant per row (`shade` 0.42, 0.5, 0.62, 0.8, 1.0). No light is ever blocked by the dust actually in the way. |
| W4 | Flat, saturated terracotta, darker and far more orange than the sand it came from. | (code) `uAlbedo` `#B07A4A` (W:882) times fixed row shades. Real lit dust is close to the sand's own colour, a little paler and greyer. |
| W5 | The wall ends inside the frame on the right. | (code) Half width 1300 m (`HALF`, W:645, 873), bowed back 186 m at the ends and faded over the last 20%. At 1.1 km the solid part ends about 40 to 45 degrees off axis; the lens shows 45.7 degrees each side. |
| W6 | Reads as a small, fast object. | (code) `WALL_SPEED` 75 m/s (270 km/h), height about 390 to 580 m, visible only during the 20 s warning. Motion is each lobe swelling 6% and bobbing 10 m on a sine (W:1022, 1028): balloons, not a rolling front. |
| W7 | The player's machine never shows a wall at all. | (code) `BUDGET.low.wall` and `BUDGET.medium.wall` are `false` (W:59 to 64). Intel UHD runs Low or Medium. |
| W8 | The whole landscape dims evenly as the wall nears. | (code) `afterSky()` scales the sun by `frontShade` from 1100 m out (W:1014, 1086). The real change is a moving edge: clear, then dark. |

### 2.2 Inside the storm (`wx-storm-inside`, `-inside-medium`, `-downwind`, `-night`, `-clearing-dusk`)

| # | Fault seen | Cause |
|---|---|---|
| I1 | The air is one flat brown in every direction, sky included. | (code) Storm sets zenith, horizon and sun-side horizon to one colour (sun side only 15% brighter; L:207 to 222). Fog in-scatter is that colour with a narrow sun term (`swIn`, S:115). The dome is mixed 85% to the horizon colour and the sun disc is removed (S:274, 279). Nothing varies with direction or height. |
| I2 | Dark smoke-like blotches hang in the air. | (code) Two sources. The 16 to 60 billows are round billboards 5 to 58 m across shaded `fogColor * mix(0.6, 1.2, lit)` with a darkened core (`- 0.45 * d`, W:461 to 464). The air slices paint `fogColor * mix(1.06, (0.62, 0.56, 0.5), dens)` (W:389): denser means darker. Dust that is denser scatters more light, it does not absorb it. Both noise fields are isotropic (about 20 m blobs, `smoothstep(0.38, 0.72)` islands, W:373 to 375), so nothing is stretched along the wind. |
| I3 | No depth: nothing between the Caller and a wall of fog. | (code) Fog is 2.5e-2 at full storm (L:209), about 150 m of sight, constant except a 42% global pulse (W:259). Slices sit at fixed 9 to 90 m with 0.42 peak alpha. No band ever thins enough to show the mid-ground, and no layer stands between camera and Caller. |
| I4 | Sand in the air reads as white glitter dashes on the ground. | (code) Streaks are 0.25 to 0.6 m long and 4 to 12 mm wide (W:715 to 716), lit with full sand albedo, spread through a 30 m box, hidden when looking along the wind (`alongFade`, W:306) and above the eye line (`skyFade`, W:308). At 10 to 30 m they are one-pixel pale dashes. |
| I5 | The ground is untouched: crisp ripples, sparkle, a long hard shadow under the Caller. | (code) Nothing in the storm draws on the ground beyond 65 m wisps. Ripple contrast, glitter and the cast shadow belong to `sandMaterial.js` and the shadow systems; the table leaves 15% shadow strength and the far terrain shadow is not scaled by the storm at all. |
| I6 | The Caller is a black cut-out. | (code) Key at 25%, bounce computed from that key (L:225 to 230), and no dust between camera and figure. |
| I7 | Dusk clearing: white brush strokes on the dunes, dark boxes in the air. | (code) Wisps mix to `fogColor * 1.18` at 60% of storm (A:389), brighter than anything else at dusk; the dark shapes are the billows of I2 at their fade-out. |
| I8 | Everything is one hue. | (code) The post grade pulls 60% toward a single tint (`uStorm = storm * 0.6`, P:166, 363 to 364) on top of the already single-coloured air. |
| I9 | Night storm is a flat dark field. | Same as I1 at night scaling (S:441 to 449). Acceptably dark, but with no gradient toward the ring-light and no visible near sheet. |

### 2.3 Wind without a storm (`wx-crest-streamers`, `wx-golden-drift`, `wx-dust-devil-noon`)

| # | Fault seen | Cause |
|---|---|---|
| C1 | No streamers in the streamer view. | (measured) The view stands at (-1207, -1275) looking exactly upwind (`forward . wind = -1.00`) at a broad swell: 16 m of rise over 240 m, skyline radius of curvature about 200 m. `isCrest` (A:766) needs 0.2 m of drop within 4 m (radius under 40 m), so the skyline is not a crest. The probe does find crests (629 hits in 4000 probes, nearest in the view cone 44 m), so streamers are spawned; they are not seen for the reasons below. |
| C2 | Streamers seen along the wind vanish. | (code) Looking along the wind the ribbon switches to a horizontal sheet along the crest (A:422) with no vertical extent beyond its own arc: it is edge-on to the camera. |
| C3 | Streamers and wisps over lit sand cannot be seen. | (code) `dustCap` (A:230) limits airborne sand to 1.3 times flat lit sand of the same albedo, and the albedo is the sand's. Over sunlit sand the contrast is about zero by construction; backlit, the forward lobe is clamped by the same cap, so "brightest dust in frame" cannot happen. |
| C4 | Streamers are patches, not a curtain along the crest. | (code) Noise is seeded per instance (`vSeed`, A:456), so neighbours never line up. At most 56 instances, 3.5 m apart, placed by random probing. Crosswind ridges also count as crests, where the wind blows along the edge and nothing should peel off. |
| C5 | `wx-golden-drift` shows no drift at wind 0.8. | (code) Wisps live within 48 to 70 m, are capped like C3, and fade when not seen side-on. The frame looks down a slope at ground beyond that range. |
| C6 | The dust devil is a flat brown ribbon with a painted texture. | (code) One camera-facing strip with a scrolled noise (A:478 to 557). Not in this track's files; see item 10. |

### 2.4 Nothing hits the ground or the character

No near-ground sheet exists anywhere (the saltation veil of bible 2.7 was requested from the sand
owner and never built). Nothing is emitted at the Caller. The cloak does answer the wind
(`cloth.js` adds `12 * storm` and reads `wind.strength`) but on its own private gust sine, so it
never moves with a gust the player can see. Footprints fill faster (exists). There is no deposit.

---

## 3. Design in one page

One physical picture drives every part, so the parts agree:

1. **One gust field.** A small tiling texture sampled along the wind gives a 0..1 band density at
   any world point. The CPU reads the same texels for the player's position. Fog density, slice
   opacity, sheet opacity, plume strength, key dimming, the cloak and the audio all follow it.
2. **One light model for dust.** Dust is lit like the sand it came from: sun times a phase
   function (broad forward lobe) times what the terrain and the dust itself let through, plus sky
   and ground ambient. Denser is brighter toward the light and more opaque, never darker paint.
3. **Volume without volume cost.** The wall is ray-marched, but into a small wall-space texture a
   few thousand texels per frame; the screen only pays one or two fetches per pixel. The storm air
   is a few view slices through one wind-aligned field. The ground sheet is two or three
   terrain-hugging shells. No full-screen ray march, no half-resolution target (this track cannot
   add a pass to `post.js`).
4. **Ground height on the GPU.** A small camera-centred height texture, filled from `heightAt` a
   few rows per frame, lets shells hug the terrain, sprites fade softly into the ground and plumes
   stay above the slip face without a scene depth texture.
5. **Removal pays for addition.** The billows and the dark slices go. On every tier the storm must
   cost no more inside the storm than it does now (section 5).

New modules (all under `src/world/weatherLook/`), created and driven from `weather.js` through four
calls only (`create`, `update`, `afterSky`, `lateUpdate`, plus `dispose`):

| File | Holds |
|---|---|
| `tiers.js` | The per-preset table of section 5. Pure. |
| `dustKit.js` | Shared uniforms (sun, ambient, wind, flow phases, storm look), GLSL chunk (phase functions, `dustLit`, noise fetches, ground-window fetch, far-shadow call), material factory, noise bakes. |
| `gustField.js` | Gust texture bake, CPU sampler, GLSL twin. Pure core. |
| `groundWindow.js` | Camera-centred terrain height texture, two levels. Pure addressing core. |
| `haboob.js` | Front model (pure), bake pass, shells. |
| `stormLight.js` | Pure functions from storm state to key, ambient, fog and exposure terms. |
| `stormSky.js` | Storm sky shell: canopy edge, gradient, sun smear, overhead streaming. |
| `stormAir.js` | Streaming view slices. |
| `saltation.js` | Ground sheet shells and the wake round the Caller. |
| `crests.js`, `crestPlumes.js` | Brink finding (pure) and the plume sprites. |
| `grains.js` | Lens specks, streak ribbons, grit off the Caller. |
| `index.js` | `createWeatherLook(ctx, api)`; owns order, tier switching, hiding of superseded meshes. |

Existing `weather.js` visuals: the billows (`storm-volumes`), the air slices (`storm-air`) and the
lobe wall (`storm-wall`, body and lobes) are removed once their replacements pass. The scheduler,
wind model, push, fog publication, events and every exported function stay.

Render order (all `transparent`, `depthWrite: false`): storm sky shell -999 (dome is -1000); wall
shells 8; saltation shells 9; crest plumes 9; air slices 10, far to near; particles 10 (existing);
streak ribbons 11; lens specks 12; nearest air slice 13.

---

## 4. Ranked build list

Rank is payoff for the owner's eye per unit of cost and risk. Items 0 to 3 are the storm; without
them nothing else matters.

### Item 0. Foundations (needed by everything)

**Noise assets** (`dustKit.js`), all tiling, all baked once:

- `uVol`: 64^3, RG8. R = billow: `1 - worley` fBm, three octaves, tiling (cauliflower). G = value
  fBm for warping and erosion. About 150 ms of CPU: bake four z-slabs per frame during the title,
  never in one go. The first storm cannot start before 480 s.
- `uFlow`: 256^2, RG8. R = ridged fBm (streamer cores), G = soft value fBm. Under 15 ms.
- `uGust`: 64 x 64, R8, smooth value noise. Kept as a `Uint8Array` too for the CPU sampler.

**Gust field** (`gustField.js`). Wind-aligned coordinates at world point `p`:
`s = dot(p.xz, W)`, `r = dot(p.xz, Wperp)`.

```
gust(p) = smoothstep(0.30, 0.78, tex(uGust, vec2((s - uFlowGust) / 768.0, r / 1536.0)).r)
```

`uFlowGust` is integrated on the CPU (`+= (10 + 12 * wind.strength) * dt`, wrapped at 768 m),
never `time * speed`. The CPU sampler does the same bilinear lookup on the byte array. Publish
`ctx.world.wind.gust` (0..1 at the player) every frame.

**Ground window** (`groundWindow.js`). Two square height textures centred on the camera, stored
toroidally (texel `(i, j)` holds world cell `(i, j)` modulo 128, `RepeatWrapping`, so moving the
camera rewrites only the cells that enter):

| Level | Texels | Cell | Covers |
|---|---|---|---|
| near | 128^2 | 0.5 m | 64 m |
| far | 128^2 | 2.5 m | 320 m |

Format `R32F` with linear filtering when `OES_texture_float_linear` exists, otherwise `R16F`
holding `height - base` (base = ground under the camera snapped to 16 m; pass `base` as a uniform).
`heightAt` was measured at 1.2 microseconds a call: a full level is 20 ms, so fill at most 128
(Low), 256 (Medium) or 512 (High) cells per frame, nearest first; riding at 28 m/s needs about one
near row per frame (0.16 ms). On `player:teleport` mark both levels empty and let dependants fade
in as coverage returns. GLSL: `float groundH(vec2 xz)` picks the near level inside 28 m of the
camera, the far level outside, with a 4 m cross-fade; outside 150 m it returns the far value and a
validity of 0.

**Dust lighting** (`dustKit.js` GLSL):

```
// albedo: sand albedo desaturated 15% and lifted 5%. n: the surface the light sees (up for sheets).
vec3 dustLit(vec3 albedo, vec3 rd, float sunVis, float thick) {
  float mu = dot(rd, uKeyDir);
  float fwd = hg(mu, 0.70);                       // Henyey-Greenstein
  float ph = mix(0.28 + 0.9 * fwd, 0.32, thick);  // thin dust: forward lobe; thick: near-diffuse
  vec3 amb = mix(uGroundAmb, uSkyAmb, 0.65);
  return albedo * (amb + uSunCol * sunVis * ph) * 0.3183;
}
```

`sunVis` is the product of the far terrain shadow at the point (`sandwakeTerrainShadow(worldPos)`
from `ctx.world.farShadow.glsl`, uniforms merged by reference, with `sandwakeTsLift` set to the
height above ground) and the storm's own `sunCover` (item 2). Brightness limit replaces `dustCap`:
at most 1.15 times flat lit sand when `mu < 0.5`, rising to 2.2 times at `mu = 1` while the sun is
up; at night the limit stays 1.15 times the ring-lit sand. All dust writes premultiplied alpha,
and applies the fog chunk before multiplying by alpha.

Cost: Low keeps only the far ground level and skips `uVol` detail lookups (see tiers).

### Item 1. The front: one towering rolling mass

**Scale and timing** (constants in `weather.js`; the 20 s warning, 12 s ramp and every event stay
as they are):

- `WALL_SPEED` 75 -> 28 m/s. New `APPROACH` = 90 s: `wallDistance()` returns a finite distance
  from 90 s before the ramp, so the front is on the horizon long before the warning sounds. Start
  distance `min(28 * 97, 0.8 * quality.viewDistance)` (2.56 km on Low).
- Height `H0` = 620 m, crown varying +-22% along the front. Drawn half width 4200 m, bowing back
  `0.00007 * u^2`; alpha falls to 0 over the last 900 m and the haze does the rest. The ends are
  never inside a frame.

**Density field** in front coordinates `u` (along the front), `d` (upwind, behind the nose line),
`x = h / H(u)`:

```
H(u)     = H0 * (0.82 + 0.36 * n1(u / 900))
face(u,x) = H * (x < 0.14 ? 0.6 * (0.14 - x)            // foot held back
                          : 0.9 * (x - 0.14) * (x - 0.14))   // leaning back with height
          - lobeAmp(x) * (ridged(u / 420) * 90 + ridged(u / 170) * 35)   // lobes and clefts
lobeAmp(x) = smoothstep(0.02, 0.25, x) * (1 - 0.5 * x)
hull   = sat((d - face) / 40) * sat((face + 320 - d) / 80) * sat((1.05 - x) / 0.12)
billow = 0.65 * vol.r(q / 260) + 0.35 * vol.r(q / 85)        // q = (u, 0.8 h, d) + flow, warped by vol.g
erode  = mix(0.15, 0.75, smoothstep(0.1, 0.9, x))            // smooth dense base, cauliflower crown
rho    = sat((hull - erode * (1 - billow)) / (1 - erode)) * mix(1.6, 0.8, x)
```

Motion: the coarse octave drifts up and back at 3 m/s, the fine octave at 6 m/s, the warp
amplitude breathes over 40 s. Offsets wrap at the noise period. Nothing else moves; the front
itself advances as a whole.

**Bake** (`haboob.js`): render the field into a wall-space texture, `u` across (period 2560 m,
`RepeatWrapping`), `x` up (0 to 1.15). For each texel march along `+d` from `face - 70 m`:

```
for each step (ds = 24 m):
  rho  = density(p)
  tSun = exp(-kS * (density(p + Lw * 30) + 2 * density(p + Lw * 90)))   // Lw: sun in wall coords
  sun  += T * rho * tSun * (1 - exp(-3 * rho)) * ds      // powder term: dark creases toward the viewer
  amb  += T * rho * mix(0.35, 1.0, x) * ds               // less sky low down
  dep  += T * rho * (d - d0) * ds
  T    *= exp(-kV * rho * ds);  if (T < 0.03) break
out = (sun, amb, dep / max(1 - T, 1e-3) / 320, 1 - T)     // RGBA8, linear, bilinear
```

Per-texel start jitter from a fixed hash (never animated). The bake is a `ShaderMaterial` quad
drawn into a `WebGLRenderTarget` from `update()`: save and restore the renderer's target, viewport
and `autoClear`. Only a vertical strip of the texture is redrawn each frame (a strip quad in clip
space), so the whole texture refreshes every 8 to 16 frames; that is fast enough because the
field turns over in tens of seconds. The bake runs only while the front is visible.

**Shells**: a grid strip (160 columns denser toward the centre, 14 rows) placed on `face(u, x)`,
pushed back in the vertex shader by the baked depth so lobes are real geometry against the dunes.
Extra shells sit 35 m and 80 m deeper and show only where the baked depth is at least that far:
real parallax between lobe fronts and clefts when the camera moves. Fragment:

```
b   = texture(uBake, vec2(u / 2560.0, x / 1.15))
a   = b.a                                                   // Low
a   = smoothstep(0.08, 0.5 - 0.3 * x, b.a - eAmt(x) * vol.r(detail))   // Medium+: crisp eroded crown
col = alb(x) * (uSunCol * b.r * (0.75 + 0.5 * hg(mu, 0.6)) + ambient(x) * b.g) * 0.3183
col += alb(x) * uSunCol * 0.3183 * 0.4 * hg(mu, 0.7) * (1 - a) * b.r    // thin backlit rim
```

`alb(x)`: crown = the dust albedo of item 0; base 25% darker and slightly redder. The wall keeps a
reduced share of the scene fog as now, so distance pales it toward the horizon: that is what gives
it size. Near the player (under 250 m) colour blends to the storm air colour of item 2 and alpha
fades as the canopy takes over (item 7).

Tiers: Low 256 x 64 bake, 10 steps, one analytic light tap, one shell, no erosion taps.
Medium 512 x 128, 16 steps, one light tap, two shells, one erosion tap. High 768 x 192, 24 steps,
two light taps, three shells, two erosion taps. Ultra = High with a 1024 x 256 bake.

### Item 2. Light inside the storm (sky, fog, key)

No new geometry beyond one shell; this is the cure for the flat fill.

State published every frame as `ctx.world.stormLook`:
`{ cover, sunCover, density, gust, visibility, frontDistance }`.

- `cover(dir)`: the dust canopy is a slab whose underside is at `Hc = 0.45 * H0` and whose leading
  edge is `xe = frontDistance + 120` metres upwind of the player. A view direction is under the
  canopy when its ray meets that plane beyond the edge:

  ```
  cover(dir) = smoothstep(-s, s, Hc * dot(dir.xz, -W) / max(dir.y, 0.02) - xe) * stormAlpha
  ```

  with `s = 60 + 0.5 * abs(xe)`. `stormAlpha` is 1 from the approach until the envelope has fallen
  below 0.3 on the way out. `sunCover = cover(keyDir)`; `cover` at the zenith is the scalar used by
  the lighting terms.
- `density = storm * (0.45 + 0.55 * gust)`; `visibility = 3.912 / beta` (2% transmittance).

**Storm sky shell** (`stormSky.js`): a camera-centred sphere drawn right after the dome,
`depthTest: false`, alpha = `cover(dir)`.

```
base = mix(horizonCol, zenithCol, pow(max(dir.y, 0.0), 0.5))    // lighter overhead
base *= 1.0 + 0.5 * tSun * pow(sat(mu * 0.5 + 0.5), 4.0)        // brighter hemisphere toward the sun
base += sunCol * tSun * (0.6 * pow(sat(mu), 24.0) + 6.0 * disc(mu))   // smear and dull disc
base *= 1.0 + 0.12 * (overhead(dir) - 0.5)                       // streaming canopy
```

`tSun = exp(-mix(1.5, 5.0, density))`, so the disc comes and goes with the bands.
`overhead(dir)`: two taps of `uFlow` on planes 120 m and 400 m up
(`uv = (cam.xz + dir.xz / dir.y * height - flow) / scale`, stretched 6:1 along the wind), faded
out below 8 degrees of elevation. `horizonCol` is the fog colour set below, so the shell meets the
fogged terrain without a seam. Low: no `overhead` taps.

**Fog** (in `lateUpdate()`, which already writes the shared fog density after the sky): also write
the shared colour objects returned by `fogUniforms()` and `scene.fog.color` / `world.fogColor`:

```
fogColor (away from sun) = stormTint * ambientE * 0.75 * (1 - 0.25 * density)
swFogSunColor            = fogColor * (1 + 1.4 * tSun)
swFogGlow                = sunCol * 0.5 * tSun
density beta             = betaTable * (0.45 + 1.1 * gust)       // lulls open to 300 m
```

`stormTint` is the table's storm colour (`#B88A58`); only brightness and direction change, and
all of it is scaled by `cover` at the zenith so clear air is untouched.

**Key, ambient, shadows** (in `afterSky()`, which already scales the sun): target key factor
`K = mix(1, 0.06 + 0.12 * (1 - density), sunCover)`; apply `K / max(1 - 0.75 * storm, 0.25)` to
`sky.sun.intensity` and `world.sunColor` so the table's own storm dimming is not doubled. Lerp
`sky.hemi.groundColor` toward `0.7 * hemi.color` by zenith cover (light inside dust comes from all
round, which lifts the Caller out of silhouette). Call `sky.cascades?.setStrength?.()` with the
strength times `(1 - sunCover)`. Exposure is not touched: the frame darkens because the light
does. The old global `frontShade` dimming is removed.

All of it sits behind `ctx.world.stormLook.handledBy` checks so the sky owner can take any part
over (section 6).

### Item 3. Streaming storm air (replaces billows and dark slices)

View-facing slices at fixed distances, each standing for the slab of air around it, all sampling
one wind-aligned field:

```
h    = p.y - groundH(p.xz)                       // High; fitted ground plane on Low and Medium
uv1  = vec2((s - uFlowA) / 96.0, r / 14.0 + h / 9.0)     // 7:1 along the wind, sheared with height
uv2  = vec2((s - uFlowB) / 31.0, r / 5.0  - h / 4.0)
n    = 0.65 * flow(uv1).r + 0.35 * flow(uv2).r
rho  = smoothstep(0.30 - 0.25 * gust(p), 0.85, n) * (0.5 + 0.5 * exp(-max(h, 0.0) / 25.0))
a    = (1.0 - exp(-uTau[k] * rho)) * groundFade * nearFade
col  = airInscatter(rd) * (1.0 + 0.2 * (rho - 0.5) * sat(mu))
```

- `airInscatter(rd)` is the same function the fog chunk uses (`fogColor` toward `swFogSunColor`
  plus glow). A slice can therefore only add the air's own colour: opaque where dense, slightly
  brighter toward the sun, never a dark blot.
- `uFlowA`, `uFlowB` advance at 1.0 and 1.5 times the streak speed. The threshold is wide and
  soft: no islands.
- `uTau[k] = betaExtra * slabThickness[k]`, with the base fog lowered as in item 2, so a dense band
  really hides what is behind it and a lull really opens the view.
- `groundFade`: slice alpha goes to 0 as the slice comes within 0.6 m of the ground, so no slice
  draws a line across terrain.
- Distances: Low `[8, 24]`, Medium `[3, 10, 24]`, High `[3, 8, 14, 24, 40]`, Ultra adds 66. The 3 m
  slice is in front of the Caller (the camera sits about 5 m back): thin, peak alpha 0.25, drawn
  last. It is the dust between the lens and the figure.

### Item 4. Saltation sheet (storm and windy calm)

Terrain-hugging shells: two nested grids snapped to the ground-window lattice (inner 96^2 at 0.75 m,
outer 96^2 at 3 m with the centre cut out), so vertices sit on texel centres and never swim.
Vertex height = `groundH + offset[k] + 0.004 * distance`; shell offsets 0.08, 0.35, 0.9 m. The
vertex shader also takes the terrain normal from four `groundH` fetches.

```
s1     = flow(vec2((s - uFlowS) / 22.0, r / 2.6)).r
s2     = flow(vec2((s - 1.6 * uFlowS) / 7.0, r / 0.9 + 0.37)).r
th     = mix(0.75, 0.25, activity * (0.5 + 0.5 * gust(p)))
snakes = smoothstep(th, th + 0.25, 0.6 * s1 + 0.4 * s2)
wind   = smoothstep(-0.15, 0.10, dot(N.xz, -W)) + crestBoost      // windward and crests; none in the lee
graze  = clamp(0.35 / max(dot(N, -rd), 0.08), 1.0, 3.5)           // longer path at grazing angles
a      = snakes * wind * graze * layerAlpha[k] * wake * rangeFade
col    = dustLit(albedo, rd, terrainShadow(p), 0.3)
```

- `activity = max(sat((wind.strength - 0.45) / 0.4), storm)`. Peak alpha per shell 0.10 in a calm
  breeze, 0.45 in a storm; three shells and grazing angles make the storm sheet close to opaque
  toward the horizon and thin underfoot.
- In a dune's far shadow `terrainShadow` leaves only ambient: the sheet goes grey-blue there.
- `wake`: in wind coordinates about the Caller (`uBody` = position and radius), alpha times 0.3 in
  a wedge 0.5 m wide and 2.5 m long downwind, times 1.3 in two bands beside it. The same uniform
  takes the mounted Waker's head when riding (radius from `state.worm`), if cheap.
- Radius: Low 60 m with one shell, Medium 110 m with two, High and Ultra 160 m with three.

### Item 5. Sand in the air near the camera and off the Caller

- **Lens specks**: the existing streak system, cut to grains within 6 m of the camera, 0.3 to
  0.8 m long, peak alpha 0.25, drawn in all view directions. Count Low 300, Medium 800, High
  1500, Ultra 2500 (down from 1500 to 12000).
- **Streak ribbons** (bible section 6: 3 to 10 m long, 2 cm thick): soft ribbons along the wind at
  0.2 to 3 m above the ground within 40 m, alpha 0.08 to 0.2, lit with `dustLit`. They fade by
  projected length on screen, so looking along the wind they shorten and vanish instead of
  bursting from a point. Minimum width one pixel with alpha reduced to match. Count Low 150,
  Medium 400, High 900, Ultra 1400.
- **Grit off the Caller**: a particle type `grit` registered through
  `ctx.systems.particles.register` (small, fast, 0.5 s, full wind follow), emitted at
  `storm * gust` from two or three points on the Caller's downwind side, velocity along the wind.
  At most 60 live on Low, 150 on Medium, 300 above.
- **Cloak**: nothing to build here; publish `ctx.world.wind.gust` (item 0) for the cloth.

### Item 6. Crest plumes

- **Finding brinks** (`crests.js`, pure): scan the far ground-window array, a few hundred texels a
  frame, no `heightAt` calls. A texel is a brink when the ground 5 m downwind is at least 1.2 m
  lower and the ground 5 m upwind is not more than 0.3 m higher (a lip with a drop in its lee,
  across the wind only). Keep the best N by distance and by how much they face the camera's side;
  each stands for 2.5 m of crest. Because neighbours come from adjacent texels they form a line.
- **Sprites**: each brink draws K soft sprites whose position is a function of seed and a
  CPU-integrated phase, with no per-particle state:

  ```
  t   = fract(seed + uPhPlume * rate) * 1.6                 // seconds since launch
  U   = 6.0 + 10.0 * wind;  tau = 1.2
  pos = brink + crestTangent * (seed2 - 0.5) * 2.5
      + W * U * tau * (1.0 - exp(-t / tau))                 // carried 5 to 14 m
      + up * ((0.8 + 1.2 * seed3) * t - 1.25 * t * t)       // lifts, then sinks
  pos.y = max(pos.y, groundH(pos.xz) + 0.1)                 // stays above the slip face
  ```

  Size 0.5 m growing to 2.2 m, stretched 3:1 along its velocity (built from head and tail in view
  space, so any view direction works). Alpha
  `smoothstep(0, 0.08, t/1.6) * pow(1 - t/1.6, 1.5) * gust(brink) * activity * snakesAt(brink)`:
  the last factor is the sheet pattern of item 4 at the lip, so streams on the windward face
  continue into the plume.
- **Light**: `dustLit` with `sunVis = terrainShadow(pos)` lifted by the sprite's height above the
  ground. The plume is bright while it is above the crest's shadow line and dark once it sinks
  into the lee shade.
- N x K: Low 24 x 6, Medium 64 x 10, High 128 x 14, Ultra 192 x 14. Range 160 m.

### Item 7. Edges: arrival, lulls, clearing

- **Arrival.** One clock, the front distance, drives everything: wall shells fade from 250 m to
  -100 m; `cover(dir)` sweeps the sky from upwind to downwind; the sun goes out when
  `cover(keyDir)` crosses it; fog, sheet and slices follow the existing envelope, which reaches
  about 0.6 as the nose passes. Emit `storm:front` once when `frontDistance` crosses 0 (for audio
  and the cloth). Colour continuity is by construction: wall near-colour, sky shell horizon and fog
  are the same value.
- **Lulls.** Item 2's density term; nothing else.
- **Clearing.** No trailing wall. The envelope falls over 15 s; the canopy edge retreats downwind
  to upwind; then a dust tail: fog density 3 times the clear value decaying over 120 s, the sun
  back as a soft disc with a wide glow, sheet and plumes still running while the wind falls.
- **Tier switch or teleport mid-storm.** Rebuild behind a 1 s fade; never a visible swap.

### Item 8. Lit particles (`src/fx/particles.js`, API unchanged)

`emit`, `register`, `count`, `update`, `dispose` and the built-in types `dust`, `spray`, `plume`
keep their meaning; the creature effects must look the same or better with no change on their
side.

- Soft ground fade: the vertex shader passes world position; the fragment multiplies alpha by
  `smoothstep(0.0, 0.5 * size, worldY - groundH(xz))` (ground window from
  `ctx.world.weatherLook`, skipped when absent). Ends hard lines where sprites meet sand.
- Far-shadow colour: keep the per-particle `lit` value; in shadow use sky ambient only, so shaded
  dust is cool against warm lit dust. Replace `pow(fwd, 6) * 0.2` with the `hg` lobe and the
  brightness limit of item 0.
- Storm: multiply the sun term by `1 - stormLook.sunCover`.
- Back-to-front order on Medium and above: a 64-bucket depth sort over the live range (about
  0.1 ms at 2000). Low unsorted as now.
- Optional `opts.stretch` (additive option, default 0): velocity-aligned sprites for sprays.

### Item 9. Deposit (interface only, plus the fallback)

Publish `ctx.world.sandDrift = { cover, gust }`: `cover` rises at 1/40 per second of full storm
and decays over 180 s. The sand owner can use it to soften ripples, lay a paler veneer and fill
prints. Fallback inside this track: the sheet of item 4 runs on at calm strength for the 120 s
tail of item 7, which visually softens the ground while it lasts.

### Item 10. Dust devil (last; only if time remains)

Hide the old strip by name; build the column from about 300 to 600 stateless sprites on a helix
whose radius widens with height, a debris skirt at the base, the ground-window soft fade, and
`dustLit`. One on Low.

---

## 5. Quality tiers and cost

Read `ctx.quality.preset` only (`quality.js` is changing on another branch); refresh on
`quality:change`; unknown preset falls back to `medium`.

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Ground window | far only, 128 cells/frame | both, 256 | both, 512 | both, 512 |
| Wall bake | 256 x 64, 10 steps, 1/16 per frame | 512 x 128, 16 steps, 1/8 | 768 x 192, 24 steps, 1/8 | 1024 x 256, 24 steps, 1/8 |
| Wall shells / erosion taps | 1 / 0 | 2 / 1 | 3 / 2 | 3 / 2 |
| Storm sky shell | gradient and smear | + overhead, 1 tap | + overhead, 2 taps | 2 taps |
| Air slices | 2 | 3 | 5 | 6 |
| Sheet shells / radius | 1 / 60 m | 2 / 110 m | 3 / 160 m | 3 / 160 m |
| Lens specks / ribbons | 300 / 150 | 800 / 400 | 1500 / 900 | 2500 / 1400 |
| Grit live cap | 60 | 150 | 300 | 300 |
| Crest brinks x sprites | 24 x 6 | 64 x 10 | 128 x 14 | 192 x 14 |
| Particle sort | no | yes | yes | yes |

Estimated GPU cost on Intel UHD at 1600 x 900 (Low renders at 0.75 scale). These are estimates
from pixel counts and fetch counts; the builder measures the baseline first and records both
columns in `docs/notes/look-weather.md`.

| Item, inside a full storm | Low | Medium | High |
|---|---|---|---|
| Removed: billows (16 / 40 / 40) | -0.5 ms | -1.5 ms | -1.5 ms |
| Removed: old slices (3 / 4 / 6, three 3D fetches each) | -1.0 ms | -2.0 ms | -3.0 ms |
| Removed: old streak count | -0.1 ms | -0.2 ms | -0.4 ms |
| Storm sky shell | +0.15 ms | +0.3 ms | +0.4 ms |
| Air slices (two 2D fetches each) | +0.5 ms | +1.2 ms | +2.0 ms |
| Sheet shells | +0.3 ms | +0.8 ms | +1.3 ms |
| Specks, ribbons, grit | +0.1 ms | +0.3 ms | +0.5 ms |
| Ground window (CPU) | +0.05 ms | +0.15 ms | +0.3 ms |
| **Net** | **-0.5 ms** | **-0.9 ms** | **-0.4 ms** |

| Item, outside a storm | Low | Medium | High |
|---|---|---|---|
| Wall, approach and warning only (shells + bake strip) | +0.3 ms | +0.8 ms | +1.4 ms |
| Sheet in a calm wind above 0.45 | +0.2 ms | +0.5 ms | +0.9 ms |
| Crest plumes in wind | +0.05 ms | +0.2 ms | +0.4 ms |
| Removed: old streamers and wisps draw (hidden) | -0.1 ms | -0.2 ms | -0.3 ms |

Rules:

- **Low must not get slower than now.** Inside the storm that holds if the net is at or below
  zero. Outside it, the wall and the calm-wind sheet are new cost on Low. If the measured Low
  frame time in `lw-perf-low-approach` or `lw-perf-low-windy` exceeds the baseline by more than
  measurement noise (0.3 ms), apply in this order until it does not: bake the Low wall once per
  storm instead of rolling; sheet radius 40 m; sheet off on Low in calm wind; plumes off on Low.
  Each is one field in `tiers.js`. The wall itself stays on Low: one textured shell is the
  cheapest thing in this document and the single most important picture.
- **Medium at most about 10% more frame time** (about 2 ms on a 19 to 21 ms frame), in every phase.
- Every item has a zero setting in `tiers.js`, and `ctx.debug.weatherLook(name, on)` toggles one
  item for A/B captures.
- Publish `ctx.world.stormLook.visibility` (metres). Terrain, scatter and shadow owners could stop
  drawing beyond it during a storm and save far more than the storm costs; nothing here depends
  on that.

---

## 6. Interfaces to files this track does not own

Every fallback works with the other file exactly as it is today and is guarded so a later change
on the other side cannot break it (optional chaining, `handledBy` flags).

| Needs | Owner | Interface offered | Fallback inside this track |
|---|---|---|---|
| Storm sky gradient, sun smear, canopy edge | `sky.js` | `ctx.world.stormLook` (`cover`, `sunCover`, `density`, `frontDistance`). If the sky draws it, it sets `stormLook.handledBy.sky = true`. | The storm sky shell (item 2) drawn over the dome. |
| Fog colour by direction, lull density | `sky.js` | Same object. | `lateUpdate()` writes the shared objects from `fogUniforms()` and `scene.fog.color` after the sky, as it already does for density. |
| Key, ambient, shadow strength under the canopy | `sky.js`, `lightTable.js` | `stormLook.sunCover`, `density`; flag `handledBy.light`. | `afterSky()` scales `sky.sun.intensity`, `world.sunColor`, `sky.hemi.groundColor`, and calls `sky.cascades?.setStrength?.()`. |
| Exposure | `sky.js` | None needed. | Not touched. |
| Far terrain shadow fading in a storm | terrain (`terrainShadow.js`) | Request: multiply its strength by `1 - stormLook.sunCover`. | None; with the key at 6 to 18% the residual shadow is faint. |
| Ripple softening, no glitter, deposit | `sandMaterial.js` | `ctx.world.sandDrift.cover`, `stormLook.sunCover`. Request: glitter times `1 - sunCover`; ripple contrast times `1 - 0.5 * cover`. | The sheet (item 4) covers the near ground; the dimmed key removes most sparkle. |
| Storm grade | `post.js` | Request: storm grade weight 0.6 -> 0.3 so the air's own colours survive. | Palette built to survive the grade: the differences that matter are in brightness (sun side, overhead, sheet), not hue. |
| Scene depth for soft particles | `post.js` | None requested (the depth texture belongs to the same target the particles draw into). | Ground window (item 0). |
| Cloak and scarf in gusts | `player/cloth.js` | `ctx.world.wind.gust` (0..1), event `storm:front`. Request: replace its private gust sine with `0.6 + 0.8 * gust`. | Cloth already adds `12 * storm`; it keeps working unsynchronised. |
| Old streamers, wisps, dust devil | `fx/ambient.js` | `ctx.world.weatherLook.owns = { streamers, drift, devil }`. Request: skip their update when set. | `index.js` sets `visible = false` on the meshes named `crest-streamers` and `ground-drift` (and `dust-devil` with item 10); ambient never writes `visible` on them. |
| Shared dust shading | `fx/ambient.js` | None. | New code uses `dustKit.js` only. Existing imports from `ambient.js` in `weather.js` stay untouched until the old storm visuals are deleted, then only `advanceDustFlow`, `refreshDustLighting` (still called for ambient's sake) and `qualityName` remain. |
| Storm audio at the hit | `audio.js` | Event `storm:front`; `stormLook.density`. | None needed. |

Debug hooks added in `weather.js` next to `debug.wind` and `debug.calm` (captures need them):
`ctx.debug.front(distance | null)` holds the front at a distance; `ctx.debug.gust(value | null)`
holds the gust value; `ctx.debug.weatherLook(name, on)` toggles one item.

Tests to add (pure functions, vitest): canopy cover (0 far upwind, 1 once passed, monotonic in
`frontDistance`, direction order upwind before downwind); `wallDistance` through approach,
warning and storm (continuous, decreasing at 28 m/s); `face(u, x)` (foot behind nose, leans back
with height); ground-window addressing (cell to texel, cells entering for a given move, no cell
written twice); gust sampler (range, continuity under `dt` steps, CPU value equals the texel
maths); flow phases (wrap without a jump); tier table (every preset has every key; counts never
decrease from Low to Ultra); brink test on synthetic ridges (finds a transverse lip, rejects a
ridge along the wind and a round swell); `visibility = 3.912 / beta`; deposit integrator stays in
0..1; `stormLight` key factor never above 1 and never doubles the table's dimming.

---

## 7. Captures and pass/fail

New views go in `tools/views/look-weather.json` with the prefix `lw-`; the existing `wx-*` views
stay and are re-shot. Capture a few at a time, never two runs at once. Views hold their state with
`ctx.debug.front()`, `ctx.debug.gust()`, `ctx.debug.wind()` so a frame can be repeated.

The prevailing wind blows toward east-south-east and the sun sets in the west, so from about
t 0.55 onward the sun stands on the upwind side: an afternoon front is lit from behind, a morning
front from the camera's side. The existing `wx-storm-wall*` views (t 0.62) are therefore backlit
from high up; keep them, and judge front lighting on the morning views below.

Positions marked (computed) come from the heightfield on the CPU and have not been captured yet;
adjust until the framing matches the description, then record the final values in the notes.

### 7.1 The front

| View | Setup | Pass | Fail |
|---|---|---|---|
| `lw-wall-2500` | (-1350, -1350), t 0.36 (sun behind the camera, front lit), looking upwind (yaw 1.05), front held at 2500 m, High | A continuous pale band across the whole upwind horizon, taller than every dune, hazed toward the sky colour, soft lumpy top. | Any gap of sky inside it; an end inside the frame; saturated orange; a hard cut-out edge. |
| `lw-wall-1200` | same, 1200 m | One mass. A reviewer cannot count separate puffs along the crown. Crown lit on the sun side with shadowed creases that follow the shapes. Base darker and smoother, dunes stand in front of it. Lit crown brightness within 0.8 to 1.1 times the sunlit sand in the same frame, visibly less saturated than the sand. | Balls; floating pieces; horizontal brightness bands; a flat colour; the wall brighter than the sand. |
| `lw-wall-400` | same, 400 m | It towers past the top of the frame. Lobes and clefts read as depth. The foot meets the dunes without a straight line. Sand runs along the ground toward the camera. | Blurry texture with no detail; a visible grid or shell edge; a flat base line. |
| `lw-wall-1200-golden` | t 0.29 (sun 13 degrees up behind the camera) | Warm lit faces, cool shadowed folds, strong relief. | Even orange. |
| `lw-wall-1200-backlit` | t 0.71 (sun 13 degrees up behind the front) | Dark wall, thin bright rim on the crown, no glow through the body. | The wall glows from inside; the rim is a uniform outline. |
| `lw-wall-1200-low`, `-medium` | as `lw-wall-1200` on Low and Medium | Same silhouette and tone as High; softer crown detail allowed. A wall is there. | No wall; a different shape or colour from High. |
| `lw-wall-pair-a`, `-b` | `lw-wall-1200`, two frames 1 s apart | The front is 28 m nearer and the texture has barely moved; no shape appears or disappears. | Any pop; visible bobbing; texture sliding as a rigid picture. |
| `lw-front-overhead` | front held at 60 m, pitch up 0.5, looking crosswind | The sky is split: dust canopy upwind, clear sky downwind, the edge soft and irregular; wall, sky and ground air are one colour where they meet. | A straight edge; a seam between wall, sky shell and fog; clear sky showing upwind. |
| `lw-front-sun-cut-a`, `-b` | front held just before and just after the canopy edge crosses the sun | Before: sunlit ground and hard shadow. After: no direct light, no cast shadow, the sun a dull disc or gone. | Both frames lit the same; the whole scene dimming long before the edge. |

### 7.2 Inside the storm

| View | Setup | Pass | Fail |
|---|---|---|---|
| `lw-inside-cross` | (-1350, -1350), t 0.6, full storm, gust held at 0.5, looking across the wind, High | The air is clearly brighter toward the sun than away from it and lighter overhead than at the horizon. Everything in the air is stretched along the wind. At least three depths can be told apart: sheet at the feet, streaming air in the middle distance, a soft dune silhouette beyond. No cast shadow. | One flat colour; any round or dark blot; no visible mid-ground. |
| `lw-inside-upwind`, `-downwind` | same, looking into and along the wind | The same criteria; no burst of lines from a point; no empty frame. | Streaks radiating from the centre; effects switched off in this direction. |
| `lw-inside-lull`, `-band` | gust held at 0.05 and at 0.95 | Lull: a dune 150 to 250 m away is visible as a silhouette. Band: sight under 50 m and the frame darker and redder. The two frames are plainly different. | The two frames look the same. |
| `lw-inside-pair-a`, `-b` | two frames 0.5 s apart | Features have moved downwind by about 10 m; near layers further on screen than far ones; nothing pops. | Anything appearing or vanishing; features that did not move. |
| `lw-inside-sun` | t 0.68, yaw 1.74 (computed: toward the sun, 23 degrees up), gust 0.3 | A broad glow with a dull disc in it, no rays, no bloom streaks. | No sun at all at this density; a clear-sky sun. |
| `lw-inside-low`, `-medium` | Low and Medium | Same look with fewer layers; still streaming, still brighter toward the sun. | Flat fill returns on the low tiers. |
| `lw-inside-night` | t 0.02 | Near-black; faint lighter air toward the ring-light; the sheet just visible near the feet; nothing glows. | Pure flat field; pale streaks; a tan wall lifted by exposure. |
| `lw-clearing-dusk` | (-900, 600), t 0.748, 6 s before the storm ends | Thinning warm haze, sun returning as a soft disc with a wide glow, sheet still running, no shape brighter than the sky glow. | White strokes on the dunes; dark boxes in the air. |

### 7.3 Ground, character, crests

| View | Setup | Pass | Fail |
|---|---|---|---|
| `lw-sheet-storm-feet` | full storm, camera low (pitch 0.02), looking across the wind | A moving layer hides most ripples within 30 m. It parts round the Caller: a clearer wedge downwind of the feet. Grit trails off the downwind side of the figure. The cloak streams downwind. | Crisp bare ripples; sparkle; the sheet passing through the legs unchanged; a sheet floating above or cut by the ground. |
| `lw-sheet-golden` | (-1350, -1350), t 0.71, calm, wind held at 0.85, yaw 1.66 (computed: toward the sun), pitch 0.02 | Sinuous bright streamers running with the wind over the windward slopes and thickening at crests, visible to at least 100 m; none in the lee under a slip face. | Nothing visible; a uniform veil; straight parallel stripes; a repeating tile. |
| `lw-sheet-shadow` | same hour, a frame with a dune shadow across the ground | Streamers bright in sun, dull grey-blue in the shadow, the change at the shadow edge. | The sheet glowing inside the shadow. |
| `lw-crest-cross` | (computed) brink at (-1732, -1894); player at (-1707, -1926), yaw 2.62 (along the crest, across the wind), t 0.71 (slip face in shade, sun three-quarters behind the plume), wind 0.9 | A continuous ragged plume leaves the lip, carries several metres over the slip face and sinks. Against the shaded slip face it is the brightest dust in the frame. | No plume; separate jets with gaps; flat cards; plume inside the sand. |
| `lw-crest-lee` | (computed) player at (-1693, -1871) on the floor in the lee, yaw 1.05 (looking upwind at the crest), t 0.71, wind 0.9 | The plume shows as a bright fringe along the crest line against the sky. | Invisible along the wind (fault C2). |
| `lw-crest-shadowline` | as `lw-crest-cross` at t 0.735 (sun 5 degrees up) | The plume is lit above the crest's shadow line and dark below it. | Lit all the way down. |
| `lw-crest-low` | `lw-crest-cross` on Low | A thinner plume is still there. | Nothing. |
| `wx-crest-streamers` | re-aimed at one of the brinks above | As `lw-crest-cross`. | |

Other usable brinks (computed, 320 m or more of crest with a 5 to 8 m slip face):
(-1966, -874), (-1954, -2026), (-2170, -1072).

### 7.4 Performance views

`lw-perf-{low,medium,high}-{calm,windy,approach,inside}`: same method as the `sand-perf-*` and
`lt-perf-*` views (GPU frame time printed through the console). Run them once **before** any
change to record the baseline, and after each item. Pass: Low not above baseline plus 0.3 ms in
any phase; Medium not above baseline plus 10%; no frame over 50 ms when a storm starts, a tier
changes or the player teleports (bakes must be spread over frames).

A view passes only when a person looking at the picture agrees with the "Pass" column; passing
tests and a clean console are required but prove nothing about the look.

---

## 8. Traps

1. **Billboard popping.** Anything spawned, killed or re-sorted while visible pops. Use fields and
   stateless sprites; fade by distance and age only; wrap boxes with a fade band; never swap a
   sprite's seed on screen. The pair views exist to catch this.
2. **Flat fill.** Any air colour that does not depend on view direction and height. Check every
   new shader's output with the camera turned through 360 degrees and pitched up: it must change.
3. **Smoke look.** Round shapes, upward curl, dark cores, slow drift. Sand is stretched along the
   wind, fast, flat, and brighter where denser. If a density value multiplies the colour by less
   than 1, it is wrong.
4. **Overdraw.** A full-screen layer on Intel UHD costs about 0.3 to 0.5 ms per pair of texture
   fetches. Count layers per pixel for every tier before writing a shader. Keep the heavy maths
   in the small bakes. No slice or sprite may cover more than 35% of the screen height unless it
   is one of the counted slices.
5. **`time * speed`.** Any motion written that way jumps when the wind changes. Every phase is
   integrated on the CPU and wrapped at its texture period.
6. **Float precision.** World coordinates reach 6000 m. Scale them only after subtracting a
   wrapped, camera-relative origin, or sheet patterns crawl and band far from the origin.
7. **CPU and GPU gust mismatch.** If the player-local gust is computed differently from the
   shader's, the cloak, the light and the audio fire out of step with what is on screen. One
   texture, one formula.
8. **Hitches.** The 3D noise bake, a full ground-window fill and the first wall bake are each tens
   to hundreds of milliseconds if done at once. Spread them; fade dependants in.
9. **Render-target state.** The wall bake runs inside `update()`. Restore the render target,
   viewport, scissor and `autoClear`, or the post chain breaks in ways that look unrelated.
10. **Shell seams.** The wall's shells and the sheet's nested grids must share edges exactly;
    cross-fade levels over a band, never at a line. Check at the level boundary in a capture.
11. **Thin streaks.** Anything under a pixel wide shimmers. Clamp to one pixel and lower alpha.
12. **Fog and premultiplied alpha.** Apply fog to the colour, then multiply by alpha. The other
    order hazes transparent edges to the fog colour and draws halos.
13. **Glow at night.** Additive or uncapped dust under the night exposure becomes a white smear.
    Keep the brightness limit tied to the ring-lit sand.
14. **Doubling.** The table already dims the key and tints the sky in a storm, and the post grade
    tints again. Every term added here is defined relative to those (section 4, item 2), not
    stacked on top.
15. **Toy scale.** Fast, small, bobbing: any one of these makes the front a prop. 28 m/s, 620 m,
    no per-lobe motion.
16. **Tiling.** The wall texture repeats every 2560 m and the sheet pattern every few hundred
    metres. The analytic terms (crown height, lobes, gust bands) must not share those periods.
17. **Other owners' files.** `ambient.js`, `sky.js`, `sandMaterial.js`, `post.js`, `quality.js`
    and `src/player/*` are changing on other branches. Reach them only through the guarded
    fallbacks in section 6; do not import anything new from them.
18. **Originality and assets.** Everything is generated in code. No downloaded textures, models
    or audio, and no names or designs from any existing work.
