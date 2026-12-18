# WP1 spec: the Waker and riding

Implementation spec for work package 1 (PLAN section 7). Source of truth for design is `docs/PLAN.md`; this file removes the guesswork. All numbers are starting values that have been checked against each other; tune only through the tables.

Shared shorthand used everywhere below:

- `s` = arc distance in metres behind the snout tip (0 = snout, 160 = tail tip).
- `speed01 = smoothstep(6, 55, speed)`.
- Heading `h` in radians, forward = `(sin h, 0, cos h)`. If the foundation's `player.yaw` uses another convention, convert in one helper `dirFromHeading()`.
- Quality tables are keyed by `ctx.quality.name` (`low|medium|high|ultra`); if that key is absent fall back to `'medium'`. Never read a quality key without a default.

## 0. Files and ownership

| File | Contents |
|---|---|
| `src/worm/wormSim.js` | Pure simulation, no three.js import, no DOM. Section 4 |
| `src/worm/wormMesh.js` | Geometry builders and the mesh group. Section 2 |
| `src/worm/wormMaterial.js` | Texture bake, spine-deform shader chunk, all Waker materials. Section 3 |
| `src/worm/wormFx.js` | Emitters, wake points, trail ribbon. Section 7 |
| `src/worm/wormSystem.js` | `createWormSystem(ctx)`: input → sim → state → mesh/fx → events. Section 5 |
| `src/game/ride.js` | Pure `createRideMachine()` plus `createRideSystem(ctx)`. Section 6 |
| `src/player/camera.js` | Add the ride camera branch. Section 8.1 |
| `src/player/player.js` | Skip the foot controller when `state.mode !== 'foot'`; body push-out. 8.3 |
| `src/world/sandMaterial.js` | Wake displacement uniforms and GLSL. Section 7.1 |
| `src/fx/particles.js` | Stateless GPU particle layers. Section 7.3 |

**Additive state fields (not in PLAN 6.2; optional for other packages, never required):** `state.worm.yawRate`, `state.worm.surging`, `state.worm.saddleFwd: Vector3`, `state.worm.jaw` (0..1), and `state.ride = { phase, lean: {lat, lon}, quat: Quaternion, tether: {active, a: Vector3, b: Vector3, slack} }`. The plan owner should append these to PLAN 6.2 when WP1 merges. No existing field changes meaning.

## 1. Anatomy and silhouette

Originality guardrails (reviewer rejects on any of these): no circular or ring-shaped mouth, no teeth of any kind, no concentric rows of anything in the mouth, no smooth segmented-tube body, no three-lobed mouth. The Waker reads as an armoured, sailed, beaked burrower: closer to a pangolin crossed with a sailfish than to any film creature.

Side silhouette, front to back:

| Zone | s (m) | Shape |
|---|---|---|
| Beak | 0–9 | Four keratin petals closed into a pointed four-faced bud. Petals sit on the diagonals (upper-left, upper-right, lower-left, lower-right); the seams twist 35° along the bud (`PETAL_TWIST`), so the closed beak reads as a spiral bud from every side with no straight mouth line, never a circle (integration decision, worm-visual note 8) |
| Ram-crest | 2–15 | Bone ploughshare: a sharp central prow rising from the beak, splitting into two swept lobes that flare outward and overhang the first plate rings by 1.5 m |
| Sense pits | 5–10 | Five teal-glowing oval pits per side under the crest rim. No eyes |
| Neck | 11–30 | Radius 5.6 → 6.0 m, first plate rings, front sail |
| Saddle ridge | 27.5–30.5 | Low bone boss 0.8 m high on the dorsal line, no spines from 25.5 to 32.5 |
| Trunk | 30–85 | Radius 6.0 m, tallest sails at s = 44 |
| Tail | 85–156.5 | Taper to 1.2 m, sails end at 121 |
| Finial | 156.5–160 | Bone spade with three short trailing prongs |

**Scale (owner direction, docs/specs/waker-scale.md, 18 Dec 2026):** the animal is now 420 m
long and 38 m across. The zone table above is the old 160 m layout; head parts are placed by
`SCALE.HEAD_K` (30 / 11) about the snout, tail parts by `SCALE.TAIL_K` (3.5 / 1.2) about the
tail tip, and positions along the body by `SCALE.LEN_K` (420 / 160) until the look track
re-authors them at full size. The saddle is at s = 76 m on the trunk, behind a 2 m bone boss;
no spines within 9 m of it.

Radius profile (exported `bodyRadius(s)` from `wormSim.js`, used by sim, mesh and fx; the
GLSL twin is generated from the same `BODY` numbers by `bodyRadiusGLSL()`):

```js
export const BODY = { R_TIP: 3.2 * HEAD_K /* 8.73 */, R_HEAD: 5.6 * HEAD_K /* 15.27 */,
  HEAD_S: 30, NECK_S: 70, TAPER_S: 225, TAPER_EXP: 1.6 };
export function bodyRadius(s) {
  if (s < 30) return 8.73 + 6.55 * smooth(s / 30);           // the head swell
  if (s < 70) return 15.27 + 3.73 * smooth((s - 30) / 40);   // neck into the trunk
  if (s < 225) return 19;                                    // trunk, 38 m across
  return 3.5 + 15.5 * (1 - Math.pow(Math.min(1, (s - 225) / 195), 1.6));
}                                                            // smooth(x) = x*x*(3-2x)
```

Cross-section is an ellipse: lateral semi-axis `1.06 R`, vertical `0.94 R`.

Mouth: inner petal faces are a striated palate with five longitudinal folds each, dark flesh `#3a1410`, lit from a single amber throat glow `#ff8a3c`. Petal rims are a plain sharp beak edge like a turtle's. Open angles: breathing 3–5°, roar 38°, breach 55°.

## 2. Mesh construction (`wormMesh.js`)

### 2.1 One deformation path for everything

Every Waker vertex is authored in **spine space** `q = (lateral, dorsal, s)` in a straight rest pose and bent in the vertex shader by sampling a spine texture. Nothing is posed on the CPU except that texture.

- Nodes: `NODE = 91`, spacing `DS = 160 / 90 = 1.7778 m`. Node `i` is at `s = i * DS`.
- `tSpine`: `DataTexture` 91 × 3, `RGBAFormat`, `FloatType`, `NearestFilter`, no mipmaps. Row 0 = position xyz (relative to head position; the mesh group sits at the head so values stay small), radius. Row 1 = forward xyz, sandY (relative). Row 2 = up xyz, emergence. Uploaded once per frame (1092 floats).
- All Waker meshes: `frustumCulled = false`; `wormSystem` hides the group when a sphere (head position, radius 175 m) is outside the camera frustum.
- Each material gets a matching `customDepthMaterial` built from the same chunk so the sun shadow is deformed too.

