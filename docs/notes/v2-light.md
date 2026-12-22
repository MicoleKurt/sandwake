# v2-light: art direction and build plan

Branch `v2/light`, base 890a4c1. Nothing here is built yet. Written for the coder who builds it and
the reviewer who judges it. It follows `docs/specs/realism-bible.md` sections 1, 3 and 7 and
`docs/specs/v2-terrain-sky.md`; where they differ, this file wins.

**Bar.** The light of a real desert through a good camera, at every hour and on every tier.
Everything else in the game (sand, worm, rock, spires, the Caller) must look better under it.

**Short version.** Most of what looks fake is a handful of numbers and one curve, not missing
effects. The tone curve pushes sand to orange and crushes shade to brown-black. The sky fill is too
grey to cool a shadow. The noon sun is so high that dunes have no form. The sky gradient runs
through grey. Clouds are lit about four times too weakly, so they are darker than the sky. Fixing
those costs almost nothing and changes every pixel. After that come contact (two-scale AO, contact
shadows), shadow edges, far sand that reacts to the view, real cloud volume, and lit dust.

Marks: **[M]** measured or read from code or a capture. **[C]** computed offline with the game's own
light table and the exact tone operators. **[E]** estimate, to be measured by the coder.

---

## 1. Evidence

New captures (High, 1600 x 900, git-ignored `shots/`): `lookp-rock-noon`, `lb-300m-day`,
`lp-morning-game` (t 0.33, game camera), `worm-noon`, `worm-flank-golden`, `lp-ao-debug`. Existing
ones read from other tracks: `v2t-gamecam-noon`, `v2t-ride-noon`, `v2t-sky-noon`,
`v2t-gamecam-golden`, `v2t-golden-cross`, `v2t-wide-dusk`, `v2t-wide-night`, `cr-ride-cruise`,
`cr-ride-breach`, `mouth-noon`, `v2p-shelf-feet-noon`, `v2p-butte-face`, `spire-gamecam-golden`.

Two capture faults to know about:
- Five of my six views were saved with "terrain or far-shadow bake not ready after 15 s" (the machine
  was at 100% CPU with 9 other headless browsers). `worm-noon` is missing its far tiles.
- `lp-ao-debug` kept the worm view's camera, so it shows the AO buffer of the worm, not of the camp.
  That turned out to be the more useful picture.

### 1.1 Pixels [M]

| Where | sRGB | Y | Hue / S | Reading |
|---|---|---|---|---|
| Noon lit sand, near (`v2t-gamecam-noon`) | 193 167 127 | 169 | 36 / .34 | good colour |
| Noon floor (`v2t-ride-noon`) | 186 148 106 | 153 | 32 / .43 | orange, local sd 4.7: airbrushed |
| Noon sand at 1-3 km | 199 182 167 | 185 | 29 / .16 | cream, no blue: painted card |
| Noon sky, 12 deg up | 166 173 191 | 173 | 223 / .13 | grey-lavender |
| Noon sky at the horizon | 191 189 190 | 190 | - / .01 | dead grey |
| Noon cumulus, lit side (`lb-300m-day`) | 143 139 135 | 140 | 29 / .06 | **darker than the sky beside it (161)** |
| Morning sky, 5 deg up | 145 141 142 | 142 | - / .02 | grey |
| Golden dune in shade | 68 56 49 | 58 | 20 / .28 | brown; should be cool |
| Golden cast shadow (`v2t-golden-cross`) | 71 57 55 | 60 | 5 / .22 | brown |
| Worm's shadow on sand (`cr-ride-cruise`) | 76 57 43 | 60 | 25 / .43 | brown, nearly opaque |
| Worm flank in shade, golden | 45 31 30 | 34 | 6 / .34 | crushed |
| Spire shaft in shade, golden | 31 25 26 | 27 | - | black hole |
| Butte crack in shade | 71 33 28 | 41 | 7 / .60 | red-black |

Every shadow in the game has a hue between 5 and 25 degrees. A desert shadow under a clear sky is
neutral to blue.

### 1.2 The same thing from the numbers [C]

Current table and tone pass, flat sand of tone A unless noted:

| Hour | flat lit | sun-facing slope | shadow | rock in shade | under the worm |
|---|---|---|---|---|---|
| Noon | 226 203 164 (Y 205) | 229 206 168 (Y 208) | 82 77 68 | 115 46 28 | 70 37 21 |
| Morning | 195 155 110 | 217 180 131 | 77 73 67 | 78 32 23 | 42 23 16 |
| Golden | 117 80 62 | 180 119 76 | 71 60 55 | 47 22 20 | 21 14 14 |
| Night | 71 68 73 | 84 80 85 | 50 49 55 | 29 19 20 | 15 13 14 |

- Noon: a slope facing the sun is **3 levels** brighter than flat ground. That is why noon is flat.
- The zenith-to-horizon mix, halfway, is S 0.15 at noon, 0.19 in the morning and hue 233 at golden:
  mixing a deep blue with beige passes through grey and mauve. That is the lifeless sky.

