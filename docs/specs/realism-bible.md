# SANDWAKE — Realism Bible
Rendering rules every coder follows and the reviewer checks. `docs/PLAN.md` stays the source of truth for
design and contracts; this file says *how* the picture is made to look photographed. Each section names the
file that owns the technique (PLAN 5.1 / 7). Numbers are starting values: tune within ±20% in review, but
never drop the method.

Status of the numbers: the light levels and display targets in section 1 were computed offline with the exact
three.js ACES operator, not measured in a running build. Treat hex targets as ±25 per channel. Items marked
**[proposal]** go beyond PLAN and need the owner of the named file to accept them (and PLAN updated if a
section 6 contract changes).

## 0. Pipeline invariants (all packages)
1. Units: 1 world unit = 1 m. Real sizes only (section 8). Gravity 9.81 m/s² for every particle.
2. Colour: `THREE.ColorManagement.enabled = true`, `renderer.outputColorSpace = SRGBColorSpace`. Every hex in
   this file is sRGB-encoded; create with `new THREE.Color(hex)` (auto-linearised) and interpolate in linear
   space. Albedo canvases: `SRGBColorSpace`. Normals, slopes, masks, roughness, LUTs: `NoColorSpace`.
3. HDR: the scene renders into an `RGBA16F` (`HalfFloatType`) target. Tone mapping happens once, in the last
   pass of `src/fx/post.js`. No material tone maps or gamma-encodes itself. On Low without a composer, use
   `renderer.toneMapping = ACESFilmicToneMapping` and custom shaders include `<tonemapping_fragment>` +
   `<colorspace_fragment>`.
4. Light units: three.js r155+ physical units. `DirectionalLight.intensity` and `HemisphereLight.intensity`
   are irradiance `E`; diffuse radiance = `albedo * E / PI`. Custom shaders must use the same convention so
   Table 1A applies to everything.
5. Albedo limits (linear luminance): min 0.045 (sRGB ~58), max 0.75 (sRGB ~225). ACES has a hard toe; anything
   darker turns into a black hole. Dark things are made dark by shadow and roughness, not by black paint.
6. Every lit surface and every particle goes through the same `applyAtmosphere()` (section 3); the sky uses
   the same horizon colours. One missing material shows up as a cut-out.
7. Every detail layer fades by **pixel footprint**, never by a hard distance (section 2.2).
8. **[proposal]** Shared lighting state `ctx.world.atmo = { uniforms, glsl }`, owned by `src/world/sky.js`:
   `uSunDir uSunCol uSunE uSkyCol uSkyE uBounceCol uFogHorizon uFogSunSide uBetaDust uBetaAir uHDust uHAir`
   `uFogBase uExposure uShadowStrength uRippleDir uStorm uTime`, `uWind` (xy = gust direction, z = strength),
   plus the GLSL of section 3.1. Materials share these uniform objects by identity. `ctx.world.sunColor` =
   Table 1A key colour (hue only), `ctx.world.fogColor` = `uFogHorizon`. If WP0 chose other names, use them.

## 1. Light, exposure, white balance — `src/world/sky.js`, `src/fx/post.js`
### 1.1 Sun path and key stops
Day fraction `t` (0.25 sunrise, 0.5 noon). With `a = 2*PI*(t - 0.25)`, E = +X, S = +Z:
`sunDir = normalize(cos(a)*E + sin(a)*(0.927*UP + 0.375*S))` → max elevation 68° at noon, so there is always a
readable shadow. `sin(elev) = 0.927*sin(a)`.

| Stop | t | Sun elev. | Notes |
|---|---|---|---|
| Night | 0.79 → 0.215 | < −12° | key light = ring-light of the planet (fixed dir, elev. 24°) |
| Dawn | 0.255 | +2° | clean, cool sky, pink-orange first light |
| Morning | 0.33 | 27° | clearest air of the day |
| Noon | 0.50 | 68° | flat, bright, pale horizon |
| Afternoon | 0.67 | 27° | Morning row, sun `#FFDDB4`, dust ×1.3 |
| Golden hour | 0.725 | 8° | hero look: long shadows, thick warm haze |
| Dusk | 0.765 | −5° | afterglow: key dir clamped to elev. +3°, no hard shadows |

Interpolate every column of Tables 1A/1B between adjacent stops with `smoothstep`, in linear RGB. The key
light is forced through `E = 0` at sun elevation −9° (t ≈ 0.223 and 0.777); swap its direction between sun and
ring-planet exactly there. `uShadowStrength` goes 1 → 0 between sun elevation +1° and −2°, and is 0.6 for the
ring-light.

### 1.2 Table 1A — lights and exposure (authoritative, scene-referred)
`E` = irradiance at normal incidence. Colours are hue carriers (max channel ≈ 1).

| Stop | Key colour | Key E | Sky (hemi up) | Sky E | Exposure | Key:sky on a facing surface |
|---|---|---|---|---|---|---|
| Night | `#A9C0FF` | 0.30 | `#8FA8F0` | 0.30 | 3.6 | 1.0 |
| Dawn | `#FF9A5C` | 0.90 | `#B4B2F0` | 0.36 | 2.8 | 2.5 |
| Morning | `#FFE3C2` | 2.5 | `#AFCBFF` | 0.60 | 1.6 | 4.2 |
| Noon | `#FFF0DC` | 3.0 | `#B4D0FF` | 0.75 | 1.2 | 4.0 |
| Golden hour | `#FFB974` | 1.7 | `#B9C4F2` | 0.45 | 2.2 | 3.8 |
| Dusk | `#FF7A45` | 0.20 | `#98A2EA` | 0.36 | 3.2 | 0.6 |

- **Bounce** (hemisphere ground colour, per channel, recomputed each frame):
  `uBounceCol = regionSandAlbedo * (uSunCol*uSunE*max(sunDir.y, 0.0) + uSkyCol*uSkyE)`. At noon this is ≈ 0.95
  in luminance: under-surfaces and vertical rock in a desert are lit warm from below and cool from above. This
  is the single strongest "it's a real desert" cue on rock and on the Waker's flanks. Do not replace it with a
  grey ambient.
- **Exposure** is a fixed table (a camera operator, not an eye): no luminance-metering auto-exposure. Storm
  multiplies exposure by 0.85. `uExposure` is applied in the tone-map pass.
- **White balance** is locked to daylight (D65 working space, no auto WB). Golden hour must stay orange,
  shadows must stay blue-mauve. Never normalise the key light to white.