```glsl
uniform sampler2D tSpine; uniform float uDS;
struct Frame { vec3 p, f, u, r; float rad, sandY, em; };
Frame spineAt(float s) {
  float x = clamp(s / uDS, 0.0, 89.999); int i = int(x); float k = x - float(i);
  vec4 a0 = texelFetch(tSpine, ivec2(i,0),0), a1 = texelFetch(tSpine, ivec2(i+1,0),0);
  vec4 b0 = texelFetch(tSpine, ivec2(i,1),0), b1 = texelFetch(tSpine, ivec2(i+1,1),0);
  vec4 c0 = texelFetch(tSpine, ivec2(i,2),0), c1 = texelFetch(tSpine, ivec2(i+1,2),0);
  Frame fr; fr.p = mix(a0.xyz,a1.xyz,k); fr.rad = mix(a0.w,a1.w,k);
  fr.f = normalize(mix(b0.xyz,b1.xyz,k)); fr.sandY = mix(b0.w,b1.w,k);
  fr.r = normalize(cross(mix(c0.xyz,c1.xyz,k), fr.f)); fr.u = cross(fr.f, fr.r);
  fr.em = mix(c0.w,c1.w,k); return fr;
}
vec3 bend(vec3 q, Frame fr)  { return fr.p + fr.r*q.x + fr.u*q.y; }      // q.z consumed by spineAt
vec3 bendN(vec3 n, Frame fr) { return normalize(fr.r*n.x + fr.u*n.y + fr.f*n.z); }
```

Linear interpolation is enough: with the 32 m minimum turn radius the chord error is `DS² / 8R = 1.2 cm`.

### 2.2 Plates (the relief)

83 rings (nodes 6..88) × 10 plates = **830 instances** of one plate geometry in one `InstancedMesh`. Odd rings are rotated by `π/10` so plates brick-stagger like a pangolin.

Plate geometry is authored in plate space `(x = u − 0.5, y = lift units, z = v)` with `u` across, `v` 0 at the front edge to 1 at the rear:

- Top surface `y(u,v) = −0.24 + 1.24·v^1.6 + 0.52·(1 − (2u−1)²)·smoothstep(0, 0.2, v)` (rear lip rises, medial keel).
- Slab thickness below the top `t(v) = 0.19 + 0.52·v` lift units.
- Rear outline is a shallow chevron: the rear edge sits at `v = 1 − 0.18·|2u−1|^1.5`.
- Parts: top grid, perimeter skirt with hard-edge normals, and an underside strip under the rear 40% (the lip overhang is visible from behind and below).

Per-instance attributes: `aRing` (s of the front edge = ring s − 0.55 m), `aTheta` (angle from dorsal), `aDim = (length, angular width, lift metres)`, `aVar = (atlas tile 0..3, mirror ±1, seed 0..1)`.

| Parameter | Value |
|---|---|
| Length | `DS × 1.62 = 2.88 m` × rand(0.92, 1.08): the rear 38% overlaps the next ring |
| Angular width | `(2π / 10) × 1.14`: 14% lateral overlap |
| Lift (1 unit) | `0.42 m × clamp(R/6, 0.35, 1) × dorsal(θ) × rand(0.85, 1.2)` |
| `dorsal(θ)` | `mix(1.25, 0.55, smoothstep(40°, 150°, abs θ))`: back plates stand 0.52 m, belly 0.23 m |
| Angle jitter | ±3° on `aTheta`, seeded |

Resulting relief at the trunk: front edge tucked 0.10 m under the surface, rear lip 0.42 m proud and 0.30 m thick, an 11 cm shadowed recess under each lip. That is a 0.4 m step every 1.78 m: the back profile is visibly serrated against the sky.

```glsl
// plate vertex: position = (u-0.5, y, v)
float s  = aRing + position.z * aDim.x;
Frame fr = spineAt(s);
float th = aTheta + position.x * aDim.y * aVar.y;
float rd = fr.rad + position.y * aDim.z;
vec3  q  = vec3(sin(th)*rd*1.06, cos(th)*rd*0.94, s);
vec3  nq = normal.x * vec3(cos(th), -sin(th), 0.) * aVar.y
         + normal.y * vec3(sin(th),  cos(th), 0.) + normal.z * vec3(0., 0., 1.);
transformed = bend(q, fr); objectNormal = bendN(nq, fr);
vT = bendN(vec3(cos(th), -sin(th), 0.) * aVar.y, fr);   // tangent (across) for normal mapping
vB = fr.f;                                              // bitangent (along)
vPlateUV = vec2(position.x + 0.5, position.z);
```

### 2.3 Other parts

| Part | Construction | Draw |
|---|---|---|
| Core | Tube under the plates, radius `R − 0.25`, 91 rings × 20 radial. Dark flesh with teal emissive; it is what you see glowing through the gaps | 1 mesh |
| Bone set | Crest, saddle boss, finial, sense-pit rims merged into one geometry | 1 mesh |
| Petals | Four petal shells (outer horn + inner palate) merged; attributes `aPivot` (vec3, hinge point at s = 9 on the 4.6 m ring), `aAxis` (vec3, tangent to the ring), `aPetal` (0..3) | 1 mesh, 2 material groups |
| Sail spines | Instanced bent blade: 6 radial × 7 rings, flared root boss ×1.6, swept back 25° | 1 instanced mesh |
| Membranes | One 5 × 6 grid panel between each pair of consecutive spines in a row, top edge sagging 12% between tips, double-sided | 1 mesh |

Sail layout: two rows at `θ = ±24°`, a spine on every second node from node 8 to node 68 (s 14.2..120.9), skipping s in [25.5, 32.5] for the saddle: 29 per row, **58 spines**, **54 membrane panels**. Height `hSpine(s) = 1.2 + 8.3·exp(−((s − 44)/38)²)` metres (5.5 m at the neck, 9.5 m peak, 1.3 m at the end).

Crest: parametric surface over `(u ∈ [−1,1] across, v ∈ [0,1] along s 2..15)`: half-width `w(v) = 1.0 + 5.6·v^0.8`, height above the body `c(u,v) = (0.6 + 2.6·v)·(1 − abs(u)^1.3) + 1.9·v²·abs(u)^3` (prow in the middle, lobes lifting at the outer rear), thickness 0.5 m, rear edge free-standing. Grid 28 × 18 at High.

Rig uniforms (all smoothed in `wormSystem`, shader-side):

- `uJaw` 0..1 → petal rotation about its hinge by `uJaw × 55°`, Rodrigues in the vertex shader before `bend`. Upper pair uses `uJaw`, lower pair `uJawLow` which trails by 0.08 s.
- `uHeadYaw` (±0.22 rad): extra lateral bend applied to `q.x += uHeadYaw·(11 − s)·smoothstep(11, 0, s)` for `s < 11`: the head looks into the turn before the body follows.
- `uSail` 0.45..1: spine erection. Blade tip offset is rotated back by `(1 − uSail)·40°`. 1.0 at rest and on roar, 0.45 at surge.
- Membrane flutter: `q.x += 0.18·sin(s·1.7 + uTime·(3 + 9·speed01))·edge` where `edge` is 1 at the free top edge and 0 at the body.

### 2.4 Vertex budgets

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Plate top grid | 5×4 | 7×5 | 9×7 | 13×9 |
| Plate triangles (each) | 32 (top + rear skirt) | 100 | 184 | 320 |
| Plates total | 26.6k | 83k | 153k | 266k |
| Core + bone + petals + sails | 6k | 9k | 15k | 22k |
| Waker total (main pass) | ~33k | ~92k | ~168k | ~288k |