### 1.3 Frame time

One pass on the loaded machine (Intel UHD, 1920 x 1080, 6 other headless browsers): Medium `dunes`
median 52.0 ms, best second 28.7, gpu 36.8. High did not finish in the time allowed. These are not a
baseline. **Step 0 is a real baseline on a quiet machine.** Older quiet numbers in
`docs/notes/lighting.md`: Medium 18.6-20.9 ms gpu, High 37.8 ms.

The 37 existing tests in the four light files pass on this base.

---

## 2. What breaks realism, ranked, with the cause

| # | What you see | Cause in code |
|---|---|---|
| 1 | Orange lit sand, brown-black shade, hue shifts to red in dark rock and hide | `fx/post.js` `swACES`: the per-channel ACES fit with the 1/0.6 pre-scale has a hard toe (scene 0.02 -> 27) and skews warm colours. `grade.js` then adds contrast (0.05-0.10) on top |
| 2 | Shadows are never cool | `lightTable.js` `STOPS.sky` hues are pale (noon `#B4D0FF` = linear .46 .63 1.0). Sand albedo (.54 .35 .18) times that is still warm. Real clear-sky fill is far bluer |
| 3 | Noon has no form, tiny shadows | `SIN_TILT = 0.927`: the sun reaches 68 degrees. Shadows are 0.40 m per metre of height; a 20 degree slope changes N.L by a few percent, and the ACES shoulder flattens that |
| 4 | Grey or mauve sky, worst from 3 to 15 degrees up | `sky.js` `SKY_FRAG`: a two-colour `mix( zen, hor, tv )`; `STOPS.horizon` noon `#B0AA9E`, morning `#AEACA6` are beige, and `skyDustBand()` adds more beige |
| 5 | Clouds are flat grey-tan patches ("camouflage") | `skyLayers.js`: lit cumulus is `sunRad * 0.06 + hor * 0.45`. A white cloud in that sun is about `0.8 * E / PI = 0.25 * sunRad`, so it is about 4x too dark. One 2D density read, so no volume and no billow |
| 6 | Objects do not sit on the ground; the worm floats | `fx/ao.js`: one 2.5 m radius for everything. `lp-ao-debug` shows a hairline under a body 38 m across. `post.js` halves AO in sun, removes it in shade, floors it at 0.6; none below High |
| 7 | Middle distance (30-600 m) is airbrushed; far ground is painted card | `sandMaterial.js`: past ~40 m ripples only raise the roughness, so sand looks the same from every side. Floor and foot tints (x.88 .865 .85, x.93 .90 .87) make the floors orange |
| 8 | Far land is cream instead of stepping to blue | `BETA_AIR = 2.5e-5` constant, against dust 1.0e-4 plus haze 1.2e-4 whose in-scatter is the beige horizon. `airColor()` is 45% beige |
| 9 | Dust is a stamp: round, star-edged, one tone | `worm/wormFx.js` `PUFF_FRAG` (sun term floored at 0.75, so no dark side) and `fx/particles.js` `FRAG` (a plain sphere falloff). No light travels through the puff |
| 10 | Dune shadow edges have saw teeth (`v2t-golden-cross`, right) | `terrainShadowCore.js` `marchShadow`: steps grow 10% each, so the crest is hit or missed from texel to texel; the shader's `trust` term then switches on the noisy `t*` |
| 11 | Every shadow edge is equally sharp, at the Caller's boots and 100 m from a spire | `shadows.js` `cascadeParams().radius` is 1-1.5 texels, 5 taps, everywhere |
| 12 | Grey empty sky under the horizon, curtains of vertical streaks | Missing tiles: below the horizon the dome is a flat `hor`, and the far-range skirts show their full height (inner lobes of `sin(az)` have no vertical structure). Seen by any player whose tiles stream slowly |
| 13 | The planet is a line drawing by day | `sky.js`: ring from `sin(rr*46)*sin(rr*13)`, no width filter, strong against a bright sky |
| 14 | A heavy frame | vignette 0.16 and grain 0.012 at all hours; the corners of a noon sky go dull |
| 15 | Night land is flat grey | ring-light 0.30 against sky 0.30 (1:1), and shadow strength 0.6 |

Not ours, passed on: pale lens-shaped sand tails under bushes; the red mound against tan sand at the
Ribs spire; the camp cairns (open facets); the dust devil strip in `fx/ambient.js` (saturated orange
with blobs at its foot).

---

## 3. Build plan, in order of visible impact

Commit after each step with captures. Steps 1-4 are numbers and ALU: do them first, together, and
judge them before anything else, because every other track's colours are read through them.

### Step 0. Baseline
`npm run perf -- --presets low,medium,high --scenes dunes,ride --no-attrib --repeat 3 --wait-idle 10`
and the section 5 views. Record both here.