- **Tone map**: ACES filmic, identical to three.js `ACESFilmicToneMapping` (includes the /0.6 pre-scale), then
  a black-level lift of 0.004 (display-linear): `c = c*(1.0-0.004)+0.004`. The lift stands in for lens veiling
  glare and keeps the ACES toe from crushing shadows.

### 1.3 Table 1B — sky and fog radiance (scene-referred)
Radiance = `linear(hex) * RadMul`. `Fog` in-scatter colour = the horizon colour, by definition.

| Stop | Zenith | Horizon (away from sun) | Horizon (sun side) | RadMul | β dust (1/m) | H dust (m) |
|---|---|---|---|---|---|---|
| Night | `#101C3A` | `#25355C` | `#2E416C` | 0.38 | 1.0e-4 | 250 |
| Dawn | `#3B4E84` | `#8D8AA6` | `#F0936A` | 0.31 | 1.6e-4 | 120 |
| Morning | `#2F63A8` | `#A9AFB0` | `#D9C7A6` | 0.62 | 1.0e-4 | 200 |
| Noon | `#3A6CB0` | `#A6A9A4` | `#B9B7AC` | 0.84 | 1.2e-4 | 300 |
| Golden hour | `#46639A` | `#A79A98` | `#F2B36B` | 0.41 | 2.2e-4 | 220 |
| Dusk | `#232E5C` | `#4F5279` | `#D9683F` | 0.24 | 2.0e-4 | 180 |

Storm (`uStorm` 0..1, owned by `src/world/weather.js`): lerp β dust → 2.5e-2 (visibility ≈ 120 m), H dust →
2000, both horizon colours and zenith → `#B88A58` × RadMul × 0.8, key E × 0.25, sky E × 1.6 with sky colour →
`#E0B88A`.

Sky dome shader (`sky.js`), `d` = view direction, `mu = dot(d, sunDir)`:

```glsl
vec3 hor = mix(uFogHorizon, uFogSunSide, pow(saturate(mu*0.5+0.5), 6.0));
float up  = 1.0 - exp(-max(d.y, 0.0) * 5.5);          // horizon whitening band ~10 deg
vec3 sky = mix(hor, uZenith, up);
sky = mix(sky, hor, step(d.y, 0.0));                   // below horizon = fog colour, always
// dawn/dusk only: antisolar pink belt 2..8 deg above a blue-grey earth-shadow band
float belt = uBelt * saturate(-mu) * smoothstep(0.02,0.07,d.y) * (1.0-smoothstep(0.09,0.17,d.y));
sky = mix(sky, uBeltCol, belt * 0.55);                 // uBeltCol #C49AA0 * RadMul, uBelt 0..1
// sun: 0.53 deg disc, HDR, plus a tight aureole. Extinction reddens it near the horizon.
float disc = smoothstep(0.999986, 0.999991, mu);       // cos(0.30 deg)..cos(0.25 deg), highp
sky += uSunCol * uSunE * (40.0*disc + 1.2*pow(saturate(mu), 1500.0) + 0.10*pow(saturate(mu), 48.0));
```

The ringed planet and stars are drawn *behind* the atmosphere (`col = sky + body * transmittance`): a
celestial body is never darker than the sky around it. Stars fade out below 8° elevation and when
`uSunE*sunDir.y > 0.05`. Planet angular diameter 7°, ring span 16°: a landmark, not a matte painting.

### 1.4 Table 1C — display targets for the reviewer (predicted, ±25 per channel)
Colour-pick a 16×16 px average on a screenshot. "Sand lit" = flat sand at Morning/Noon/Night, a sun-facing
slope (N·L ≈ 0.6) at Dawn/Golden/Dusk. "Rock" = vertical strata face, mid-red bed. `Y` = sRGB-coded luminance
0–255. Ratio = linearised lit:shadow luminance.

| Stop | Sand lit | Y | Sand shadow | Y | Ratio | Rock lit | Rock shadow | Zenith | Horizon |
|---|---|---|---|---|---|---|---|---|---|
| Night | `#473E3D` | 64 | `#342E2E` | 47 | 1.5 | `#3F2723` | `#241615` | `#0F1837` | `#1D346C` |
| Dawn | `#A55338` | 106 | `#46302D` | 53 | 2.6 | `#942D1C` | `#2C1614` | `#2A4182` | `#938FAA` |
| Morning | `#B08457` | 140 | `#4C3D31` | 64 | 3.4 | `#BF6B3B` | `#4C2117` | `#1E66B2` | `#B8BCBC` |
| Noon | `#D0AC7C` | 178 | `#544030` | 68 | 5.3 | `#C07141` | `#642A19` | `#3473BA` | `#B6B8B4` |
| Golden hour | `#BD7744` | 136 | `#4B382D` | 60 | 3.5 | `#B44C24` | `#371A14` | `#3B5F9F` | `#AFA3A2` |
| Dusk | `#5D3230` | 62 | `#3B2D2E` | 48 | 1.4 | `#481816` | `#251514` | `#131C48` | `#3D416D` |

### 1.5 Shadows — `sky.js` (light), `src/world/terrain.worker.js` + `sandMaterial.js` (far)
- **Shadow map**: one camera-following ortho map (cascades per section 9). Casters: Waker, Caller, rocks,
  scatter, spires, palms. **Terrain does not cast into the shadow map** — this removes grazing-sun acne on
  dunes, the most common desert artefact, and ~40% of the shadow pass.
- Stabilise: snap the light-space origin to whole texels. Normal-offset bias 1.5 texels plus slope-scaled
  bias; verify at t = 0.26 (sun at 2°). PCF world radius ≥ 8 cm; real penumbra width is
  `0.0094 * distanceToCaster`, so Ultra widens the kernel with blocker distance.
- **Far/terrain shadows [proposal]** — baked horizon angles, infinite range, zero frame cost. The worker
  stores, per chunk, an `RGBA16F` texture (LOD0 ≤ 1 m/texel, bilinear): `RG` = heightfield slope
  `(dh/dx, dh/dz)` from central differences with a 0.5 m step (never from averaged mesh normals — that rounds
  the crests), `B`/`A` = tangent of the horizon elevation toward the sunrise / sunset azimuth (azimuth of the
  sun at elevation 10°).

```js
// terrain.worker.js — per texel, once for (ax,az) = sunrise azimuth, once for sunset
let maxTan = 0, step = 4, d = 0;
for (let i = 0; i < 20; i++) {            // reaches 1.37 km: a 150 m butte at 6 deg sun
  d += step; step *= 1.25;
  const tn = (heightAt(x + ax * d, z + az * d) - h0) / d;
  if (tn > maxTan) maxTan = tn;
}
```

  Budget ≤ 250 ms of worker time per chunk: bake horizons at half resolution and, for d > 64 m, march a cached
  16 m height grid instead of calling `heightAt`.