Far LOD (head more than 400 m from the camera): plates swap to the Low geometry, membranes and core stop casting shadows. Ultra only: displace plate top vertices by `tHideA.r × 0.12 m` (vertex texture fetch).

## 3. Hide material (`wormMaterial.js`)

### 3.1 Bake (GPU, once at startup)

`bakeHideTextures(renderer, size)` renders full-screen passes into render targets, then generates mipmaps; anisotropy 8. Atlas = 2 × 2 plate variants. Sizes: Low 512², Medium 1024², High and Ultra 2048². Two **mask** textures (colour is assembled at run time from palettes, so one bake serves plates, bone and horn):

- `tHideA` RGBA8 linear: R height, G cavity (ambient occlusion), B wear (convex/exposed), A crack depth.
- `tHideB` RGBA8 linear: RG tangent normal xy (z reconstructed), B pits and grain, A scratches.
- `tDetail` 512² tileable RGBA8: RG micro normal, B micro roughness. Repeat 0.75 m, sampled in plate metres, faded out beyond 60 m.

Height recipe for one tile, `(u, v)` in 0..1, each variant with its own hash offset. Layers are listed with the scale they must read at:

| Layer | Method | Amplitude |
|---|---|---|
| Dome | `0.55·sqrt(1 − (2u−1)²)·smoothstep(0, 0.15, v)` | base |
| Growth lamellae (layered ridges) | `d = v + 0.18·abs(2u−1)^1.5 + 0.035·fbm(uv·3)`; `x = d·14 + 1.5·fbm(uv·5)`; `terrace = (floor(x) + smoothstep(0.75, 1.0, fract(x)))/14`: flat shelves with a sharp rear-facing drop, like stacked horn layers | +0.18 |
| Bark fissures, major | Worley `F2 − F1` in space `(u·3, v·1.1)` warped by `0.25·fbm`; `crack = 1 − smoothstep(0, 0.11, F2−F1)` | −0.60 |
| Bark fissures, minor | Same in `(u·7, v·2.2)`, width 0.07 | −0.45 |
| Pitting | Worley `F1` at scale 48, `smoothstep(0.18, 0.05, F1)` gated by `fbm(uv·6) > 0.55` | −0.08 |
| Scratches | 40 hashed line segments, direction along `v` ±12°, length 0.1..0.5, width 0.002..0.004 | −0.05 |
| Grain | `fbm(uv·90)` 3 octaves | ±0.03 |

The fissure space is stretched along the body on purpose: cracks run lengthwise and branch, which is what makes it read as old bark rather than cobblestone.

Derived channels: normal = Sobel of height with strength 6; cavity = `saturate(0.5 + 4·(blur16(H) − H))`; wear = `saturate(6·(H − blur16(H))) + smoothstep(0.12, 0, dRear) + 0.5·smoothstep(0.06, 0, dSide)` (`dRear`, `dSide` = distance to rear and side outline); crack = max of the two fissure masks.

### 3.2 Run-time shader

`MeshStandardMaterial` + `onBeforeCompile` (keeps three.js lights, shadows, fog, tone mapping). Sampling uses the tile from `aVar`, UV inset 0.012 to avoid atlas bleed. High and Ultra add one-step parallax: `uv += viewTS.xy × (H − 0.5) × 0.035`.

Palettes (sRGB hex, uniforms per material):

| Material | cDark | cMid | cCrack | cPale (scoured) | Notes |
|---|---|---|---|---|---|
| Plate keratin | `#1f1915` | `#43352a` | `#0b0807` | `#b3a184` | stain streaks `#5a4631` along v |
| Bone (crest, boss, finial) | `#6f6452` | `#a89a80` | `#2a221b` | `#d6cab2` | sun-bleached, fewer fissures (crack × 0.5) |
| Petal horn | `#2a1d16` | `#5b3f2a` | `#0b0807` | `#c79a5e` | amber rim, roughness −0.15 |
| Core flesh | `#120d0b` flat | | | | emissive teal |
| Membrane | `#4a2a22`, veins `#1c0f0c` | | | | backlit tint `#d2633a` |

```glsl
// fragment, after sampling A = tHideA, B = tHideB at the plate uv
float low  = textureLod(tHideA, uv, 5.0).r;                 // free low-frequency variation
vec3  alb  = mix(cDark, cMid, smoothstep(0.3, 0.7, low + 0.3*B.b));
alb = mix(alb, cStain, 0.35 * smoothstep(0.5, 0.8, fract(vPlateUV.x*5.0 + low*2.0)) * vPlateUV.y);
alb = mix(alb, cCrack, A.a);
alb = mix(alb, cPale, A.b * 0.85);                          // sand-scoured edges and ridge tops
float rough = mix(0.78, 0.42, A.b);                         // scoured keratin is burnished
rough = mix(rough, 0.95, A.a); rough += (B.b - 0.5) * 0.12;
alb *= mix(0.45, 1.0, A.g);                                 // baked cavity occlusion

// sand dusting: up-facing, settles in low places first
float up   = smoothstep(0.50, 0.90, Nw.y);                  // Nw = world geometric normal
float dust = saturate(up*1.4 - A.r*0.8 + (B.b - 0.5)*0.4) * uDust;      // uDust 0..1
alb = mix(alb, uSandColor, dust); rough = mix(rough, 0.92, dust);
Ntangent = normalize(mix(Ntangent, vec3(0,0,1), dust*0.7)); // dust fills the relief

// damp band where the body has just come out of the sand
float hs  = vWorldY - vSandY;                               // metres above the local sand line
float wet = (1.0 - smoothstep(0.0, 2.2, hs)) * uWet;        // uWet = 0.4 + 0.6*speed01
alb *= mix(1.0, 0.55, wet); rough = mix(rough, 0.30, wet*0.7);
alb = mix(alb, uSandColor*0.6, wet * step(0.62, B.b) * 0.5);            // clinging damp grains

// teal light leaking from under the overlapping lip and along fissures
float seam = max(1.0 - smoothstep(0.36, 0.52, vPlateUV.y),
                 smoothstep(0.42, 0.50, abs(vPlateUV.x - 0.5)));
seam = seam*(0.6 + 0.4*A.a) + A.a*0.35*(1.0 - smoothstep(0.4, 0.9, vPlateUV.y));
float pulse = uSurge * 0.8 * pow(0.5 + 0.5*sin(6.2832*(vS/55.0 - uTime*1.1)), 6.0);
emissive += uTeal * seam * (uGlow + pulse) * (1.0 - dust);
```

Uniform drivers (set by `wormSystem` each frame):

| Uniform | Value |
|---|---|
| `uTeal` | `#2fe0c8` (linear), core uses the same |
| `uGlow` | `0.35 + 0.45·smoothstep(6, 28, v) + 1.4·smoothstep(28, 55, v)`; at speed < 2 multiply by `1 + 0.25·sin(2π·0.25·t)` (breathing); roar adds 3.0 decaying over 0.8 s; stunned: 0.1 with hashed spikes to 1.0 at 9 Hz |
| `uSurge` | 0 → 1 over 0.3 s on surge, back over 0.8 s. The pulse runs head to tail at 60 m/s |
| `uDust` | 0.85 while emergence has been > 0.3 for 8 s; drops to 0.25 for 3 s after any emergence rise or breach (sand has just poured off), then recovers with τ = 6 s |
| `uSandColor` | `#c8a474` default; if `sandMaterial.js` exports `sandColorAt(x, z, out)` use it at the head |
| `uWet` | as above |