### Step 1. Tone curve (`fx/post.js`, all tiers)

Replace `swACES` with a curve that keeps hue. Same single pass, about the same ALU.

```glsl
// x = colour * exposure. Toe, straight middle, long shoulder (P 1, a 1.05, m .20, l .32, c 1.10).
float swFilm1( float x ) {
	const float A = 1.05, M = 0.20, C = 1.10;
	const float L0 = 0.243810, S0 = 0.443810, S1 = 0.456000, K = 1.930147; // K = A / ( 1 - S1 )
	float w0 = 1.0 - smoothstep( 0.0, M, x );
	float w2 = step( M + L0, x );
	float T = M * pow( max( x, 0.0 ) / M, C );
	float S = 1.0 - ( 1.0 - S1 ) * exp( -K * ( x - S0 ) );
	return T * w0 + ( M + A * ( x - M ) ) * ( 1.0 - w0 - w2 ) + S * w2;
}
vec3 swFilm( vec3 c ) {
	c *= uExposure;
	float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	vec3 perCh = vec3( swFilm1( c.r ), swFilm1( c.g ), swFilm1( c.b ) );
	vec3 keep = c * ( swFilm1( l ) / max( l, 1e-5 ) );
	vec3 o = mix( perCh, keep, 0.45 );                       // 0.45: sand keeps its hue
	float hot = smoothstep( 1.2, 6.0, l );                   // very bright light goes white
	return clamp( mix( o, vec3( swFilm1( l ) ), 0.6 * hot ), 0.0, 1.0 );
}
```

Checked [C]: grey 0.02 -> 38 (ACES 27), 0.18 -> about 118 (128), 1.0 -> 233, 5.0 -> 255. The shoulder
is long, so the sun's glow rolls off instead of ending in a plate.
- `renderer.toneMapping` stays as it is (unused by the composer). `uToneOld` (0/1, debug only) keeps
  the old curve for side-by-side captures and is removed at the end.
- Keep the 0.004 lift. Vignette 0.16 -> 0.08 by day, 0.12 at night. Grain 0.012 -> 0.006 by day,
  0.012 at night; the dither floor stays.
- `beacons`, `worm` and `caller` colours were judged under ACES. Expect dark materials to lift by
  7-15 levels: that is wanted. Tell the other tracks before merging.

### Step 2. Light table (`world/lightTable.js`, all tiers, no cost)

**Lower the noon sun: 68 -> 55 degrees** (`SIN_TILT` 0.819, `COS_TILT` 0.574). Noon shadows go from
0.40 to 0.70 m per metre; slopes facing toward and away from the sun separate by about 30 levels
[C]. This is the biggest single gain for noon and it is free. The day length and the sunrise and
sunset times do not change.

| Stop | elev | key | key E | sky | sky E | exposure |
|---|---|---|---|---|---|---|
| noon | 55 | `#FFF1DE` | 3.5 | `#9CC0FF` | 1.50 | 1.05 |
| morning | 27 | `#FFE2BD` | 3.0 | `#94B8FF` | 1.05 | 1.30 |
| golden | 8 | `#FFB46C` | 2.2 | `#8FB0FF` | 0.68 | 1.85 |
| dawn | 2 | `#FFA676` | 1.05 | `#93A8F8` | 0.52 | 2.30 |
| dusk | -5 | `#FF7A45` | 0.20 | `#8492EA` | 0.42 | 2.90 |
| night | -12 | `#A9C0FF` | 0.42 | `#7F9CF0` | 0.26 | 2.90 |

Sky E is the irradiance of the brightest channel; the hues are deeper, so luminance rises less than
the numbers suggest. Result with step 1, before step 3 is added [C]:

| | flat lit | toward sun | away | shadow | rock in shade | lit : shadow |
|---|---|---|---|---|---|---|
| noon | 206 169 127 | 217 180 134 | 181 150 116 | **82 83 81** | 95 51 36 | 5.2 |
| morning | 166 130 99 | 199 153 111 | 106 92 83 | **71 73 75** | 76 41 32 | 4.9 |
| golden | 108 82 76 | 168 110 83 | 66 67 72 | **66 67 72** | 54 32 30 | 3.3 |
| dawn | 77 65 69 | 127 84 76 | 66 62 68 | **66 62 68** | 45 29 28 | 2.2 |
| dusk | 62 54 64 | 79 57 65 | 59 53 63 | **59 53 63** | 39 25 27 | 1.3 |
| night | 66 64 68 | 79 76 79 | 48 48 53 | **44 44 50** | 34 24 23 | 2.8 |

- Targets for the review: +-12 per channel on open sand. Shadow hue must be neutral or blue
  (B >= R - 4) at every hour except inside a corridor beside a lit wall.