```glsl
// sandMaterial.js / rockMaterial.js (rocks sample the terrain texture under them)
float hzTan  = uSunDir.x > 0.0 ? macro.b : macro.a;
float sunTan = uSunDir.y / max(length(uSunDir.xz), 1e-4);
float terrainShadow = smoothstep(hzTan - 0.010, hzTan + 0.010, sunTan);   // ~0.6 deg penumbra
float shadow = min(shadowMapTerm, terrainShadow);
shadow = mix(1.0, shadow, uShadowStrength);
```

  At night set `terrainShadow = 1.0` (the bake is for the sun's azimuths only; ring-light terrain shading
  comes from N·L, which is enough at night contrast). Result: every dune in 12 km throws a correct long shadow
  at golden hour, and there is no visible edge where the shadow map ends.

## 2. Sand — `src/world/sandMaterial.js`, `src/world/textures.js`, `src/world/heightfield.js`
### 2.1 What makes sand read as sand (and the method for each)
| Real property | Method | Where |
|---|---|---|
| Asymmetric dunes: windward 8–15°, slip face 32–34°, never steeper | Profile along the prevailing wind; clamp lee slope to tan 0.65; crest is a C0 crease | `heightfield.js` |
| Razor crest | Slopes from 0.5 m differences in the chunk texture; ≤ 2 m vertex spacing within 150 m; LOD error ≤ 2 px on skylines | `terrain.worker.js` |
| Ripples λ 8–15 cm, crests ⟂ wind, Y-junction defects | Procedural slope map, 3 scales, wind frame, domain warp (2.3) | `textures.js`, `sandMaterial.js` |
| Slip faces are smooth with faint avalanche tongues | Ripple mask off on lee slopes ≥ 30°; downslope streak noise ±4% albedo | `sandMaterial.js` |
| Rough, retro-reflective diffuse (brighter looking down-sun) | Oren–Nayar σ = 0.5 (2.4) | `sandMaterial.js` |
| Pale and desaturated at grazing angles, toward the sun | Sky sheen + albedo desaturation by `1-NdV` (2.4) | `sandMaterial.js` |
| Glitter from grain facets | World-space hashed facets, 2 cell sizes, footprint-faded (2.5) | `sandMaterial.js` |
| Soft glowing crest terminator | Narrow warm wrap, only on the terminator band (2.4) | `sandMaterial.js` |
| Blue-mauve shadows filled by warm bounce | Sky E + trough fill term (2.4) | `sandMaterial.js` |
| Wind-sorted grain colour | Two tones by slope/height/noise per region (2.6) | `sandMaterial.js` |
| Blowing sand | Saltation veil in shader + crest spindrift particles (2.7) | `sandMaterial.js`, `fx/particles.js` |

### 2.2 Footprint fade — the anti-shimmer rule (use for every detail layer in every material)
```glsl
vec2 fx = dFdx(wp.xz), fy = dFdy(wp.xz);
float fpMax = max(length(fx), length(fy));         // metres per pixel, conservative
float fpGeo = sqrt(length(fx) * length(fy));       // use on High+ together with 16x anisotropy
float layerFade(float fp, float lambda){ return 1.0 - smoothstep(0.25, 0.60, fp / lambda); }
// below, fp = fpMax (Low/Medium) or fpGeo (High+); Nmacro = normalize(vec3(-macro.r, 1.0, -macro.g))
```

A layer of wavelength λ is gone before Nyquist (`fp = λ/2`). The energy it loses is not dropped: it moves into
roughness (2.4), so distant sand becomes a broad soft sheen instead of a flat matte, and there is no visible
"detail horizon". Resolution- and FOV-independent by construction.

### 2.3 Ripples
**Texture** (`textures.js`, `makeRippleSlopeMap(size)`): one tileable **slope map** (not a normal map: slopes
add and mip-filter linearly). Tile = 12 m, exactly 108 crests → λ = 11.1 cm, 1.17 cm/texel at 1024². In the
wind frame (`u` downwind, `v` along crests):

- phase `φ = 108*u + 1.6*pfbm(u*9.0, v*1.5)` (`u,v` in 0..1, `pfbm` = periodic fBm, 3 octaves). Low frequency
  along `v` keeps crests continuous for 10–20 λ; the warp makes crests fork and merge instead of running as
  ruled lines.
- profile on `s = fract(φ)`: stoss rise over `s < 0.70` as `pow(s/0.70, 1.15)`, lee fall over the rest as
  `1 - (s-0.70)/0.30`; blur 1.5 texels; height amplitude `λ/14` = 7.9 mm. Gives stoss slope ≈ 0.10 (6°), lee ≈
  0.24–0.35 (13–19°).
- channels: `RG` = `(dh/du, dh/dv)*0.8+0.5`, `B` = height 0..1, `A` = grain-size noise (drives albedo and
  roughness variation). Export `sigma2` = mean squared slope (≈ 0.02–0.03).
- Generate full mip chain; anisotropy per section 9; `RepeatWrapping`.

**Sampling** (`sandMaterial.js`). `uRippleDir` is the *prevailing* wind (constant per session, from the seed),
not the gusting `ctx.world.wind.dir`: rotating UVs with gusts would make the pattern swim (1° of rotation
moves it 87 m at 5 km from the origin). Gusts drive streamers, particles, cloth and audio only; they stay
within ±20° of prevailing.

```glsl
vec2 W = uRippleDir, Wp = vec2(-W.y, W.x);
vec2 warp = 0.40 * vec2(vnoise(wp.xz * 0.040), vnoise(wp.xz * 0.040 + 17.0));   // metres
vec2 q  = wp.xz + warp;
vec2 uv = vec2(dot(q, W), dot(q, Wp));
vec4 r1 = texture2D(tRipple, uv / 12.0);                         // lambda 0.111 m
vec4 r2 = texture2D(tRipple, rot(uv, 0.16) / 49.3);              // lambda 0.456 m, 9 deg off
vec2 s3 = duneSkinSlope(wp.xz);                                  // lambda 3..6 m, 2-octave noise
float f1 = layerFade(fp, 0.111), f2 = layerFade(fp, 0.456), f3 = layerFade(fp, 4.0);
// slip-face mask: lee slopes at 28..34 deg carry no ripples
float lee  = smoothstep(-0.1, 0.4, dot(normalize(Nmacro.xz + 1e-5), W));
float slip = (1.0 - smoothstep(0.845, 0.885, Nmacro.y)) * lee;
float rip  = (1.0 - slip) * uRippleAmount;                       // per region: salt pan 0.0
vec2 sl = (r1.xy - 0.5) * 1.25 * f1 * rip + (r2.xy - 0.5) * 1.25 * 0.8 * f2 * rip;
vec2 slope = macro.rg + sl.x * W + sl.y * Wp + s3 * f3;          // slope space: just add
vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
float lost = rip * ((1.0 - f1) + 0.8 * (1.0 - f2)) * uSigma2;    // variance moved to roughness
```