Membranes: alpha-tested tatter holes from `tHideB.a`, plus fake transmission `emissive += cBacklit × pow(saturate(dot(−N, L)), 1.5) × sunColor × 0.6` so sails glow warm when the sun is behind them. Throat: emissive `#ff8a3c × 2.0 × uJaw`, falling to 0 at the petal tips.

## 4. Simulation (`wormSim.js`)

Pure, deterministic, allocation-free in `step`. No `Math.random`; take a seeded rng.

```js
export const WORM = { LENGTH: 420, NODE: 211, DS: 2, SADDLE_S: 76, PATH_STEP: 0.5,
  PATH_CAP: 2048 /* 1024 m */, V_MIN: 8, V_CRUISE: 32, V_SURGE: 62, MIN_RADIUS: 95,
  HEAD_LEN: 30, R_TRUNK: 19, R_TAIL: 3.5 };
export const SCALE = { HEAD_K: 30 / 11, TAIL_K: 3.5 / 1.2, LEN_K: 420 / 160, RAD_K: 19 / 6,
  TURN_K: 95 / 32 };   // old 160 m authoring -> this scale
export const AI = { PASS_OFFSET: 45, PASS_NEAR: 75, ARRIVE: 100, FAR_TO_PASS: 237.5,
  V_FAR: 32, V_PASS: 16, V_CIRCLE: 12, V_WAIT: 1, V_LEAVE: 24, ORBIT_R: 150, ORBIT_MIN: 105,
  ORBIT_ROCK: 59, CIRCLE_TIME: 90, SADDLE_WAIT: 140, SPAWN_MIN: 900, SPAWN_MAX: 1400,
  SPAWN_ROCK: 140, COLLIDE: 10.53 };
export const MOUNT_RANGE = 70, DISMOUNT_OUT = 1.06 * bodyRadius(76) + 6;   // 26.1 m
export const BREACH_H = 95, BREACH_T = 7.27 /* s */, BREACH_MIN_V = 22.9, REAR_H = 110,
  REAR_BASE = 188.6;
// Derived inside the sim: terrain smoothing 28.5 m (1.5 R_TRUNK), peristalsis wavelength
// 105 m, slither 2.85 m amplitude / 184 m wavelength, breach lift fade s 79..249, rock
// sensing x TURN_K (feelers 119..445 m, avoid 44..134 m, speed cap 30..178 m, cache "far"
// beyond 208 m), contact (collide 10.5 m from the head centre, step block 4.2 m, contact
// pivot 0.25 rad/s against rock).
export function createWormSim(env, rng)   // env: { heightAt(x,z), rockDistance(x,z) }
// sim.state  { present, phase, sub, x, y, z, heading, yawRate, speed, vigor, emergence,
//              surging, jaw, breachT, stunT, saddle:[x,y,z], saddleUp:[..], saddleFwd:[..] }
// sim.spine  Float32Array(WORM.NODE*4*3)  world space, row-major, same layout as tSpine
// sim.step(dt, cmd)   cmd: { steer:-1..1, throttle:-1..1, surge:bool, breach:bool, roar:bool }
// sim.spawn(x, z, heading), sim.setPhase(phase, params), sim.addVigor(n), sim.remove()
// sim.drainEvents(fn)   fn(type, payload) for each queued event
```

`saddle` is at `s = WORM.SADDLE_S = 76` (the head is 30 m, the neck grows into the trunk by 70 m).

### 4.1 Step order

1. Phase logic. When not ridden the AI (4.6) produces `cmd`.
2. Rock feelers adjust `steer` and compute a speed cap (4.5).
3. Steering: smooth input, integrate yaw rate, integrate heading.
4. Speed: first-order approach to the target speed with acceleration clamps.
5. Vigor.
6. Advance the head; write path samples every 0.5 m of travel.
7. Breach and stun timers.
8. Evaluate the 91 nodes into `sim.spine`; compute the saddle.

All smoothing uses `k = 1 − exp(−dt/τ)` so results are frame-rate independent.

### 4.2 Speed, steering, vigor

| Quantity | Rule |
|---|---|
| Set speed (ridden) | `vSet += throttle × 9 × dt`, clamped 6..28. Starts at 14 on mount. Persistent, like a ship's telegraph |
| Target speed | `55` while surging, else `vSet`; then `min(target, rockCap)` |
| Speed response | `a = (target − v)/τ`, τ = 1.6 s speeding up, 2.2 s slowing; clamp `a` to +9 (+14 in surge) and −7 m/s² |
| Surge | Shift held, vigor > 0, phase ridden. At vigor 0 it ends and is locked out until vigor ≥ 15 |
| Turn rate limit | `ωmax(v)` = piecewise linear through (6, 0.46), (28, 0.38), (55, 0.18), then `min(ωmax, v / 32)`. Exported as `turnRateAt(v)` |
| Input smoothing | `steerS` moves toward `steer` at 2.5 /s when pressing, 3.5 /s when releasing |
| Yaw inertia | `yawRate += (steerS·ωmax − yawRate)·k`, τ = `mix(0.9, 1.4, speed01)` s |
| Bank | `roll = −(yawRate / 0.38) × 0.14 rad`, written into the path sample |
| Vigor | −12 /s surging, +6 /s otherwise (not during breach), breach −35 at take-off, clamp 0..100 |

The 32 m minimum radius gives a 201 m circle, longer than the body, so the Waker can never cross its own tail.

### 4.3 Path history and node following

Ring buffer of `PATH_CAP = 1024` samples laid down at **uniform 0.5 m arc length**, so a point `d` metres behind the head is found by index arithmetic, never by search: `idx = (d − frac) / 0.5` back from the newest sample (`frac` = head travel since that sample; for `d < frac` interpolate between the live head and the newest sample).

Sample fields (7 floats): `x, z, ySm, sandY, roll, e, lift`.

- `sandY = heightAt(x, z)`.
- `ySm`: terrain low-passed along the path, `ySm += (sandY − ySm)·(1 − exp(−0.5/9))` (9 m length constant: a 12 m thick animal bridges ripples and small crests).
- `roll` = bank + `0.35 × atan((hL − hR)/8)` where `hL`, `hR` are heights 4 m to each side.
- `e` = emergence at the head when it was there; `lift` = breach lift at the head then.

On `spawn`, pre-fill 160 m of samples in a straight line behind the head. The buffer keeps 420 m so `wormFx` can build the trail ribbon from the same data.

Node `i` (s = i·DS): sample at distance s, then

```
Ri   = bodyRadius(s) * (1 + 0.025*sin(2π*(s/40 − t*0.5)))          // slow peristaltic breathing
lat  = A(s) * sin(2π*(s/70 − t*0.6*speed/70)),  A = 0.9*smoothstep(8, 40, s)   // slither
yc   = ySm + 0.94*Ri*(2e − 1) + lift * (1 − smoothstep(40, 64, s))
pos  = (x, yc, z) + right * lat
fwd  = normalize(pos[i−1] − pos[i+1])                                // one-sided at the ends
up   = rotate(Y, fwd, roll)
```