- `grade.js`: contrast at most 0.06; shadow tint weight 0.05 -> 0.02 (the light does it now). Keep
  the rows distinct: dawn sat 0.94 and cool, noon 1.00 neutral, golden 0.98 warm highlights, dusk
  0.94 violet shade, night 0.85. Rows keyed at 50 degrees move to 45.
- Afternoon weight `smoothstep(35, 60)` -> `(30, 50)`; heat shimmer starts at 40 degrees as before
  (it now peaks lower, which suits "subtle").
- Never fix one bright or dark material here. Fix its albedo.

### Step 3. Directional ambient and honest bounce (`world/shadows.js` chunk patch, all tiers, ~10 ALU)

The hemisphere light only knows up from down. Patch the hemisphere line of `lights_fragment_begin`
(it runs after the sun loop, so `swSunShadow` is known); every lit material gets it.

```glsl
// uSwHorSun.xyz = ( horizonSun - horizon ) * PI * 0.35, uSwKeyH.xz = key azimuth (unit, world)
vec3 nW = inverseTransformDirection( geometryNormal, viewMatrix );
irradiance += max( uSwHorSun.xyz, 0.0 ) * max( dot( nW.xz, uSwKeyH.xz ), 0.0 );  // glow side
// Bounce comes from lit ground. In shadow the ground close by is dark too.
irradiance -= hemisphereLights[ 0 ].groundColor * ( 0.5 - 0.5 * nW.y ) * 0.45 * ( 1.0 - swSunShadow );
```

Walls on the sunset side turn warm, the far side goes blue, undersides glow over lit sand and go
quiet over shadow. The terrain has its own bounce (`FRAG_LIGHTS`, "S2 bounce"): keep that and skip
the second line there (`#ifdef` on a define the sand material sets). Uniforms by reference through
`THREE.ShaderLib`, the way `swShadowInfo` is shared.

### Step 4. Sky gradient, haze and the edge of the land (`sky.js`, `sky/atmoLayers.js`, all tiers, ALU)

**Three colours, not two.** New `mid` column, used at half path:
`sky = tv < 0.5 ? mix( zen, mid, tv * 2.0 ) : mix( mid, hor, tv * 2.0 - 1.0 )` (smooth the join with a
quadratic: `mix( mix( zen, mid, tv ), mix( mid, hor, tv ), tv )` plus 15% more `mid`).

| Stop | zenith | mid | horizon | horizon, sun side | radMul |
|---|---|---|---|---|---|
| noon | `#3A6CB0` | `#86AEDE` | `#C3CDD6` | `#CFCFC8` | .95 |
| morning | `#2F63A8` | `#7FA8DC` | `#C2C8CF` | `#DED0B4` | .72 |
| golden | `#3C67A8` | `#8C9FC6` | `#C0A698` | `#F2B36B` | .50 |
| dawn | `#36528C` | `#7F8FBD` | `#A8979F` | `#F0936A` | .36 |
| dusk, night | as now | halfway, +10% blue | as now | as now | as now |

Halfway up, noon is then 136 176 220 (S .38) instead of 163 172 192 (S .15) [C]. The beige goes only
into the lowest 1.5 degrees: `skyDustBand()` scale height 0.03 -> 0.012, strength x0.6 by day.

**Haze that steps to blue.** `BETA_AIR` becomes a table value: noon 4.2e-5, morning 5.0e-5, golden
3.5e-5, dawn 4.5e-5, night 2.5e-5. Dust at noon 1.0e-4 -> 0.7e-4, morning 0.6e-4; golden unchanged.
`airColor()` = zenith 0.35 + mid 0.55 + horizon 0.10. Aim at noon for a dark rock face seen above
the 45 m haze: contrast 0.89 at 1 km, 0.71 at 3 km with a visible blue cast, 0.41 at 8 km [C].

**Depth layers.** One broad density wave on the 45 m haze (Medium+, ~6 ALU):
`tauH *= 0.65 + 0.7 * smoothstep( -0.4, 0.6, sin( x/900 + 1.3 sin( z/1300 )) * sin( z/1100 + .7 ) )` at
the ray's end point, so basins hold haze and passes are clear.

**Below the horizon.** The dome under 0 degrees and the far-range skirts below -0.3 degrees use the
terrain's end colour (`swFogEnd`) with a downward darkening of 15% over 10 degrees, never the flat
`hor`; inner lobes of the ranks stop at elevation 0. A missing tile then reads as hazy ground, not
as a hole.

**Planet.** Ring detail filtered by `fwidth( rr )` (fade the 46 and 13 terms before they alias),
contrast x0.5 and radiance x0.6 when the sun is above 15 degrees: a daytime moon, not a drawing.

### Step 5. Contact: two-scale AO and contact shadows (`fx/ao.js`, `fx/post.js`)

**AO.** Same sample count, two radii in one pass, so no extra cost on High:
- even samples in a 1.2 m disc (boots, pebbles, camp props), odd samples in a wide disc of
  `clamp( 0.10 * dist, 2.5, 18.0 )` metres (worm, boulders, plinths);