**Anti-tiling**, in order of importance: (1) the 0.4 m domain warp; (2) two incommensurate scales of the same
map, rotated 9°; (3) each layer fades out before three of its tiles fit on screen; (4) macro albedo/roughness
noise at 40 m, 170 m and 900 m periods (2.6); (5) Ultra only: stochastic (hex-grid) sampling for `r1`. Ripples
are never scaled up to "read better": a 1 m ripple next to a 1.75 m Caller turns the dune into a sandbox.

### 2.4 Lighting model
```glsl
float orenNayar(float NdL, float NdV, float LdV){          // sigma 0.5: A 0.784, B 0.331
  float s = LdV - NdL * NdV;
  float t = s > 0.0 ? max(NdL, NdV) : 1.0;
  return max(NdL, 0.0) * (0.784 + 0.331 * s / t);
}
// --- inputs: N, V, L = uSunDir, albedo, shadow (1.5), r1.b = ripple height
float NdL = dot(N, L), NdV = saturate(dot(N, V)), LdV = dot(L, V);
float gr  = pow(1.0 - NdV, 3.0);                           // grazing factor
albedo = mix(albedo, vec3(dot(albedo, vec3(0.2126,0.7152,0.0722))) * vec3(1.03,1.0,0.96), 0.25*gr);
// ripple troughs self-shadow when the sun is low (normal maps cannot cast)
float trough = mix(1.0, smoothstep(0.0, 0.5, r1.b), 0.5 * f1 * saturate(1.0 - 4.0 * dot(Nmacro, L)));
vec3 sun  = uSunCol * uSunE * shadow * trough;
vec3 diff = sun * orenNayar(NdL, NdV, LdV);
// crest terminator wrap: narrow, warm, lit side only. Wider than 0.15 flattens the dunes.
float wrap = saturate((NdL + 0.12) / 1.12) - saturate(NdL);
diff += sun * wrap * vec3(1.0, 0.72, 0.54) * 0.6;
// ambient: sky from above, bounce from below, plus fill from the lit slope opposite
float hemi = N.y * 0.5 + 0.5;
vec3 amb  = uSkyCol * uSkyE * hemi + uBounceCol * (1.0 - hemi);
amb += uBounceCol * 0.12 * (1.0 - shadow);                 // trough fill inside cast shadow
// specular: grains are rough quartz. Roughness rises as ripples leave the screen.
float rough = clamp(sqrt(0.62*0.62 + 2.0 * lost) + 0.12 * (r1.a - 0.5), 0.45, 0.95);
vec3 spec = sun * saturate(NdL) * ggx(N, V, L, rough, 0.045) * 0.5;
spec += uFogHorizon * 0.25 * pow(1.0 - NdV, 4.0);          // sky sheen: far sand pales toward sky
vec3 col = albedo / PI * (diff + amb) + spec + glitter(…); // then applyAtmosphere(col, wp)
```

Consequences to verify: looking down-sun the sand is more saturated and slightly brighter than Lambert
(backscatter); looking up-sun at a low angle it is paler with a broad sheen; shadows are
`albedo * (sky + bounce)` and therefore cooler in hue than lit sand at every time of day.

### 2.5 Glitter
```glsl
float glitterLayer(vec3 wp, vec3 N, vec3 H, float cell, float fp, float density){
  vec2 g = wp.xz / cell; vec2 id = floor(g); vec2 f = fract(g) - 0.5;
  vec3 r = hash32(id);                                   // stable in world space: no swimming
  if (r.z > density) return 0.0;
  vec3 fn = normalize(N + (r - 0.5) * 1.3);              // facet tilted up to ~33 deg
  float lobe  = pow(saturate(dot(fn, H)), 900.0);        // ~1% of facets lit at any time
  float grain = 1.0 - smoothstep(0.15, 0.45, length(f + (r.xy - 0.5) * 0.5));
  return lobe * grain * (1.0 - smoothstep(0.4, 0.8, fp / cell));
}
vec3 glit = uSunCol * uSunE * shadow * (8.0 * glitterLayer(wp,N,H,0.006,fp,1.0)    // to ~4 m
                                      + 4.0 * glitterLayer(wp,N,H,0.030,fp,0.3));  // to ~20 m
```

Sparkles are 1–3 px, HDR (so bloom gives each a 2–4 px halo), twinkle as the view moves, are densest looking
toward the sun, vanish in shadow, and do not exist beyond ~25 m. Beyond that their mean energy is already in
the broadened GGX lobe. No screen-space noise sparkle, ever.

### 2.6 Albedo
| Region | Tone A (crests, windward, fine) | Tone B (troughs, coarse) | Notes |
|---|---|---|---|
| Vael Erg, Windcut floor, Tharn rim | `#C2A075` | `#B08456` | default |
| Emberfall Shelf | `#B8734A` | `#9A5536` | iron-rich red |
| Saltglass Pan | `#E4DED0` | `#B9AE9A` (cracks) | ripples off, roughness 0.35–0.6 |
| Kessamir / Ashen sand pockets | `#B79A78` | `#8C7460` | greyer, mixed with rubble |

`albedo = mix(B, A, saturate(0.5 + 0.35*(r1.a - 0.5)*f1 + 0.30*n170 + 0.20*n40 + 0.25*slip))`, then multiply
by `1 + 0.06*n40 + 0.05*n170 + 0.04*n900` (signed value noises at 40/170/900 m) and shift hue ±2% with `n900`.
Slip faces: +5% value, −10% saturation (fine, freshly avalanched grains). Wet sand at the oasis shore: albedo
× 0.55, roughness 0.3, within 3 m of water.

### 2.7 Blowing sand
- Saltation veil (shader): `v = fbm(vec2(uvWind.x*0.15 - uTime*uWind.z*0.9, uvWind.y*1.2))`, thresholded at
  `1.0 - 0.6*windStrength`; adds up to +8% albedo value and softens ripple contrast by 30% under it; only on
  windward slopes and crests, faded by `layerFade(fp, 1.5)`.