Because `e` and `lift` live in the path, a dive or a breach travels down the body on its own as each node reaches the place where the head did it.

Emergence `e` is the fraction of the body's height above the sand (centre at sand level when `e = 0.5`). Targets, approached with τ = 1.2 s:

| Phase | e |
|---|---|
| ridden | `0.45 + 0.15·speed01` (0.45..0.60, per PLAN 3.2) |
| approach, far | 0.12 (a moving ridge: plate tops and sails cutting the sand) |
| approach pass, circle, idle | 0.50 |
| leaving | ramps to −0.20 over 4 s |
| after breach landing | 0.15 for 1.2 s, then back |

### 4.4 Breach

> **As built (integration):** `BREACH_H` = 44 m and `BREACH_T` ≈ 4.9 s (1.2 s thrust out of
> the sand, a 2.5 g arc, a 0.9 s levelling dive), so the front third stands 40–60 m above the
> dunes as `target-look.md` requires. The lift fades along the body over s 30–110 m. The text
> below is the original plan; the 30 m / 3 s figures in 4.4, 8.4, 9 and 11 are superseded.

Allowed when: phase ridden, vigor ≥ 35, speed ≥ 20, 4 s since the last landing, `rockDistance(head) > 60`. At take-off: vigor −35, phase `'breach'`, event `worm:breach:start`, steering authority × 0.25, horizontal speed target = `0.75 × v`.

```js
export const BREACH_T = 3.0, BREACH_H = 30;
export function breachLift(t) {                 // metres added to the head path
  const x = t / BREACH_T; if (x <= 0 || x >= 1) return 0;
  return BREACH_H * smooth(Math.min(1, x / 0.25)) * 4 * x * (1 - x);
}
```

A parabola (peak exactly 30 m at t = 1.5 s) with an eased take-off so the head pitches up over 0.75 s instead of kinking, and an un-eased plunge at about 62° at cruise. The `1 − smoothstep(40, 64, s)` weight in 4.3 keeps everything behind 64 m in the sand, so only the front third arcs through the air; the saddle (s = 29) gets the full lift. Jaw opens to 1.0 over 0.5 s and closes 0.3 s before landing. At `t = BREACH_T`: event `worm:breach:land { intensity: clamp(v / 41, 0.5, 1) }`, emergence dip, phase back to `'ridden'` after 0.4 s.

### 4.5 Rock avoidance and collision

Feelers each step: `L = clamp(3·v, 40, 150)`; sample `rockDistance` at the head (`rd0`) and at three points `L` ahead at −0.45, 0, +0.45 rad (`rdL`, `rdC`, `rdR`).

- Veer: `w = 1 − smoothstep(15, 45, min(rdC, rd0))`; `steer = mix(steer, sign(rdL − rdR), w)` (on a tie keep the previous sign).
- Slow: `rockCap = mix(8, 55, smoothstep(10, 60, rd0))`.
- Never enter rock: if the next head position has `rockDistance < 2`, do not advance.
- Collision: `rd0 < 5` and `rd0` decreasing and `v > 8` → event `worm:collide { intensity: saturate(v / 40) }`, phase `'stunned'` for 1.5 s, `v ×= 0.15`. During the stun the head slews at up to 0.9 rad/s toward the `rockDistance` gradient (4-sample finite difference) and is pushed along it at 3 m/s until `rd0 ≥ 6`; then the previous phase resumes.

### 4.6 AI phases (not ridden)

`state.phase` uses only the PLAN names; `state.sub` carries the internal step.

| phase / sub | Behaviour | Exit |
|---|---|---|
| `approach` / `far` | 30 m/s, e = 0.12. Aim at `P + perp × 12 m` (P = player, side fixed at spawn). `steer = clamp(2·angleError, −1, 1)` | distance to P < 140 m |
| `approach` / `pass` | Target speed 10, e → 0.5, hold heading past P at 12 m lateral offset. Emit `worm:arrive` once when distance < 60 m, with an automatic roar | head is 20 m beyond P along its heading |
| `circle` | Orbit a fixed centre (P when the circle starts; re-centre only if the player is > 120 m from it, so walking to the saddle does not push the body away), radius 60 m, 10 m/s. Desired heading = tangent + `atan((dist − 60)/25)` | 45 s → `leaving` |
| `idle` | Decelerate to 0 (coasts about 25 m), lie half-buried, breathing | 25 s → `leaving` |
| `leaving` | Target 24 m/s, steer away from P and rock, e → −0.2 | tail node `e < −0.1` or 12 s: `present = false`, event `worm:leave`, phase `'none'` |

## 5. Glue (`wormSystem.js`)

`createWormSystem(ctx)` per frame: (1) if `state.mode === 'riding'` build `cmd` from `ctx.input` (A/D steer, W/S throttle, Shift surge, Space breach on press, F roar); (2) `sim.step(dt, cmd)`; (3) copy to `ctx.state.worm` (`position`, `heading`, `speed`, `vigor`, `phase`, `saddle`, `saddleUp`, `emergence`, plus the additive fields); (4) forward sim events to `ctx.events` and emit `worm:surge:start` / `worm:surge:end` on `surging` edges; (5) write `tSpine` relative to the head and move the mesh group; (6) drive rig and material uniforms; (7) `wormFx.update`.

Public methods used by `ride.js` (calls on `ctx.systems.worm`, no internal imports): `spawnApproach(target)` → picks the spawn point and emits `worm:summoned { eta }`; `setPhase(phase, params)`; `setRidden(bool)`; `addVigor(n)`; `remove()`. The system also listens to `bloom:collect { amount }` → `addVigor(amount)`.

Spawn search: 12 candidates at 450..600 m, preferring bearings more than 100° off the camera's forward; reject if any point sampled every 40 m on the line to the player has `surfaceAt === 'rock'` or `rockDistance < 80`; take the first valid, else the candidate with the fewest rejections. `eta = distance / 30`.

Roar: jaw to 0.69 (38°) for 1.4 s, `uSail` → 1, glow flash, event `worm:roar`, 3 s cooldown.

## 6. Ride state machine (`ride.js`)

`createRideMachine(cfg)` is pure (takes plain numbers and booleans, returns the new state and a list of events) so it is unit-testable; `createRideSystem(ctx)` feeds it and applies the results. Surfaces that count as sand for the horn: `'sand'` and `'salt'`.

| State | Enter | While | Exit |
|---|---|---|---|
| `foot` | default | F down → `horn:start`, go to `horn` | |
| `horn` | F held | Released before 1.8 s → `horn:cancel` → `foot`. At 1.8 s → `horn:sound { ok, reason }` | `ok` → `waiting`; else `foot` |
| `waiting` | `worm.spawnApproach` | Prompt when mount conditions hold | E → `mounting`; `worm:leave` → `foot` |
| `mounting` | `ride:mount:start`, `state.mode = 'mounting'` | 1.6 s tether sequence | `ride:mount:done`, `state.mode = 'riding'`, `worm.setRidden(true)` → `riding` |
| `riding` | | Prompt "E — Dismount" while speed < 12 | E and speed < 12 and not breach → `dismounting` |
| `dismounting` | `ride:dismount` | 0.9 s slide | `state.mode = 'foot'`, `worm.setPhase('idle')` → `waiting` (25 s remount window is the idle timer) |