- the thickness cut-off scales with the disc (0.25 x radius to 0.5 x radius, not a fixed 1.2 m);
- fade distance 150 -> 420 m. The 0.15 cap on screen radius stays.

**Apply it as ambient occlusion.** Give the tone pass `uAmbFrac = Esky / ( Esky + Ekey * sinE )` and
`uShadeLum` (luminance of shaded sand, times exposure). `lit = smoothstep( 1.3, 2.4, lumE / uShadeLum )`;
AO weight = `mix( 1.0, max( uAmbFrac, 0.35 ), lit )`. Drop the 0.6 floor to 0.35 and the fade-out in dark
pixels to `smoothstep( 0.004, 0.02, lumE )`. Shade then has contact, which it lacks today.
Tint the occlusion: `hdr *= mix( vec3( 1.0 ), pow( vec3( ao ), vec3( 0.88, 1.0, 1.12 ) ), w )` (light
that gets into a crease has bounced off warm sand).

**Contact shadows (High+).** In the AO pass, same half-res depth: march 8 steps (Ultra 12) toward
the key light in view space over `clamp( 0.035 * dist, 0.25, 6.0 )` m, thickness 0.25 x length,
jittered by the same 4 x 4 tile. Store in the free B channel, blurred with AO. Apply only where
`lit > 0`: `hdr *= 1.0 - ( 1.0 - uAmbFrac ) * 0.85 * cs * lit`. This catches grass, pebbles, straps and
the worm's lower rings that the cascades miss or bias away. Off within 3 degrees of the horizon.

**Medium.** AO at quarter resolution (480 x 270 at 1080p), 6 samples (3 + 3), 4-tap depth-aware
upsample in the tone pass. Paid for by starting bloom one mip lower on Medium.
**Low.** None. The Caller's decal and the worm's sandline carry contact; ask the worm track to widen
the sandline gradient from ~4 m to ~14 m (0.35 body radii per side) on Low and Medium.

### Step 6. Shadow edges (`shadows.js`, `terrainShadow*.js`)

- **Softness that grows with distance.** three's PCF maps are comparison samplers, so blocker depth
  cannot be read back (no true PCSS without a second binding per map). Substitute: a filter width in
  metres per cascade, since far cascades are where tall casters matter: cascade 0 2.5 cm, cascade 1
  14 cm, cascade 2 50 cm. High 5 / 8 / 8 taps, Ultra 8 / 12 / 12, Medium and Low as now. Own
  `swPcf( map, taps, radiusM )` in `CASCADE_FN`; the rotation noise stays on the 4 x 4 tile.
- **Ultra** map size 2048 -> 3072 for cascade 0 only.
- **No saw teeth on dune shadows.** In `marchShadow`, after the march refine around the best step:
  three samples between the previous and next step, twice (ternary). About +10% bake time in the
  worker, none on the GPU. In the shader, `trust` uses `t` smoothed by a 3 x 3 minimum taken once at
  bake time (`packBakes`), and High reads the near map with the B-spline that the far map already uses.
- **Ring-light shadows** at night: strength 0.6 -> 0.8 now that the key is stronger.
- Moving-caster rule (`cascadeDue`) is untouched.

### Step 7. Sand that answers the light (`sandMaterial.js`, shading only)

- **View-dependent ripples past the detail range (all tiers, ALU, no fetch).** This is the cure for
  painted card and it cannot shimmer, because it is the mean of the ripples, not the ripples.
  At a low angle you see the faces turned toward you:

  ```glsl
  // variance of ripple slope along the wind, from the layers that have faded out
  float swVar = 0.025 * ( swLost / 1.4 ) * swRip;              // 0.025 = measured by the bake test
  float swVn = max( dot( swV, swN0 ), 0.06 );
  float swTilt = clamp( swVar * dot( swV.xz, swW ) / swVn, -0.19, 0.19 );
  swSlope -= swTilt * swW;                                       // before swNSand is built
  ```
  Dune flanks then differ by up to ~20% between the up-wind and down-wind view and change as you ride.