- Crest spindrift (`fx/particles.js`, spawn points = crest list the worker exports per chunk, where the slope
  sign flips along the wind): soft lit sheets 2–6 m long streaming downwind off crests when
  `wind.strength > 0.5`. Backlit at low sun they are the brightest dust in frame.

## 3. Atmosphere — `src/world/sky.js` (maths, uniforms), `src/fx/post.js` (shafts, shimmer)
### 3.1 Height fog and aerial perspective (one function, used by everything)
Two exponential layers: ground-hugging **dust** (grey-warm, scale height from Table 1B) and thin **air**
(wavelength-dependent, `uBetaAir = 2.5e-5 * vec3(0.45, 1.0, 2.2)`, `uHAir = 2500`). Density
`ρ(y) = β * exp(-(y - uFogBase)/H)`; `uFogBase` = the heightfield's low-frequency base elevation under the
camera (dunes removed), eased over 5 s. The optical depth along a ray is analytic:

```glsl
float layerDepth(float camY, float dy, float dist, float H){
  float k = dy / H;
  float f = abs(k) > 1e-3 ? (1.0 - exp(-k)) / k : 1.0 - 0.5 * k;
  return dist * min(exp(-(camY - uFogBase) / H), 4.0) * f;
}
vec3 applyAtmosphere(vec3 col, vec3 wp){
  vec3 v = wp - cameraPosition; float d = length(v); vec3 dir = v / d;
  vec3 tau = uBetaDust * layerDepth(cameraPosition.y, v.y, d, uHDust)
           + uBetaAir  * layerDepth(cameraPosition.y, v.y, d, uHAir);
  vec3 T = exp(-tau);
  float sunSide = pow(saturate(dot(dir, uSunDir) * 0.5 + 0.5), 6.0);
  return col * T + mix(uFogHorizon, uFogSunSide, sunSide) * (1.0 - T);
}
```

`uBetaDust = β * vec3(1.0, 1.04, 1.10)`. Design check at noon, horizontal ground-level ray: T = 0.96 at 300 m,
0.87 at 1 km, 0.42 at 6 km, 0.18 at 12 km. Golden hour: 0.78 at 1 km, 0.23 at 6 km. Visibility ≈ `3.0/β`.

Why this gives the stacked-ridge look without extra work: (a) each kilometre between ridges costs 13–22%
contrast, so every ridge is a visibly paler step; (b) the dust is densest low down, so a far ridge is paler at
its base than at its crest; (c) the air term removes red more slowly than blue is added, so far shadows turn
blue while far highlights stay warm; (d) in-scatter is the horizon colour, so the last ridge dissolves into
the sky with no seam.

**Far terrain ring [proposal]** (`src/world/terrain.js`, Medium+): one 128×128 clip-ring mesh from 0.8 × chunk
view distance to 24 km, heights from `heightAt`, re-centred every 500 m of camera travel (built in the
worker), drawn with the sand far path (macro slope + albedo + atmosphere). T at 24 km is ≈ 0.02, so its outer
edge is invisible. Low: no ring; raise β so that `T(viewDistance) ≤ 0.1`.

### 3.2 Layered haze between ridges
Low/Medium: 3.1 is the layering, no extra geometry. High+: 12–24 very soft horizontal dust sheets (300–800 m
wide, alpha ≤ 0.12, lit as in section 6, depth-faded over 40 m) placed by `sky.js` in troughs 0.6–4 km out,
drifting with the wind: haze in front of ridge bases, with parallax while riding.

### 3.3 Sun shafts (High+, `post.js`)
Screen-space radial scattering at half resolution. Mask = sky-and-sun radiance where depth is far, black
elsewhere. March from each pixel toward the sun's screen position: High 24 samples, Ultra 48, `decay 0.96`,
`density 0.9`, `weight 0.04`; add `shafts * 0.35 * dustFactor` where `dustFactor = saturate(βdust / 2.2e-4)`.
Enabled only when the sun is within 20° of the frame, its elevation is between −2° and 35°, or `uStorm > 0.3`.
Jitter the start offset with blue noise; the half-res blur hides the steps. Off at noon by construction.

### 3.4 Heat shimmer (High+, `post.js`)
Sun elevation > 40° only, strength ∝ `saturate((sin(elev) - 0.64) * 4)`. Distort the HDR scene colour before
bloom: `mask = smoothstep(150.0, 600.0, linearDepth) * exp(-pow(elevDeg/1.2, 2.0))` where `elevDeg` is the
view ray's elevation above the local terrain horizon;
`offset = (vnoise(uv*vec2(40.0,120.0) + uTime*vec2(0.3,1.7)) - 0.5) * vec2(0.0004, 0.0018) * mask`. Maximum
displacement 2 px at 1080p, mostly vertical, never on anything nearer than 150 m.

### 3.5 Dust in the air
- Motes (High+): 300 points within 12 m of the camera, 1.5–3 px, radiance `uSunCol*uSunE*hg(mu, 0.8)*0.02`:
  visible only looking toward a low sun.
- Ground dust and storm streaks are particles (section 6). Storms (`weather.js`) act through `uStorm` (1.3):
  the sun dims to a warm disc, then disappears into the fog colour.

## 4. Rock — `src/world/rockMaterial.js`, `src/world/scatter.js`
**Three scales, always.** Macro (> 2 m: silhouette, ledges, beds — *geometry*), meso (5 cm–2 m: vertex
displacement + normal map), micro (< 5 cm: detail normal + roughness noise, footprint faded). A rock that
lacks any one scale looks like a toy or like plastic.

- **Strata**: beds are horizontal in world space on every face. Bed coordinate
  `y' = wp.y + 2.5*vnoise3(wp*0.015) + 0.35*vnoise3(wp*0.11)`; look up a 1-D bed LUT (512 px = 128 m of
  section, mirrored repeat): `R` colour index, `G` hardness, `B` roughness. Bed thickness log-distributed
  0.3–4 m. Palette: `#8E4B33`, `#A66A48`, `#B07A45`, pale `#C9A983`, dark varnish `#573A2E`; Ashen Stair caps
  `#4A4541` (basalt, not black).
- **Hardness shapes the silhouette**: `scatter.js` displaces vertices outward by `(hardness - 0.5) * 0.6 m` so
  hard beds form ledges and soft beds recess. Banding that is only painted on a smooth surface fails review.