Horn failure reasons: `'surface'` (not on sand or salt), `'near-rock'` (`rockDistance < 40`), `'cooldown'`, `'busy'` (mounting or riding). Cooldown 20 s after success, 3 s after a failure. If a Waker is already present and not ridden, a successful horn re-calls it (`setPhase('approach')` from where it is) instead of spawning a second one.

Mount conditions: distance(player, saddle) ≤ 24 m, phase is `circle`, `idle` or `approach`/`pass`, emergence ≥ 0.35, speed ≤ 14. Prompts: `ui:prompt { id: 'tether', key: 'E', text: 'Throw tether' }`, cleared with `ui:prompt:clear`. E at speed ≥ 12 while riding: `ui:toast { text: 'Slow down to dismount' }`, at most once per 3 s.

Tether sequence (t in seconds from `ride:mount:start`):

| t | Action |
|---|---|
| 0–0.25 | Line tip flies from the hand to the saddle, `easeOutCubic`; line sag `0.08 × length` |
| 0.25–0.40 | Line goes taut (sag → 0); player is tugged 0.3 m toward the saddle |
| 0.40–1.60 | Flight: `p(τ) = (1−τ)²·P0 + 2τ(1−τ)·C + τ²·S`, τ = `easeInOutCubic((t − 0.4)/1.2)`, `S` = the saddle **this frame**, `C = (P0 + S)/2 + Y·(6 + 0.25·length(S − P0))`. Re-evaluated every frame so the landing always meets the moving saddle. Player yaw turns to the Waker heading over the last 0.5 s |

Tether render (owned by `ride.js`): camera-facing ribbon, 16 points, 0.05 m wide, colour `#d8c9a8`, exposed through `state.ride.tether`. Dismount: Bezier from the saddle to a ground point `saddle + right·side·(R + 3)` at terrain height (side = the flank with the larger `rockDistance`), then player velocity = `0.3 × wormVelocity + side·2 m/s`.

While `mounting` or `riding`, `ride.js` writes `state.player.position`, `yaw` and `state.ride.quat` every frame (seat = `saddle + saddleUp × 0.9`).

Debug helpers: at creation, if `ctx.debug` exists, assign `ctx.debug.summon` and `ctx.debug.mount`; also expose the same as `summonNow()` and `mountNow()` on the system.

- `summon({ distance = 150 } = {})`: ignores horn conditions and cooldown, spawns on sand at that distance, state → `waiting`. Returns `true`, or `false` if no sand was found.
- `mount()`: if no Waker is present, spawns one in `circle` 30 m from the player at emergence 0.5; then completes the mount instantly (no tether animation), emitting `ride:mount:start` and `ride:mount:done` in order. Riding by the next frame.

## 7. Sand interaction and FX

### 7.1 Wake displacement (`sandMaterial.js`)

```glsl
uniform vec4  uWakePoints[16];   // x, z, radius, berm height (m)
uniform float uWakeMound[16];    // centre mound height (m), 0 for most points
uniform int   uWakeCount; uniform vec4 uWakeBounds;   // x, z, radius of everything
float wakeHeight(vec2 xz, out vec2 grad) {
  grad = vec2(0.); float h = 0.;
  if (distance(xz, uWakeBounds.xy) > uWakeBounds.z) return 0.;
  for (int i = 0; i < 16; i++) { if (i >= uWakeCount) break;
    vec4 w = uWakePoints[i]; vec2 dv = xz - w.xy; float d = length(dv) + 1e-4;
    float sg = max(0.55*w.z, 2.5), a = (d - 1.25*w.z)/sg, b = d/(1.1*w.z);
    float ring = w.w*exp(-a*a), mound = uWakeMound[i]*exp(-b*b), hi = ring + mound;
    if (hi > h) { h = hi; grad = (dv/d)*(ring*(-2.*a/sg) + mound*(-2.*b/(1.1*w.z))); }
  } return h;
}
```

Vertex shader adds `wakeHeight` to the terrain y; fragment shader calls it again and applies `normal.xz −= grad` before normalising (per-pixel, so the berm is smooth even on a coarse terrain grid). `max` rather than sum stops overlapping points stacking. `wormFx` exports a JS twin `wakeHeightAt(x, z)`.

Points, set by `wormFx` each frame (the body is hidden inside the terrain where it is buried, so no trough is cut; the furrow behind is the trail ribbon):

- Point 0: 6 m **ahead** of the snout, radius 7, berm 0, mound `1.2·speed01·smoothstep(0.2, 0.5, e)`: the pile of sand pushed in front.
- Points 1..15: nodes at s = 9, 17, 26, 36, 47, 59, 72, 85, 98, 110, 121, 131, 140, 148, 155; radius `1.06·R(s)`; berm `1.6·smoothstep(2, 40, v)·smoothstep(−0.1, 0.3, e_node)·R/6`; mound `1.8·(R/6)·(1 − smoothstep(0.05, 0.3, e_node))`. The mound term is the approaching swell: a 1.8 m ridge with no body showing.

### 7.2 Trail ribbon (`wormFx.js`)

Strip draped on the terrain from the tail back along the stored path: one cross-section every 4 m for 260 m (65 × 5 vertices), half-width `1.15 × 6 m`, y = `heightAt + 0.05`, `polygonOffset`, `depthWrite: false`, transparent `MeshStandardMaterial`. Albedo = `uSandColor × 0.82` (freshly churned sand is darker and has no ripples), a procedural normal map with a shallow V and two slumped side berms plus churn noise, alpha = `(1 − age/40 s) × edge falloff`. Rebuilt every 4 m of travel, not every frame.

### 7.3 Particle system (`fx/particles.js`)

Two stateless GPU layers, each one instanced-quad draw with a ring buffer written by `addUpdateRange`; nothing is simulated on the CPU.

- `dust`: soft round sprite. `grain`: dense sprite stretched along its velocity (aspect up to 1:6).
- API (positional numbers, zero allocation): `particles.spawn(layer, px,py,pz, vx,vy,vz, life, size0, size1, r,g,b, alpha, gravity, drag)`.

```glsl
float t = uTime - aSpawnTime; float k = max(aDrag, 0.05); float e = exp(-k*t);
float m = (t - (1.0 - e)/k);
vec3 p = aPos + aVel*(1.0 - e)/k + (vec3(0., aGravity, 0.)/k + uWind) * m;   // exact for linear drag
float life01 = t / aLife;   // discard when > 1; size = mix(size0, size1, sqrt(life01))
```

Shading: `col = aColor × (ambient + sunColor × (0.55 + 0.45·wrap))` with a spherical fake normal from the sprite uv, plus forward scatter `sunColor × 0.6 × pow(saturate(dot(V, −sunDir)), 4)` so dust rims gold when you look toward a low sun. Alpha = `aAlpha × smoothstep(0, 0.1, life01) × (1 − smoothstep(0.6, 1, life01)) × softness`; softness is a depth fade over `0.5 × size` when the post chain exposes a depth texture, otherwise `smoothstep(0, 0.5·size, worldY − spawnGroundY)`. Premultiplied alpha, `depthWrite: false`, scene fog applied. Grain life is capped at spawn to `0.85 × 2·vy/|g|` so it dies at ground level.