- **Sheen.** Wide lobe toward the sun for sand past 8 m (the terrain spec's S3, never built):
  `spec += key * 0.05 * pow( 1 - NdV, 4 ) * pow( max( mu, 0 ), 6 )`, lit pixels only.
- **Sparkle.** Keep the two hashed layers. Count +60% within 6 m, facet lobe 900 -> 500 toward a low
  sun, and still clamp under the bloom threshold: use `1.4 / exposure` with the new exposures.
- **Floors less orange.** Floor tint x.88 .865 .85 -> x.92 .915 .91, foot x.93 .902 .874 -> x.95 .94
  .925. The contrast between crest and floor now comes from light.
- **Middle distance (30-600 m).** On High+, a second read of `uMacro` at a 37 m tile, turned 0.9 rad,
  slope gain 0.5, faded out by footprint 0.25-0.6 of 3 m: gives the 3-6 m undulations real shading
  out to ~400 m. One fetch. Medium: reuse `swSkin` at gain 1.15 -> 1.5 past 40 m (no fetch).
- **Ripple fade by the long axis.** `swF1` and `swF2` use the mean footprint; at grazing angles the
  long axis passes Nyquist first. Fade by `max( swFp, 0.45 * swFpMax )`. This removes the last moire
  in `lb-300m-day` and `v2t-shimmer-noon`; the view-dependent term takes over with no visible line.

### Step 8. Clouds with form (`sky/skyLayers.js`, new `sky/cloudMap.js`)

**8a, all cloud tiers, first, free:** correct the light. Lit side `sunRad * 0.24 + mid * 0.25`; shaded
base `mid * 0.75 + bounce * 0.10`; silver edge `sunRad * 0.5 * pow( mup, 12 ) * ( 1 - density )`; cirrus
`sunRad * 0.16`. Lit cloud must be the brightest thing in a noon sky after the sun (about 234 231 226
[C]) and never darker than the sky behind it by day.

**8b, Medium and up: march once, look up often.** Draw the clouds into a map, not per screen pixel:
- one hemisphere map (azimuth by a warped elevation, `v = sqrt( y )`), RGBA16F, premultiplied:
  Medium 768 x 192, High 1024 x 256, Ultra 1536 x 384; two of them, cross-faded over one refresh;
- refresh 1/16 of the map per frame (full turn in 16 frames; restart at once on teleport or
  `setTime`);
- each texel marches a slab 1.7-2.6 km up: 14 / 20 / 28 steps, coverage from the existing cloud tile
  (the same formula, so the shadows in `sandMaterial.js` still fit), shape and erosion from the
  64^3 billow volume the storm already bakes (`DK.uVolTex`), 2 light taps, Beer times powder
  (`exp( -t ) * ( 1 - 0.7 * exp( -2t ) )`), flat base, height gradient;
- the dome then does 2 fetches where it does 3 (Medium) or 7 (High) today.
Low keeps no clouds. If the map is under 0.15 ms there, give Low a 384 x 96 map as a bonus.
- Cover per day 0.26-0.40 stays. Add variety by day: 1 in 4 days is nearly clear (0.10), with cirrus
  only. `coverForDay` test bounds change with it.

### Step 9. Dust that light passes through (new `weatherLook/dustPuff.js`; hooks in others' files)

Shared puff texture and lighting, used by the worm's dust, foot dust and dust devils:
- **Atlas** 1024 x 1024 RGBA8, 4 x 4 puffs of 256 px, baked in a worker from the billow volume:
  R density, G thickness toward the viewer, BA normal. Sixteen different silhouettes, no two alike,
  ragged but not star-shaped, longer than tall for half of them.
- **Light** `swDustLight( albedo, density, thick, nW, mu, sunVis )`: transmission toward the sun from one
  offset read of R along the sprite-space sun direction, `T = exp( -2.2 * tauSun )`; sun term
  `T * ( 0.35 + 0.65 * wrap )`, forward lobe HG g 0.75 weighted by `1 - density` (thin edges glow
  against a low sun, cores go dark); ambient = sky from above, warm bounce from below. Reuse
  `dustLimit()`. Dust albedo is `DUST_ALBEDO` (paler and greyer than the sand), not saturated orange.
- **Hooks** (under 15 lines each, marked `// realism hook`): `worm/wormFx.js` `PUFF_FRAG` and
  `fx/particles.js` `FRAG` call the function and read the atlas; `fx/ambient.js` dust devil takes its
  albedo. If the worm track is rewriting puffs, hand them the module instead.
- Low: atlas read and `T` from thickness only (no second fetch).

**Air in the light.** Sun shafts stay (High+). Extend their weight to the worm's dust near a low sun
by adding `0.25 * activity` to the dust factor. True volumetric light is out (section 6).

### Step 10. Hour by hour, then the other tracks' subjects

Sit with each hour (0.262 dawn, 0.33, 0.5, 0.67, 0.725, 0.765, 0.0) and set it against the target
table. Then check worm, rock, spire and Caller at noon, golden and night: lit side under 235, shade
side above 28 by day and 24 at night (creases and the ground line may go lower), clear edge against the background. Night: raise the horizon band behind silhouettes
rather than the land. Storm: re-check `look-weather` views; `STORM_SKY` was tuned under the old curve
(expect to lower its radiance about 10%).

---

## 4. Budgets

Limits: Low and Medium +5%, High +10%. Costs are for the Intel UHD at 1080p [E]; measure each step.

| Step | Low | Medium | High | Ultra |
|---|---|---|---|---|
| 1-2 curve, table | 0 | 0 | 0 | 0 |
| 3 ambient | +0.10 | +0.15 | +0.20 | +0.25 |
| 4 sky, haze | +0.10 | +0.15 | +0.20 | +0.20 |
| 5 AO / contact | 0 | +0.60, bloom -0.40 | +0.70 | +1.2 |
| 6 shadow filter | 0 | 0 | +0.60 | +1.0 |
| 7 sand | +0.15 | +0.20 | +0.60 | +0.6 |
| 8 clouds | 0 | map +0.20, dome -0.25 | map +0.35, dome -0.50 | +0.2 |
| 9 dust (worm in view) | +0.05 | +0.15 | +0.30 | +0.4 |
| **Total, ms** | **+0.4** | **+0.8** | **+2.5** | **+3.4** |
| Allowed | ~0.7 (of ~14) | ~1.0 (of ~20) | ~3.7 (of ~37) | - |

Memory: cloud maps 2.3 MB Medium, 4.2 MB High, 9.4 MB Ultra; dust atlas 4 MB (5.3 with mips); Ultra
cascade 0 +20 MB. Draw calls: +1 (cloud strip). No new light, no new shadow pass. No per-frame
allocation: every uniform is written in place.

If a tier goes over: High drops cascade 2 to 5 taps, then the 37 m sand read, then contact shadows to
6 steps. Medium drops AO to 4 samples. Never cut steps 1-4: the light is the same on every tier.

---

## 5. Views to add (`tools/views/v2-light.json`)

Run `v2l-warmup` first. All on High unless named. `R` stands for `ctx.debug.rocks.view(...)` in `js`.

| View | x, z | t | Camera | What it proves |
|---|---|---|---|---|
| `v2l-warmup` | -1350, -1350 | .5 | game, settle 12 | - |
| `v2l-near-noon` / `-golden` / `-night` | -1350, -1350 | .5 / .725 / 0 | R eye 1.7, yaw 2.6, pitch -.18, fov 60 | ripples, sparkle, grain |
| `v2l-game-noon` / `-golden` / `-night` | -1350, -1350 | .5 / .725 / 0 | game, yaw .6, pitch .15 | Caller contact, shade colour |
| `v2l-game-dawn`, `-morning`, `-dusk` | same | .262 / .33 / .765 | game, yaw 3.6 | distinct hours, no grey sky |
| `v2l-far-noon` / `-golden` / `-night` | -1350, -1350 | .5 / .725 / 0 | R eye 45, yaw 2.6, pitch -.12, fov 60 | haze steps, view-dependent sand |
| `v2l-far-upwind` | -1350, -1350 | .4 | as above, yaw turned by pi | far sand differs from the other side |
| `v2l-sky-noon`, `-golden` | -1350, -1350 | .5 / .72 | R eye 3, yaw 3.14 / .6, pitch .35, fov 75 | cloud form, brightness |
| `v2l-shade-feet` | -1350, -1350 | .725 | game, yaw 2.2, close | boots in shade have contact |
| `v2l-worm-noon`, `-golden`, `-night` | as `worm-noon`, `worm-flank-golden` | .5 / .715 / 0 | same `mountDevWaker` call | wide AO, shadow colour, dust |
| `v2l-rock-noon`, `-golden` | the `v2p-butte-face` pose | .5 / .725 | same | bounce, shade not crushed |
| `v2l-spire-golden`, `-night` | the `spire-gamecam-golden` pose | .725 / 0 | same | dark side above 28, at night 24 |
| `v2l-ao` | last in the file | .5 | worm pose, `ctx.systems.post.debugAO = true` | both AO scales |
| `v2l-low-*`, `v2l-medium-*` | game-noon, game-golden, far-noon | | `settings.set('quality', ...)` | same light on every tier |

`tools/shots.mjs` (not owned; hook under 15 lines): wait up to 60 s for tiles, bakes and
`terrain.textures.ready`; name a late capture `<name>.NOTREADY.png`; release the worm dev camera and
`debugAO` between views. Without it, half of these pictures will be judged with holes in them.

Accept when: noon has readable form at 45 m; no sky patch between 3 and 40 degrees up has S under
0.12 by day; every open-sand shadow has B >= R - 4; the worm's foot is visibly darker over 5 m or
more; no saw teeth in the golden far view; clouds are brighter than the sky; the three tiers have the
same colours.

## 6. Tests

Change (say so in the commit): `lighting-table.test.js` (55 degrees, new exposure and key / sky rows,
key : sky on *luminance* at least 3.5 by day; the new noon is 4.0, morning 4.7), `look-terrain-sky.test.js` (cover bounds, `airColor`
arguments, grade contrast), `lighting-shadows.test.js` (filter width in metres per cascade).

New, `tests/v2-light-*.test.js`, all pure and fast:
1. `tone`: a JS copy of the curve read from the same constants module: monotonic, continuous at the
   joins (step under 1e-3), grey stays grey, sand hue moves less than 4 degrees from 0.05 to 1.0.
2. `targets`: light table + curve + grade for sand A at every stop within +-12 of section 3 step 2;
   shadow B >= R - 4; noon toward / away sand differs by at least 25 levels.
3. `sky`: halfway sky S at least 0.25 by day; no hue between 240 and 300 except at dawn and dusk.
4. `haze`: transmission for noon at 1 / 3 / 8 km inside +-0.05 of step 4; blue in-scatter grows.
5. `shadowBake`: a sinusoidal crest line gives an edge with under 0.5 texel RMS from the exact line;
   the refined march never returns less than the coarse one.
6. `cloudMap`: tile scheduler covers every texel once per cycle; projection and its inverse agree.
7. `dustPuff`: 16 different silhouettes (pairwise difference over 10%), density 0 at every cell edge.
8. `rippleVariance`: the 0.025 constant matches the baked ripple texture within 20%.
9. Shader anchors: the hemisphere patch finds its line in this version of three and falls back with
   one warning when it does not.
Then `npm run build`, `npm run check-release`, perf before and after on the same views.

## 7. Not achievable here, and the substitute

| Wanted | Why not | Substitute |
|---|---|---|
| Real-time global illumination | far over budget on integrated graphics | per-hour bounce colour, directional ambient, warm-tinted AO |
| True volumetric light and dust (froxels) | needs a 3D pass and temporal history | analytic height haze with density waves, half-res shafts, puffs that shade themselves |
| Temporal anti-aliasing and accumulation | no motion vectors for the worm, cloth, dust | MSAA 4x on High and Ultra, FXAA below, detail faded by footprint, 4 x 4 noise tile with an exact blur |
| Physically correct soft shadows | comparison samplers hide the blocker depth | filter width in metres per cascade, contact shadows at the foot |
| Fully volumetric clouds per pixel | 20-60 ms | marched into a small sky map, 1/16 per frame. They cannot be flown through or pass behind a mesa's shoulder with parallax |
| A measured atmosphere (multiple scattering tables) | possible, but it takes art control away and must match the fog | hand-set three-colour sky checked by tests |
| Auto exposure | reading the frame back stalls the GPU; the bible forbids it | fixed exposure per hour |
| AO or contact shadows on Low | 1-2 ms of a 14 ms frame | decal, sandline, baked cavity |

## 8. Risks

- **Everyone's colours move.** Merge steps 1-4 early and alone, with the before / after sheet, so
  the worm, rock, structure and character tracks tune under the final light.
- The lower noon sun lengthens shadows on play areas and puts more near-map bakes on the worker at
  noon. Watch `farShadow.stats()` duty: under 25%.
- The AO wide disc can halo behind the Caller at the game camera: check `v2l-game-*` at the
  silhouette first; the thickness rule is the control.
- The cloud map must re-anchor with the terrain's cloud shadows; keep one shared GLSL function for
  the coverage formula instead of the two copies there are now.
- Program cache keys must change with every shader edit (`sandwake-terrain-6` -> `-7`).

## 9. Hooks in files this track does not own

None yet. Expected: `worm/wormFx.js` (dust light, sandline width), `fx/particles.js` (dust light),
`fx/ambient.js` (dust devil colour), `tools/shots.mjs` (readiness), `world/terrain.js` (copy two new
uniforms). Each under 15 lines and marked `// realism hook`.

## 9. Built (branch `v3/scene-light`)

Steps 1-4 on all tiers, step 5's two-scale AO on High and Ultra, the light fix of step 8a, and from
step 7 the floor tints and the view-dependent ripples. Judged on captures (`tools/views/v2-light.json`), where three numbers
changed from the plan:

- **Exposure** noon 1.05 -> 1.26, morning 1.30 -> 1.55, golden 1.85 -> 2.0, with `radMul` lowered to
  match (.84, .62, .47): the planned values left sand brown under a bright sky. Flat sand is now
  220 184 139 at noon, 180 142 109 in the morning, 119 90 82 at golden; `tests/v2-light.test.js`
  holds them.
- **Golden sky fill** `#8FB0FF` .68 -> `#9CB4FA` .74: shade was slate grey. It is now neutral.
- **Air** noon 4.2e-5 -> 3.6e-5, morning 5.0e-5 -> 4.4e-5: far sand turned mauve before it turned blue.

Added: rock ranges stand behind blue air (warm toward a low sun), and the near dune rank and the
colour the land ends in carry the same air, so there is no beige strip under the ranges.

Not built: contact shadows, AO on Medium, shadow edges (step 6), sparkle, sheen and the 37 m sand
read (step 7), the cloud map (8b), dust lighting (9), and the hour-by-hour pass on other tracks'
subjects (10). No quiet-machine frame times were taken.

Low, `dunes`, Intel UHD, interleaved with the commit before (best second, ms): new 21.7, old 21.7,
new 21.2, old 20.5. The machine was busy and the frame CPU-bound with no GPU column, so this shows
no large loss, not that the GPU cost is zero. Other tiers were not measured. Storm views were not
looked at again.