- **Triplanar**: weights `pow(abs(N), vec3(4.0))` normalised; side projections use `(wp.x, y')` and
  `(wp.z, y')`; top projection uses rubble/sand. Detail tile 4 m at 512² (0.8 cm/texel) plus a second sample
  at 23 m to break repetition.
- **Roughness** 0.70–0.95 from bed LUT and cavity; varnish 0.55; F0 0.04. **Edge wear** from curvature: convex
  edges +12% value, −15% saturation; cavities ×0.6 albedo, roughness 0.95.
- **Varnish streaks**: on faces with `abs(N.y) < 0.35`, dark vertical streaks from
  `vnoise(vec2(horizontalCoord*0.8, wp.y*0.05))`, strength 0–0.35, starting at ledges.
- **Sand accumulation**: `sandMask = smoothstep(0.72, 0.90, N.y + 0.25*(detailHeight - 0.5))`, plus a skirt
  `1 - smoothstep(0.0, 2.5, wp.y - groundHeight)` × noise; inside the mask use the *terrain's* sand albedo and
  lighting model so the join is invisible.
- **Grounding**: rock meshes sink 0.3–1.0 m below the terrain; base AO multiplies albedo by
  `mix(0.55, 1.0, smoothstep(0.0, 1.5, wp.y - groundHeight))`; `scatter.js` lays a soft multiply-blended
  contact quad on the sand (radius 1.3 × footprint, max darkening 0.35). Rocks sample the terrain horizon
  texture (1.5) at their base so they fall into dune shadow.

## 5. Waker hide — `src/worm/wormMaterial.js`, `src/worm/wormMesh.js`
- **Relief is geometry.** Each plate is its own overlapping shell: 15–25 cm thick, trailing edge lifted 10–20
  cm over the next plate, 7–9 plates visible around the exposed arc. The silhouette against the sky must show
  plate steps; a smooth tube with a normal map fails.
- **Scales**: macro = plates, crest, spines, 5–8 unique scars along the body (low-frequency mask so no two 20
  m stretches match); meso = bark-like fissures 2–8 cm deep, layered growth ridges parallel to the plate edge,
  pitting; micro = scratches along the direction of travel, grain. Plate texture 2048² over 6 × 6 m (0.3
  cm/texel) + 1 m detail tile; 4 plate variants chosen by segment hash with UV offset/flip.
- **Albedo**: plate body `#5C4C40`, fissure floor `#4A3D34` (darkened further by AO, not paint), scoured
  ridges and edges `#8F7E68`, sand dust = region sand tone. Sunlit plate at noon reads Y 55–110.
- **Roughness is the story**: scoured ridges 0.45–0.55 (they catch a sky sheen at grazing angles), plate body
  0.7, pits and dust 0.9–0.95. F0 0.047 (keratin). Never one flat value.
- **AO**: baked cavity AO in the texture; plate-overlap shadow gradient (20 cm) under each trailing edge;
  contact darkening where the body meets the sand (0–1.5 m, to 0.6).
- **Sand**: dust mask `smoothstep(0.55, 0.85, N.y) * (0.5 + 0.5*noise)`, heavier behind plate lips; sand
  pouring off the flanks is particles (section 6) falling under real gravity.
- **Emissive seams** `#2FE0C8`, scene-linear radiance: idle 0.12, cruise 0.25, surge 1.5, pulse peak 4.0
  (sunlit sand at noon ≈ 0.30). By day the seams are a detail; at night they and the beacons are the brightest
  things in frame. Inner jaw glow `#FF8A3C`, 1.5–4.0.
- Caller (`src/player/riderMesh.js`, `cloth.js`): same rules — robes `#CFC3AE` (not white), sash `#8E1F26`,
  brass roughness 0.35, cloth 0.9 with a `pow(1-NdV, 4)*0.3` sheen rim; cloth and footprints receive the sun
  shadow and the atmosphere.

## 6. Particles and dust — `src/fx/particles.js`, `src/worm/wormFx.js`
A sprite reads as a sprite when it is flat-lit, hard-edged where it meets the ground, uniformly fading, and
the wrong colour. Each has a fix:

```glsl
// billboard fragment; uv in -1..1; tex = eroded-noise puff atlas (4x4 tiles, 512^2, textures.js)
float r2 = dot(uv, uv);
vec3  n  = normalize(vec3(uv, sqrt(max(1.0 - r2, 0.0))));           // view-space sphere normal
float dens = smoothstep(vErode, vErode + 0.25, tex.a) * vAlpha;      // erodes apart, not a fade
float wrapL = saturate(dot(n, uSunDirView) * 0.6 + 0.4);            // soft volume shading
float mu = dot(normalize(vViewDir), uSunDir);
float hg = (1.0 - 0.3025) / (12.566 * pow(1.3025 - 1.1 * mu, 1.5));  // g = 0.55 forward lobe
vec3 lit = uSkyCol*uSkyE + uBounceCol*0.4
         + uSunCol*uSunE * vShadow * (wrapL * mix(1.0, 0.35, dens)   // thick core self-shadows
                                      + 6.0 * hg * (1.0 - dens));    // thin rim glows when backlit
vec3 col = vDustAlbedo / PI * lit;
dens *= saturate((sceneLinearDepth - fragLinearDepth) / (0.5 * vRadius));   // soft intersection
dens *= smoothstep(0.5, 2.0, fragLinearDepth);                               // no camera slap
gl_FragColor = vec4(applyAtmosphere(col, vWorldPos) * dens, dens);           // premultiplied
```

- `vErode = pow(age, 1.5)`: puffs break into wisps as they age.
- `vShadow`: one shadow-map tap at the particle centre in the vertex shader (Medium+), so the part of a plume
  inside the Waker's shadow goes dark. This alone removes most of the sprite look.
- `vDustAlbedo` = local sand albedo × 1.1 (fines are lighter). Never white, never grey.
- Core alpha ≤ 0.85, typical 0.25–0.5. Premultiplied alpha, `depthWrite: false`, instances sorted
  back-to-front (Medium+). High: particles render to a half-res target with depth-aware upsample. One
  particle may cover at most 35% of the screen height.
- **Two phases sell scale**: (1) *ballistic sand* — dense, small, fast, parabolic under 9.81, stretched along
  velocity, alive 1–3 s; (2) *dust* — large, slow, radius `r0 + k*sqrt(age)`, drag toward wind velocity, alive
  6–12 s, drifting downwind. A 30 m breach plume takes ≥ 2.4 s to fall. Never speed big events up.