Live-particle budgets (both layers, whole game): Low 1500, Medium 4000, High 8000, Ultra 14000. The Waker may use 70%. All rates below are Medium; scale by `budget / 4000`.

### 7.4 Recipes (`wormFx.js`)

Sand colours: light `#d9b98a`, body `#c8a474`, shadowed grain `#b08a5a`, each multiplied by `uSandColor / #c8a474`; the plume also mixes 35% toward `ctx.world.fogColor`.

| Effect | Layer | Where | Rate | Size (m) | Life (s) | Velocity (m/s) | g, drag | Alpha |
|---|---|---|---|---|---|---|---|---|
| Bow wave, cloud | dust | both sides of the beak at the sand line | `60·speed01·e` /s | 3 → 9 | 1.6–2.4 | side 4–9, up 5–9, fwd `0.35·v` | −9, 1.2 | 0.55 |
| Bow wave, thrown sand | grain | same | `90·speed01·e` /s | 0.6 → 1.4 | cap | side 3–7, up 8–14, fwd `0.5·v` | −18, 0.3 | 0.9 |
| Flank spray | dust | 10 stations per side, s 6..110, at the sand line | `50·speed01` /s total | 1.5 → 4 | 1.0–1.6 | out 3–6, up 2–4, fwd `0.2·v` | −8, 1.5 | 0.45 |
| Sand pouring off plates | grain | random rear plate lips, θ within ±80° of dorsal, s 0..60 | `120·shed` /s | 0.25 × 1.5 streak | 0.8–1.3 | `0.6·bodyVel` + down 1–3 | −14, 0.4 | 0.7 |
| Dust plume | dust | above s 90..160 | `8 + 8·surge` /s (×0.7 on approach) | 8 → 30 | 6–10 | up 1.5–3, wind `dir·strength·6` | 0, 0.6 | 0.22 |
| Swell crest | dust | point 0 and nodes 1–4 while e < 0.3 | 14 /s | 2 → 6 | 1.5–2.5 | up 1–2, fwd `0.6·v` | −2, 1.0 | 0.35 |
| Breach take-off | dust + grain | head | burst 180 + 120 | 4 → 14 / 0.8 → 1.6 | 2.5–4 / cap | up 14–30, out 6–16 | −12, 0.8 / −18, 0.3 | 0.6 / 0.9 |
| Breach landing crown | dust + grain | head | burst 260 + 200 | 5 → 16 / 0.8 → 1.8 | 3–4.5 / cap | out 12–28, up 10–24 | −12, 0.8 / −18, 0.3 | 0.6 / 0.9 |
| Landing base surge | dust | ring radius 8 m at the head | burst 60 | 10 → 40 | 4–6 | out 18, up 1 | 0, 1.5 | 0.30 |
| Collide | dust | head | burst 80 × intensity | 3 → 12 | 2–3 | back 4–10, up 3–8 | −6, 1.0 | 0.5 |

`shed` = 0.15 while moving, 1.0 for 6 s after emergence crosses 0.3 upward (decaying with τ = 2.5 s), 1.0 during a breach. Emit positions use node `sandY` from the spine data: no extra `heightAt` calls.

## 8. Feel

### 8.1 Ride camera (`camera.js`)

> **As built (integration, art review):** default close chase framing: 28–34 m behind the saddle
> (with speed), elevation 18° → 14°, a 6 m springy lateral offset to the outside of the turn,
> look-at 32–36 m ahead of the saddle and 3.5 m below the body line, FOV 60–62° at cruise to 76°
> at surge (+2° kick). The mouse wheel blends to the wide framing in the table below (40–55 m,
> 18° → 13°, FOV 78–92°). Mount and exit blends swing up through a 14 m arc; a blend that would
> start more than 150 m away snaps. The camera exposes `yaw` / `pitch` setters and `camera.ride`
> (`orbitYaw`, `orbitPitch`, `zoom`, `mouseIdle`).

| Parameter | Value |
|---|---|
| Distance behind the saddle | `mix(40, 55, speed01)`, +8 m during a breach |
| Elevation | `mix(18°, 13°, speed01)` |
| Look-at point | `saddle + saddleFwd × mix(14, 26, speed01) + Y × 4` |
| Heading follow | critically damped spring, ωn = 2.4 rad/s on the Waker heading: a full cruise turn leaves the camera 18° behind, surge 9° |
| Position spring | ωn = 3.5 horizontal, 2.0 vertical (filters dune bobbing; in a breach the animal rises in frame) |
| FOV | `78 + 14·smoothstep(10, 55, v)`, +2° kick on `worm:surge:start` decaying in 0.6 s, clamp 92, spring ωn = 3 |
| Roll | `clamp(−yawRate/0.38 × 4°, ±4°)`, low-pass τ = 0.6 s |
| Mouse orbit | yaw free, pitch −5°..55°; recentres at 0.8 rad/s after 2.5 s without mouse input when v > 8 |
| Terrain | camera y ≥ `heightAt + 2.5`; 8 samples along the arm, shorten to a minimum of 18 m when blocked (in ωn = 8, out ωn = 1.5) |
| Mount blend | foot pose → ride pose over the 1.6 s mount, `smootherstep`, quaternion slerp |

Shake uses a trauma value 0..1, amplitude = `trauma²`, linear decay. Offsets from three value-noise channels: yaw ±0.6°, pitch ±0.5°, roll ±0.8°, position ±0.35 m at amplitude 1.

| Source | Trauma | Frequency | Decay |
|---|---|---|---|
| Always while riding | handheld sway 0.15°, separate channel | 0.7 Hz | none |
| Speed rumble | floor `0.06 + 0.10·speed01` | 3 Hz | none |
| Surge | +0.35 on start, floor 0.22 while surging | 5 Hz | 0.5 s |
| Breach take-off | +0.30 | 4 Hz | 0.6 s |
| Breach landing | `max(trauma, 0.9·intensity)` | 9 Hz | 0.8 s |
| Collide | `max(trauma, 0.8·intensity)` | 12 Hz | 0.6 s |

### 8.2 Rider attachment and sway (`ride.js`)

The rider is a damped pendulum driven by saddle-frame acceleration; ωn = 5 rad/s, ζ = 0.45.

- `aLat = v × yawRate` (10.6 m/s² in a full cruise turn), `aLon = dv/dt`.
- Targets: `lean.lat = clamp(0.022·aLat, ±0.30)` rad into the turn, `lean.lon = clamp(−0.03·aLon, −0.25, 0.35)` rad (thrown back on surge, forward on braking).
- `state.ride.quat` = saddle frame × lean. WP2's rider mesh and cloth read it; if they do not, the lean is still visible through the whole-rider transform.

### 8.3 On-foot contact (`player.js`)

When on foot within `R + 0.5` of the nearest of the 91 nodes (and above its sand line), push the player out to that distance and add the node's velocity. No damage.

### 8.4 What makes 160 m feel heavy