- Sizes: footstep puff 0.3–0.8 m; flank spray 2–6 m; bow wave 14 m high; Waker dust trail to 40 m high and 300
  m long; storm streaks 3–10 m long, 2 cm thick, aligned to wind.

## 7. Post chain — `src/fx/post.js`
Order (do not reorder; skipped stages per section 9):

| # | Stage | Settings |
|---|---|---|
| 1 | Scene → `RGBA16F` + depth texture | MSAA 4× on High/Ultra (`samples: 4`) |
| 2 | SSAO (High+, half res) | radius 1.5 m, intensity 0.5; faded out beyond 150 m and where `lum*exposure` > 0.35 |
| 3 | Heat shimmer (High+) | section 3.4 |
| 4 | Sun shafts (High+) | section 3.3 |
| 5 | Bloom | soft threshold on `lum*exposure`: knee 1.2–1.6; 5 mips (Medium 4); intensity 0.06 day, 0.12 night; radius 0.6 |
| 6 | Exposure → ACES → lift 0.004 | section 1.2 |
| 7 | Grade | saturation 0.95 (Noon) to 1.04 (Golden); split-tone shadows `#2A3A5A` × 0.04, highlights `#FFE2B8` × 0.03; storm: saturation 0.35, tint `#C59A66` |
| 8 | sRGB encode, FXAA (Medium only) | FXAA runs on encoded colour, before grain |
| 9 | Vignette | ≤ 0.18 darkening at corners, `smoothstep(0.55, 1.25, r)` |
| 10 | Grain + dither | luminance noise 0.012 mid-tones, 0.02 shadows, 24 Hz; never below ±0.5/255 (kills sky banding). All presets |

**Do not**: bloom sunlit sand or salt (their `lum*exposure` is 0.36 and ≈ 1.0, under the knee); bloom
intensity > 0.15; lens flare, lens dirt, chromatic aberration, depth of field or motion blur in gameplay;
saturation > 1.08; an extra contrast S-curve on top of ACES; teal-orange grading stronger than the split-tone
above; vignette > 0.2; grain that is visible as noise at 100% zoom in daylight. Sandstorm is the only state
allowed to go near-monochrome.

## 8. Scale cues — everyone
- **Real sizes**: Caller 1.75 m; footprint 28 cm, stride 0.75 m (sprint 1.4 m); ripple 11 cm; cairn 1.2 m;
  palm 8–12 m; ruin column 6 m; Waker 160 m × 12 m; dunes 40–90 m; buttes 120–200 m. Detail frequency is the
  scale reference: keep it honest at every size.
- **Something human-sized in frame**: the Caller is always visible, on foot and on the saddle (1.75 m against
  a 12 m-wide back). Do not enlarge the rider.
- **Lens**: on foot vertical FOV 60°. **[proposal]** read PLAN's ride FOV 78°→92° as *horizontal* (vertical
  49°→60° at 16:9): a 92° vertical lens shrinks the Waker and flattens the far ridges. Owner:
  `src/player/camera.js`.
- **Depth range**: near 0.5 (foot) / 1.0 (riding), far 26 000, 24-bit depth, no log depth (it breaks
  depth-based soft particles and shimmer masks). The far ring (3.1) fills the horizon.
- **Atmosphere is the ruler**: contrast loss per km (3.1) is what makes 6 km read as 6 km. The 12 km world
  needs at least four distinguishable ridge layers at golden hour.
- **Big is slow**: at 28 m/s the Waker moves 0.18 body lengths per second. Body undulation period ≥ 5 s, spine
  membranes lag 0.5–1 s, sand falls from a 6 m flank in 1.1 s, dust hangs 6–12 s. Camera shake is specified in
  degrees (≤ 0.6° breach, ≤ 0.25° surge), low-frequency (2–7 Hz).
- **Shadows prove size**: at golden hour the Waker (≈ 7 m above the sand) casts a 50 m shadow; the shadow box
  must cover it (section 9) and the Caller's own shadow must stay crisp.
- **Parallax layers** while riding, each with something in it: spray and ripples (cm–m), dune flanks (100 m),
  ridges (km), haze sheets, the planet (none). **Silhouettes** keep detail with distance: at 500 m the Waker's
  outline still shows plate steps and spines.

## 9. Per-quality budgets — `src/core/quality.js`
Target 60 fps (16.6 ms) at 1920×1080 CSS px. Reference GPUs: Low = integrated; Medium = mid laptop (GTX 1650
class); High = desktop mid-range; Ultra = high-end.

| Item | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Render scale / DPR cap | 0.70 / 1 | 0.85 / 1.25 | 1.0 / 1.5 | 1.0 / 2 |
| Anti-aliasing | none | FXAA | MSAA 4× | MSAA 4× |
| Shadow map | 1024, 1 cascade | 2048, 1 cascade | 2 × 2048 | 3 × 2048 |
| Shadow box foot / riding (m) | 90 / 200 | 120 / 260 | 40+160 / 60+320 | 40+160+600 |
| PCF | 4 taps | 3×3 | 16-tap rotated Poisson | Poisson + blocker-distance penumbra |
| Baked horizon shadows (1.5) | yes, 2 m texels | yes, 1 m | yes, 1 m | yes, 0.5 m |
| Chunk view distance | 2.5 km | 4 km | 6 km | 9 km |
| Far terrain ring | no (fog fit) | yes | yes | yes |
| Triangles on screen | ≤ 250 k | ≤ 500 k | ≤ 900 k | ≤ 1.5 M |
| Draw calls | ≤ 120 | ≤ 200 | ≤ 300 | ≤ 400 |
| Sand ripple layers / glitter layers | 1 / 0 | 2 / 1 | 3 / 2 | 3 + stochastic / 2 |
| Sand texture fetches per pixel | ≤ 6 | ≤ 10 | ≤ 14 | ≤ 18 |
| Ripple map / anisotropy | 512² / 2× | 1024² / 4× | 1024² / 8× | 2048² / 16× |
| Live particles | 600 | 2 000 | 5 000 | 10 000 |
| Particle lighting | sky + sun, no shadow tap | + shadow tap, sorted | + half-res target, sorted | full res, sorted |
| Haze sheets / motes | 0 / 0 | 0 / 0 | 12 / 300 | 24 / 300 |
| Bloom | off | 4 mips | 5 mips | 5 mips |
| Sun shafts / shimmer / SSAO | off | off | 24 samples / on / on | 48 samples / on / on |
| Grain + dither, vignette, grade | on | on | on | on |
| GPU memory | ≤ 150 MB | ≤ 300 MB | ≤ 500 MB | ≤ 800 MB |

Medium frame split (ms): terrain 4.5, shadow pass 2.0, sky 0.4, rocks + scatter 1.5, Waker 1.5, particles 2.0,
post 2.0, CPU and slack 2.7. Realism must degrade by *removing layers*, never by changing the lighting table:
Low must still pass checks 1–9, 11, 12, 14–16, 18–20 and 28.

## 10. REALISM ACCEPTANCE CHECKLIST
Protocol: 1920×1080, `?debug=1`, High preset unless stated, HUD hidden (H). Set time with `debug.setTime(t)`:
Dawn 0.255, Morning 0.33, Noon 0.5, Golden 0.725, Dusk 0.765, Night 0.0. A "pick" is a 16×16 px average; `Y` =
sRGB-coded luminance 0–255; ratios use linearised values (`((c/255+0.055)/1.055)^2.4`). Sun disc, emissives
and beacon beams are excluded from clip counts.

### Light and exposure
1. Noon, flat sunlit Vael sand: Y 160–195; fewer than 0.5% of pixels at 255.
2. Dawn to Golden: 1st-percentile Y ≥ 10 and < 2% of pixels below Y 16. Night: open-sand shadow Y ≥ 35, lit
   sand Y ≥ 55.
3. Sand lit:shadow luminance ratio: Noon 4.5–6.5, Morning 3–4.5, Golden 3–4.5, Night 1.3–2.0.
4. Shadow hue: B/R of sand shadow ≥ 1.5 × B/R of adjacent lit sand at Morning and Golden, ≥ 1.0 × at Noon
   (shadows are cooler than lit sand, never neutral grey).
5. No auto white balance: sunlit sand hue (HSV) 28–42° at Noon, 16–30° at Golden; zenith hue 205–230° at both.
6. Table 1C: at each of the six stops, sand lit, sand shadow, zenith and horizon picks are within ±25 per
   channel of the table.
7. Sun disc core (without bloom halo) spans 0.5–0.9° (9–16 px at 60° vertical FOV, 1080p).
8. Bounce light: on a shadowed vertical rock face at Noon, down-facing parts are warmer than up-facing parts
   (R/B differs by ≥ 15%).

### Atmosphere
9. Horizon seam: at every stop and three azimuths, the farthest terrain row and the sky just above it differ
   by ≤ 8 per channel.
10. Aerial perspective: ridges at roughly 0.5, 1.5, 3 and 6 km step monotonically toward the horizon colour;
    the 6 km ridge keeps ≤ 45% of the 0.5 km ridge's local contrast at Noon, ≤ 30% at Golden.
11. Height fog: from a crest ≥ 60 m above the trough at Golden, a ridge ~2 km away is lighter at its base than
    at its crest by ≥ 6 Y.
12. Zenith Y ≤ 0.70 × horizon Y at Noon; at 400% zoom the sky shows no banding at any stop.
13. Planet and stars are never darker than the adjacent sky. Shafts appear only with sun elevation < 35° (or
    in a storm) and add ≤ 25 Y. Shimmer moves pixels ≤ 2 px, only beyond 150 m.

### Sand
14. Ripple wavelength: top-down photo-mode shot at Golden with the Caller in frame shows 12–22 crests across
    the Caller's 1.75 m height (λ 8–15 cm).
15. Ripple crests lie within ±20° of perpendicular to the prevailing wind, and spindrift and dust drift the
    same way.
16. Slip faces: `normalAt` slope on sand never exceeds 35°; on a 30–34° lee face ripple contrast is < 25% of
    the windward face beside it.
17. Crest sharpness at Golden: the lit-to-shadow transition across a dune crest is ≤ 1.2 m wide (≤ 8 px at 150
    m).
18. Far shadows at Golden from a high crest: dunes ≥ 2 km away show cast shadows, and no line is visible where
    the shadow map ends. No shadow acne or striping on sand at t = 0.26.
19. No tiling: in top-down shots of open erg from 30 m and from 200 m, no feature can be matched to a repeat
    of itself.
20. No shimmer: moving at 1 m/s looking toward a low sun, sand beyond 15 m shows no crawling or sparkling
    (consecutive frames differ by < 4 Y on 99% of those pixels, grain excluded).
21. Glitter at Morning, looking toward the sun at ground within 5 m: 5–60 sparkles per m², each ≤ 3 px, peak ≥
    240; none beyond 25 m; none in shadow.
22. Grazing shift at Golden: flat sand at −10° view elevation is less saturated looking up-sun than down-sun
    (HSV S up-sun ≤ 0.85 × S down-sun).

### Rock, hide, particles
23. Rock: strata stay horizontal around corners with no stretch > 2:1; hard beds project in silhouette;
    surfaces with N.y > 0.8 carry sand within ±15 per channel of adjacent terrain; the 0–1 m band above ground
    contact is 15–40% darker than 3 m up; no texel > 4 px at 1 m.
24. Waker: silhouette against the sky shows plate steps (≥ 1 per 6 m of back); no texel > 4 px from the
    saddle; sunlit plate Y 55–110 at Noon; sheen is broken up by roughness variation at Golden; seams are
    dimmer than sunlit sand at Noon cruise and the brightest non-beacon pixels at Night.
25. Particles: no hard line where dust meets terrain; at Golden a plume is ≥ 15% darker on its shaded half;
    backlit, its rim is brighter than its core; plume inside the Waker's shadow is darker than plume outside
    (Medium+); dust hue within ±12° of the local sand hue.
26. Timing: a breach plume reaches ≥ 30 m and its sand takes ≥ 2.3 s to fall; dust is still visible, drifting
    downwind, 6 s later.

### Post, scale, performance
27. Bloom restraint: sunlit sand and salt have no halo; a Noon frame without the sun in view changes by ≤ 3 Y
    (mean) when bloom is switched off.
28. Saturation: no sand or rock pixel brighter than Y 80 has HSV S > 0.75 at Morning/Noon or > 0.85 at
    Dawn/Golden; vignette darkens corners by ≤ 18%.
29. Scale: the Waker's exposed back stands 3–4.2 Caller heights above the sand; at Golden its shadow is 40–60
    m long and unbroken; at least four ridge layers are distinguishable; at Medium there is no visible end of
    the world and LOD changes move skyline crests by ≤ 2 px.
30. Budget: Medium holds ≥ 60 fps average and ≥ 50 fps 1% low on the reference GPU in three scenes: on foot at
    First Camp, surge with full plume, sandstorm.