1. Every response is slow and layered: 0.4 s input ramp, 0.9–1.4 s yaw lag, 1.6–2.2 s speed lag, 2.4 rad/s camera spring. Nothing snaps.
2. The turn travels: head looks first (`uHeadYaw`), the saddle follows 1 s later (29 m at cruise), the tail 5.7 s later. A full turn is visible as a curve of body ahead of you.
3. Shake is low frequency (3–5 Hz) and small; high-frequency shake is reserved for impacts.
4. Effects are big and slow: 30 m dust sprites living 8 s, a furrow 14 m wide and 260 m long, a berm of sand moving ahead of the head.
5. Scale cues stay in frame: the rider is 1/90 of the body, sails taller than the rider by five times, plates you could lie on.
6. The breach is 3 s long. Large things fall slowly; resist shortening it.

## 9. Unit tests

`tests/wormSim.test.js` (stub env: flat or sine `heightAt`, configurable `rockDistance`; fixed dt 1/60):

1. `bodyRadius`: 6.0 at s = 50, 1.2 at s = 160, non-increasing from 30 to 160.
2. `turnRateAt`: 0.38 at 28, 0.18 at 55, and `v / turnRateAt(v) ≥ 32` for every v in 1..55.
3. `breachLift`: 0 at t = 0 and t = 3, 30 ± 0.01 at t = 1.5, never negative.
4. Speed: from 14 with full throttle settles at 28 ± 0.5 and never exceeds 28; surge reaches 55 ± 1; 2 s after a step change the speed has covered 55–85% of the gap.
5. Steering: full lock at cruise settles to 0.38 ± 0.01 rad/s; after 0.5 s the yaw rate is still below 50% of that.
6. Path follower: straight run → nodes collinear, spacing `DS ± 0.02`. Constant turn → every node within 0.6 m of the head's recorded path (slither subtracted), spacing `DS ± 0.05`.
7. Terrain following: on sine terrain each node centre equals `ySm + 0.94·R·(2e − 1)` within 0.01; ridden emergence stays in 0.45..0.60.
8. Vigor: 5 s of surge drains 60 ± 1; 5 s of rest restores 30 ± 1; clamped 0..100; surge stops at 0 and cannot restart below 15; breach refused below 35 vigor or below 20 m/s.
9. Breach: start then land exactly once, 3.0 ± 0.02 s apart; head lift peaks at 30 ± 0.5; the node at s = 80 never leaves its ground-following height.
10. Rock: with a wall ahead the head never reaches `rockDistance < 2`; a forced head-on approach emits `worm:collide` once, phase `'stunned'` for 1.5 ± 0.02 s, then recovers.
11. AI: approach reaches `circle` and emits `worm:arrive` once; after 15 s in `circle` the head stays 60 ± 12 m from the circle centre; `leaving` ends with `present = false` and one `worm:leave`.
12. Determinism: same seed and inputs, 2000 steps → identical `spine` arrays. Frame-rate tolerance: 10 s at dt 1/30 vs 1/120 → head within 1.5 m.
13. No NaN in `spine` at spawn, at speed 0, and during a breach.

`tests/ride.test.js` (pure machine): horn held 1.79 s → `horn:cancel`, 1.8 s → `horn:sound`; each failure reason; cooldowns 20 s and 3 s; mount only when every condition holds; mount lasts 1.6 s and emits start then done; dismount refused at speed ≥ 12 and during a breach; remount works during idle; `worm:leave` returns to `foot`; `mountNow` reaches `riding` and emits both mount events in order.

`tests/wormMesh.test.js`: plate triangle counts match 2.4 per quality; 830 plate instances, 58 spines, 54 membrane panels; no NaN; no spine with s in [25.5, 32.5].

## 10. Performance budget (Medium, mid laptop GPU, 60 fps)

| Item | Budget |
|---|---|
| Draw calls, main pass | ≤ 9: plates, core, bone, petals (2 groups), spines, membranes, trail, tether; plus 2 particle layers |
| Draw calls, shadow pass | ≤ 5 (no trail, tether, particles; membranes dropped at Low) |
| Triangles | per table 2.4; shadow pass uses the Low plate geometry at Low and Medium |
| Textures | `tHideA` + `tHideB` at 1024² + `tDetail` 512² + `tSpine`: about 12 MB with mips |
| Bake time | ≤ 150 ms total at startup, behind the title screen |
| CPU per frame | sim ≤ 0.15 ms, fx emit ≤ 0.25 ms, spine upload ≤ 0.05 ms; `heightAt` calls ≤ 12 per frame on average (path samples and feelers only) |
| GPU | Waker + its particles ≤ 3.0 ms at 1080p Medium; wake loop only runs within `uWakeBounds` |
| Allocation | zero per-frame allocation in `step`, `wormFx.update` and the camera |

## 11. Acceptance checklist

Originality and silhouette
- [ ] Mouth is four diagonal petals: no teeth, no ring. The closed beak reads as a spiral bud with no straight mouth line.
- [ ] Side view reads, in order: beak, ploughshare crest, front sail, saddle gap, main sail, serrated plated back, spade finial.

Hide (idle Waker, camera 3 m from the flank, Medium, 1080p)
- [ ] Plate lips are geometry: they cast and receive sun shadow, and the back profile against the sky is stepped.
- [ ] Three scales of relief show at once: lip steps (≥ 0.2 m), lengthwise branching fissures, pits and scratches.
- [ ] Rear edges and ridge tops are pale and smoother; fissure floors are near black; no two of five adjacent plates match.
- [ ] Sand lies on up-facing surfaces and in recesses, none on vertical flanks; a dark damp band about 2 m high sits above the sand line while moving.
- [ ] Teal light sits in the recess under each lip, brightens with speed, pulses head to tail on surge. Sails glow warm when backlit.

Numbers (read `window.__sandwake.state.worm` after `debug.mount()`)
- [ ] Hold W: speed settles at 28 ± 0.5. Hold Shift: 55 ± 1 and vigor falls 12 /s. Emergence stays 0.45..0.60.
- [ ] Full lock: heading changes 0.38 ± 0.02 rad/s at cruise, 0.18 ± 0.02 at surge.
- [ ] Space at ≥ 20 m/s and ≥ 35 vigor: `worm:breach:start`, then `worm:breach:land` 3.0 s later, vigor −35, saddle rises about 30 m, shake lasts 0.8 s.
- [ ] Driving at rock it veers and slows; a forced hit emits `worm:collide` and stuns for 1.5 s.
- [ ] E above 12 m/s shows the toast; below 12 it dismounts; E again remounts within 25 s.

Loop and feel
- [ ] `debug.summon()`: swell and plume approach, it passes about 12 m away, then circles at about 60 m; `worm:arrive` fires once.
- [ ] The tether mount takes 1.6 s and lands on the saddle while the Waker is moving.
- [ ] Camera sits 40–55 m back, FOV 78–92°, lags and rolls in turns, never clips terrain.
- [ ] One riding screenshot at cruise shows bow wave, flank spray, pouring sand, plume, trail furrow and berm together.

Quality and safety
- [ ] 60 fps at Medium while riding at surge through a breach; no hitch on spawn; no console errors.
- [ ] `npm test` and `npm run build` pass; `wormSim.js` imports nothing from three.js.
