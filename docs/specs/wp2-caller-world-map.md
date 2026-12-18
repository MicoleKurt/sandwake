# WP2 spec: the Caller, world content and the map

Implements PLAN sections 3.3, 3.5, 3.6 (storms), 4 (rock, cloth) for the files WP2 owns (PLAN 7). Everything here is procedural and original to SANDWAKE (PLAN 1). No asset, name or layout is taken from any existing work; the map's geography comes only from our seeded heightfield.

## 0. Ground rules

### 0.1 Conventions (one `CONV` constant block at the top of each file; change there only if WP0 differs)

- World: +X east, -Z north, +Y up, metres. Yaw 0 faces -Z; forward = `(-sin yaw, 0, -cos yaw)`.
- Rider rig local space: origin at the feet, +Y up, -Z forward. Units metres.
- Quality: `const q = ctx.quality.level ?? ctx.quality.name ?? 'medium'`, then a local `BUDGET[q]` table (section 12). Never read other quality fields; WP0's field names are not in the contract.
- RNG: `mulberry32(hash32(seed, a, b, layerId))` from `core/rng.js`. If `hash32` is missing, define it locally: `h = seed ^ a*0x9E3779B1 ^ b*0x85EBCA77 ^ layer*0xC2B2AE3D; h ^= h>>>15; h = imul(h,0x2C1B3C6D); h ^= h>>>12`.
- Keep every stub's exported names and signatures. Add exports; do not rename.
- Pure logic lives in exported functions with no DOM, no renderer, no `ctx` (only a `world` object with `heightAt/normalAt/surfaceAt/rockDistance/regionAt`), so Vitest can run it in Node.

### 0.2 Contract gaps and the fallback that ships

| Gap | What WP2 does with only PLAN 6 | Optional upgrade (detect, never require) |
|---|---|---|
| Region ids not listed | `REGION_KEY` map by **name** (`'The Vael Erg'` to `vael`, `kessamir`, `saltglass`, `ribs`, `ashen`, `narrows`, `tharn`, `emberfall`); `weights` read as `weights[id] ?? weights[index]` | - |
| Beacon positions owner | `computeBeaconSites(world)` in `beacons.js` (5.1). Used if `state.objectives.beacons` has fewer than 7 entries | If `world.beaconSites` exists, use it verbatim |
| Plinth is not in the heightfield | Flush rock pavement (walkable because it *is* the terrain height) on a local high point; only the pedestal is raised | If `surfaceAt(site)==='rock'` already, skip the pavement mesh |
| Prop collision | `scatter.js` resolves circle colliders by correcting `state.player.position` (3.5) | WP1 may read `ctx.systems.scatter.obstaclesNear(x,z,r,out)` for Waker steering |
| Storm grade (post is WP0) | CSS overlay with `mix-blend-mode: color` (7.3) | If `ctx.systems.post.setGrade` exists, call it instead |
| Water level | Derived at init from `surfaceAt==='water'` samples (4.5) | `world.waterLevel` if present |
| Save API (WP3) | `state.fog` plus pure `encodeFog/decodeFog`, `objectives.serialize/restore` (8.1, 9.6) | - |

---

## 1. The Caller: `src/player/riderMesh.js`

> **Superseded look.** The costume, palette and silhouette below are replaced by
> `docs/specs/character-direction.md` (dark practical leathers, long weathered cloak, sash,
> bone horn, head uncovered by default; its originality exclusions apply). The rig, API,
> animation, cloth solver and footprint parts of this section still apply; the cloak's pin
> line is the `cloakPins` socket set (`hemRing` is a fixed pelvis ring). The 7,500-triangle
> budget in 1.3 predates that direction and is under review (see `docs/notes/caller.md`).

Design intent: a desert walker in sun-bleached homespun, read at 4 to 8 m from behind. Silhouette cues in order of importance: wide pale mantle, crimson sash tails moving, tall pack frame with the curved horn, brass glint at the eyes. Loose cloth everywhere; nothing fitted, nothing dark, no face mask (cheeks and nose bridge are bare skin; the head-cloth tail lies loosely over chin and mouth).

### 1.1 API

```js
export function createRiderMesh(ctx) // -> { group, update(dt, t), sockets, dispose }
// group: THREE.Group positioned/yawed by player.js exactly like the placeholder. All animation happens
// on the inner `rig` child, so it is safe whether or not player.js also moves `group`.
// sockets: { pelvis, chest, head, handR, hipKnot, hemRing[20], packTop } (Object3D, read by cloth.js)
```
`update` self-drives from `ctx.state` (mode, `player.velocity`, `onGround`, `surface`, `worm.*`) and from events `horn:start|cancel|sound`, `player:jump`, `player:land`, `player:step`, `ride:mount:start|done`, `ride:dismount`. In mode `riding` the rig's up axis is slerped to `state.worm.saddleUp` (rate 10/s).

### 1.2 Proportions (1.76 m, about 7.5 heads) and joints

Rigid hierarchy of `Object3D` joints, no skinning: every joint is covered by cloth or wraps, so capsule overlaps never show. Joint rest positions (+X is the Caller's right; x given for the right side, mirror for left):

| Joint | Pos (x, y, z) | Segment | Radius top to bottom |
|---|---|---|---|
| pelvis | 0, 0.96, 0 | - | 0.17 sphere |
| spine | 0, 1.08, 0 | to chest 0.22 | torso ellipse 0.18 x 0.11 half-axes |
| chest | 0, 1.30, 0 | to neck 0.20 | 0.19 x 0.115 |
| neck | 0, 1.50, 0 | 0.07 | 0.05 |
| head | 0, 1.57, -0.01 | ellipsoid 0.19 w, 0.235 h, 0.21 d | - |
| shoulder | 0.19, 1.44, 0 | upper arm 0.29 | 0.048 to 0.040 |
| elbow | child | forearm 0.26 | 0.040 to 0.032 |
| wrist | child | hand 0.17 mitt (flattened capsule + thumb) | 0.035 |
| hip | 0.095, 0.93, 0 | thigh 0.44 | 0.075 to 0.060 |
| knee | child | shin 0.43 | 0.055 to 0.040 |
| ankle | child, y 0.09 above sole | foot 0.26 long, 0.095 wide | - |

### 1.3 Parts (all generated in code; merge by material; total rigid body at most 7,500 triangles)

| Part | Construction | Notes |
|---|---|---|
| Mantle (outer robe, rigid upper) | Lathe, 24 radial x 10 rings, elliptical 0.21 x 0.14 at shoulders to 0.20 x 0.16 at hip ring (y 0.92), open 6 cm down the front | Fold relief: `r += 0.011*sin(9θ + 2*noise)*smoothstep(1.40,1.05,y)`; shoulder yoke overlaps sleeves 4 cm |
| Under-tunic | Visible at neck V and through the front opening | Darker tone |
| Sleeves | Tapered tube 12 x 6 on each arm, radius 0.070 at shoulder to 0.10 at mid-forearm (bell), then bound by 5 wrap turns to the wrist | Wraps: torus rings r 0.006, pitch 0.022 |
| Head-cloth | Two wound bands (swept ellipse, 3 overlapping turns, each edge raised 4 mm), nape drape to y 1.42, loose tail over chin | Tail end is a verlet strip (2.2) |
| Goggles | 2 brass rims: torus R 0.032, r 0.007, 16 x 8; lens disc recessed 3 mm; side shield (quarter cylinder); leather strap 18 mm around the head | The only metal on the head: must catch the sun |
| Sash waist | 3 overlapping band turns, total height 0.11, radius = mantle + 6 mm, knot (two crossed ellipsoids 0.05) at left hip (-0.17, 1.02, -0.03) | Tails are cloth (2.2) |
| Legs | Capsules; shins wrapped: 14 spiral turns as real geometry ridges (2.5 mm) | Thighs are hidden by the hem |
| Boots | Soft boot: lofted from 5 cross-sections, separate 8 mm sole, folded cuff at y 0.20 | |
| Pack frame | Bent-wood U (tube r 0.012, 0.34 w x 0.52 h, top at y 1.62), 3 cross bars, woven panel (basket normal map), 0.16 deep; bedroll on top (cylinder 0.36 x r 0.07, striped); gourd (lathe, 0.11) hanging right; 2 shoulder straps 28 mm | Pack top rises 6 cm above the head: key silhouette |
| Bone horn | Tube swept along a 110 degree arc, length 0.62, r 0.045 (bell, flared lip) to 0.012 (mouthpiece), 20 x 10, 3 brass bands, cord loop | Two copies: slung diagonally on the pack's left side; held in `handR`. Swap visibility 0.25 s into the horn raise |

UV rule (critical for realism): **every cloth UV is in metres** (u around, v down) so the weave has one uniform physical thread pitch across all parts. Non-uniform weave density reads as fake immediately.

### 1.4 Materials

| Surface | Base colour | Rough / metal | Extra |
|---|---|---|---|
| Mantle, sleeves (linen) | `#D9CDB4` | 0.92 / 0 | sheen 0.5, sheenRoughness 0.8, sheenColor `#F3EBDA` |
| Under-tunic, leg wraps | `#B8A888`, `#A89878` | 0.95 / 0 | |
| Head-cloth | `#E4DAC6` | 0.90 / 0 | |
| Sash (twill) | `#8E1B1F` (lit ridge `#B3262B`, fold shadow `#5A0F14`) | 0.72 / 0 | sheen 0.8, sheenColor `#D8484A`, DoubleSide |
| Brass | `#B08D3C` | 0.35 / 1.0 | tarnish: roughness +0.3 and colour x `#6E6238` where noise > 0.6 |
| Lens | `#2A1608` | 0.08 / 0 | clearcoat 1; emissive 0 |
| Leather | `#4A3324` | 0.65 / 0 | |
| Reed and wood | `#9A7B4F`, `#6E5A44` | 0.85 / 0 | basket-weave normal |
| Bone horn | `#E8DFC8` to tip `#6B5A3E` | 0.55 / 0 | fine longitudinal grain normal |
| Skin | `#8C6246` | 0.6 / 0 | |
| Boots | `#5B4634` | 0.8 / 0 | sand dusting on top faces |

Cloth uses `MeshPhysicalMaterial` (built-in sheen is the cheap correct answer for cloth rim light) plus `onBeforeCompile` for three injected terms. Weave normal map: bake once to a 256 x 256 canvas, tileable, 16 x 16 threads, RepeatWrapping, mipmaps, anisotropy 4, `repeat = 1 / 0.056` per metre (thread pitch 3.5 mm linen; sash uses 2.2 mm and a 2/1 twill offset). Height function for the bake:

```js
// p = uv * 16 (threads). Round thread profile, plain weave over/under.
const prof = (x) => Math.sqrt(Math.max(0, 1 - (2 * (x - Math.floor(x)) - 1) ** 2));
const i = Math.floor(p.x), j = Math.floor(p.y);
const warp = prof(p.x) * (0.6 + 0.4 * Math.sin(Math.PI * (p.y + i)));       // runs along v
const weft = prof(p.y) * (0.6 + 0.4 * Math.sin(Math.PI * (p.x + j + 1)));   // runs along u
const h = Math.max(warp, weft);            // normal = sobel(h), strength 1.6; AO = 0.75 + 0.25*h
```
Injected terms: (a) slub, irregular thread thickness visible at mid distance: `albedo *= 1.0 + 0.09*(noise(vec2(uv.x*40.0, uv.y*900.0)) - 0.5) + 0.07*(noise(vec2(uv.x*900.0, uv.y*40.0)) - 0.5)`; (b) macro crease normal from object-space noise at 6 cycles/m, strength 0.25; (c) sand staining from a vertex attribute `aDirt` (1 at hem, cuffs, boot tops, 0 above the waist): `albedo = mix(albedo, vec3(0.718,0.604,0.416) /*#B79A6A*/, aDirt*0.55)`. Rider and cloth cast and receive shadows.

### 1.5 Procedural animation

A pose is a `Float32Array` of joint Euler angles plus pelvis offset. Each frame: compute target pose per state, blend weights move at 8/s, final joints are exponentially smoothed at 14/s (no pops).

**Gait is distance-driven** (no foot sliding). Step length `s(v) = clamp(0.55 + 0.21*v, 0.6, 2.45)` m, so 5 m/s is a 3.1 steps/s trot and 9 m/s is a 3.7 steps/s run. `phi += 2π * v / (2*s(v)) * dt`. On each `player:step`, phase-lock: pull `phi` toward the nearest multiple of π with gain 0.35 so footfalls, audio and prints agree. `g = smoothstep(3, 8, v)` blends walk to run. Left leg uses `phi`, right `phi + π`.

| Channel | Formula (radians, metres) |
|---|---|
| Hip pitch | `lerp(0.42,0.75,g)*sin(phi) + lerp(0.05,0.22,g)` |
| Knee flex | `lerp(0.12,0.30,g) + lerp(0.85,1.55,g)*pow(max(0,cos(phi+0.6)),1.5)` (peak in early swing) |
| Ankle | `-0.35*sin(phi-0.4)` |
| Pelvis bob y | `-lerp(0.018,0.045,g)*cos(2*phi)`; sway x `0.015*(1-g)*sin(phi)`; yaw `0.10*sin(phi)`; roll `0.04*sin(phi)` |
| Spine lean | `lerp(0.04,0.24,g) + clamp(accelFwd*0.03,-0.1,0.15)`; chest yaw `-0.14*sin(phi)` |
| Shoulder pitch | `-lerp(0.35,0.75,g)*sin(phi)` (opposes the same-side leg); elbow `lerp(0.25,1.35,g) + 0.15*sin(phi)` |
| Head | pitch `-0.5*spineLean`; yaw toward camera forward, clamp 0.6, rate 4/s |
| Sand | on `surface==='sand'`: bob x 1.25, knee `+0.08` (lifting out of soft ground) |
| Slope | lean `+0.5*slopeAlongHeading` (clamp 0.3); sliding (> 38 degrees): spine `-0.30`, hips `1.0`, knees `0.5`, arms out `0.9` |

| State | Pose |
|---|---|
| Idle | Breath: chest scale 1 +/- 0.012 at 0.22 Hz, shoulders +/- 4 mm. Weight shift every 7 s (pelvis x +/- 0.02, roll +/- 0.02, 1.2 s ease). Head drift from 0.1 Hz noise, +/- 0.25. After 9 s: one strap-adjust gesture (2.2 s) |
| Jump | Airborne: knees 0.6, hips 0.35, arms abduct 0.5. Land: pelvis `-0.12*clamp(speed/8,0,1)`, spring back critically damped, 0.25 s |
| Horn | `horn:start`: 0.35 s raise: right shoulder pitch -1.9, elbow 2.1, head back 0.18, chest +2%, feet 0.16 apart, left hand to hip; horn bell points 35 degrees above forward. Held until `horn:sound` or `horn:cancel`, lower in 0.5 s |
| Mounting | Both arms forward gripping the line (shoulders -2.4), body pitched 1.0 forward, legs trailing (hips -0.3, knees 0.4) |
| Ride | Kneeling crouch astride the ridge: hips 1.45, knees 1.9, spine `0.35 + 0.25*surge`, both hands low forward on the tether loop (shoulder -0.9, elbow 0.6). Roll into turns `clamp(-turnRate*0.9, +/-0.35)`. Pelvis bounces on worm vertical acceleration (spring 40/s2, damping 9/s, clamp 0.08 m). Breach: spine -0.5 |

---

## 2. Cloth: `src/player/cloth.js` and footprints: `src/player/footprints.js`

### 2.1 Solver

```js
export function createCloth(spec)   // pure: { n, pos, prev, invMass (Float32Array), cons: {a,b,rest,k}, lra: {root,maxLen}, tris }
export function stepCloth(c, dt, env) // pure; env = { anchors: Float32Array, wind:[x,y,z], colliders, ground:{y, nx,ny,nz}, t }
export function createClothRig(ctx, rider) // builds pieces, meshes; returns { update(dt,t), dispose }
```
- Position verlet in **world space** (anchor motion through air produces the speed coupling for free).
- Fixed substep `h = 1/120 s` with an accumulator; at most 4 substeps per frame.
- Per substep: `v = (pos - prev) * damp`; add gravity (0, -9.81, 0) and air force; integrate; then `iters` passes of: distance constraints, long-range attachment (LRA), colliders, ground, pins.
- Constraints: structural k 1.0, shear k 0.8, bend (skip-one) k 0.25. Gauss-Seidel in fixed order.
- **LRA** (stops rubber-band stretch at 55 m/s): each particle stores its pinned root and the rest path length to it; if `dist > 1.05*maxLen`, project back onto that sphere. Do this before collisions.
- **Air force** per triangle, split to its 3 particles: `vrel = windVel - vTri` (clamp length to 32); `a = cDrag * dot(vrel, n) * n`. Flutter (flags flap faster in faster air): before the dot, add `perp * 2.2 * sin(6.0*sAlong - t*(4.0 + 0.5*|vrel|)) * min(1, |vrel|/6)` where `sAlong` is metres from the pin.
- `windVel = wind.dir * (2 + 14*wind.strength + 12*world.storm)` m/s, y = 0, plus 15% low-frequency gust noise.
- Teleport guard: if any anchor moved more than 3 m in a frame, translate `pos` and `prev` by that delta.
- Normals recomputed per frame from `tris`; geometry attributes `DynamicDrawUsage`; `frustumCulled = false`.

| Piece | Grid (cols x rows) | Size | Pins | damp | cDrag | Colliders |
|---|---|---|---|---|---|---|
| Sash tail A | 3 x 14 | 0.98 m long, 0.16 tapering to 0.12 wide | row 0 at `hipKnot` | 0.985 | 9.0 | pelvis, thighs, ground |
| Sash tail B | 3 x 12 | 0.80 m, 15 degrees splayed from A | row 0 at `hipKnot` | 0.985 | 9.0 | same |
| Robe hem | 20 x 6 | from hip ring y 0.92 to y 0.34; ring 0.19 x 0.15; circumference grows x 1.5 by the bottom row (natural folds); columns 0 and 19 **not** joined (front slit) | row 0 on `hemRing[]` | 0.970 | 5.0 | pelvis, thighs, shins, pack, ground |
| Head-cloth tail | 2 x 5 | 0.30 m | row 0 at head | 0.980 | 7.0 | torso |

Colliders (rig space, transformed each substep): pelvis sphere r 0.17; torso capsule (0,1.00,0) to (0,1.42,0) r 0.17; thigh capsules r 0.085; shin capsules r 0.06; pack sphere r 0.20 at (0,1.25,0.20). Resolve by pushing the particle to the surface plus 6 mm and scaling its tangential velocity by 0.6. The hem colliding with the swinging thighs and shins is what sells the walk: do not skip it. Ground: one `heightAt` and one `normalAt` at the player per frame give a plane; particles stay 15 mm above it, tangential velocity x 0.5. In mode `riding` the plane is (`worm.saddle`, `worm.saddleUp`). Sash end: last 4 cm is an alpha-tested frayed fringe (tiny canvas texture), so the tail does not end in a ruler-straight edge.

### 2.2 Footprints (system `footprints`)

- On `player:step {surface, sprint}` with surface `sand` (strength 1.0) or `salt` (0.3); none on rock.
- Ring buffer of instanced quads (`InstancedBufferGeometry`): per print `vec4(x, y, z, yaw)`, `vec4(birthT, side(+1/-1), strength, lengthScale)`. Position = player position + right * (0.09 * side), y = `heightAt + 0.02`. Quad 0.30 x 0.13 m, tilted to `normalAt`. Sprint: strength x 1.3, toe-heavy mask variant. Slopes: `lengthScale = 1 + 0.6*slope` (slip marks).
- Mask: 64 x 128 canvas, signed-distance sole + heel, converted to a height then a normal map (print is a depression with a raised 1 cm rim). Fragment computes `ndl` between that normal (rotated by yaw) and `sunDir`, and outputs a **multiplier** on the existing sand: `m = 1.0 + strength*fade*(0.55*(ndl - ndlFlat) - 0.10*inside)`.
- Blending: `CustomBlending`, `blendSrc: DstColorFactor`, `blendDst: ZeroFactor` (result = src * dst), `depthWrite: false`, `polygonOffset -2`. Multiplying the already-fogged framebuffer needs no fog code and lights the sun-facing wall when the target is HDR; on an LDR target it degrades to darkening only.
- Lifetime: `fade = 1 - smoothstep(40, 60, age)`; age advances at `1 + 5*storm + (wind.strength > 0.7 ? 1 : 0)` times real time (wind fills prints). Distance fade 60 to 90 m.

---

## 3. Rock: `src/world/scatter.js` and `src/world/rockMaterial.js`

### 3.1 Archetype library (built once at init from `seed`, time-sliced, one archetype per frame)

| Type | Variants | Base geometry | Vertices LOD0 / 1 / 2 | Built size |
|---|---|---|---|---|
| Boulder | 6 | icosphere, subdivisions 3 / 2 / 1 | 642 / 162 / 42 | unit; instance scale 0.6 to 5 m |
| Slab | 4 | boulder with y scale 0.22 to 0.35 | 162 / 42 / - | 1 to 4 m |
| Scree | 4 | icosphere subdivisions 1 / 0 | 42 / 12 / - | 0.12 to 0.5 m |
| Butte (rock tower) | 5 | footprint loft, 48 angular x 24 rings / 24 x 12 / 12 x 6 | 1,225 / 325 / 91 | absolute: 14, 20, 28, 36, 48 m tall |
| Arch | 3 | tube swept on an arc, 32 x 12 / 16 x 8 | 429 / 153 / - | spans 18, 28, 40 m |

Boulder shaping (fracture planes, then weathering, then a sand-blast notch):

```js
for (k = 0; k < K; k++) {                 // K = 7..12 chisel planes
  n = randUnit(); d = rand(0.55, 0.90);
  for (each vertex p) { s = dot(p, n) - d; if (s > 0) p -= n * s; }   // flat facets with sharp arrises
}
p *= 0.95 + 0.10 * ridged(fbm3(p * 2.3 + seedVec, 2));               // lumps and pits
if (p.y < -0.05 && p.y > -0.30) p.xz *= 0.92;                        // undercut just above the sand line
p.y = max(p.y, -0.35);                                               // flat bed (buried)
p *= (sx, sy, sz); sy in 0.55..0.9, sx/sz in 0.8..1.3
```
Butte: footprint radius `R(θ) = R0*(1 + 0.25*fbm1(θ*1.3) )`, `R0 = 0.28*height`. Ring profile over `h = y/height`: `h < 0.22`: talus skirt, radius `R*(2.12 - 5.1*h)` (a 35 degree apron); `0.22..0.92`: cliff, `R*(1.0 - 0.28*pow(h,1.5))`; top 8%: caprock overhang `+0.05*R` then a rounded crown. Vertical fluting on cliff rings only: `R *= 1 - 0.06*ridged(θ*9 + 2*fbm1(θ*3))`. Ashen Stair variants add columnar jointing: `R *= 1 - 0.03*step(0.5, fract(θ*40/2π))` on the top 30%. Arch: path `x = (W/2)*cos(πs)`, `y = H*pow(sin(πs), 0.8)`; section radius `r0*(1 + 1.2*cos(πs)^2)` (thick legs, thin crown), section squashed 0.7 across the span, same fbm lumps as boulders at 0.08. Strata ledges are **not** baked into geometry; the vertex shader adds them (3.2) so they always line up with the colour bands and run continuously from rock to rock.

### 3.2 `rockMaterial.js`

```js
export function createRockMaterial(ctx, { mode })   // 'strata' | 'basalt' | 'bone' | 'ruin' | 'salt'
export function createStrataLUT(seed, palette)      // 256 x 1 RGBA: rgb = layer colour, a = hardness
export const ROCK_GLSL                              // strataCoord + triplanar chunks, reusable by WP0 terrain
```
`MeshStandardMaterial` + `onBeforeCompile` (keeps fog, shadows, tone mapping); set `customProgramCacheKey`. Strata LUT: layers of random thickness 0.3 to 4 m over a 64 m period (mirrored repeat), hardness in alpha (thin layers hard 0.8 to 1, thick soft 0.2 to 0.5). Palettes: Kessamir `#8C3B24 #A9552F #C4733B #D49A5A
#B8683A #7A2E1E #E0B27A #5E2A1E`; Windcut `#B5613A #C98A55 #9A4A2C #D8A26C`; Ashen `#6B625A #8A7F73 #4A433E`
with cap `#2B2622`; Emberfall `#9E3A22 #C0562E #7C2A1A`. Detail textures (512 x 512, tileable, made here): `uDetailN` normal from ridged fbm + crack lines, `uNoise` 64 x 64 value noise (usable in the vertex shader).

```glsl
float strataCoord(vec3 p){                       // world space: bands undulate and dip about 2 degrees
  float warp = (texture(uNoise, p.xz*0.0035).r*2.0-1.0)*6.0 + (texture(uNoise, p.xz*0.05).g*2.0-1.0)*0.8;
  return (p.y + warp + 0.035*p.x + 0.02*p.z) / 64.0;
}
// VERTEX: ledges. Hard layers stand proud, soft layers recede; only on side faces.
float hard = texture(uStrata, vec2(strataCoord(wp.xyz), 0.5)).a;
float side = 1.0 - abs(wn.y);
wp.xyz += normalize(vec3(wn.x, 0.0, wn.z) + 1e-5) * (hard - 0.5) * uLedge * aSize * side;   // uLedge 0.035
// FRAGMENT
vec3 nGeo = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
vec3 N = normalize(mix(vWorldNormal, nGeo, 0.6));          // crisp facets without duplicating vertices
vec3 w = pow(abs(N), vec3(4.0)); w /= (w.x + w.y + w.z);   // triplanar weights
vec3 tx = texture(uDetailN, vWorldPos.zy*s).xyz*2.0-1.0;   // s = 0.35 per metre; repeat at 0.045 and
vec3 ty = texture(uDetailN, vWorldPos.xz*s).xyz*2.0-1.0;   // average the two scales to kill tiling
vec3 tz = texture(uDetailN, vWorldPos.xy*s).xyz*2.0-1.0;
tx = vec3(tx.xy + N.zy, abs(tx.z)*N.x); ty = vec3(ty.xy + N.xz, abs(ty.z)*N.y); tz = vec3(tz.xy + N.xy, abs(tz.z)*N.z);
N = normalize(tx.zyx*w.x + ty.xzy*w.y + tz.xyz*w.z);       // whiteout blend
vec3 albedo = texture(uStrata, vec2(strataCoord(vWorldPos), 0.5)).rgb;
albedo *= 0.92 + 0.08*sin(vWorldPos.y*38.0 + 6.0*texture(uNoise, vWorldPos.xz*0.2).r) * side;  // lamination
float varnish = smoothstep(0.55, 0.80, texture(uNoise, vec2((vWorldPos.x+vWorldPos.z)*0.6, vWorldPos.y*0.04)).r) * side;
albedo = mix(albedo, albedo*vec3(0.35,0.30,0.28), varnish*0.45);                               // dark run-off streaks
float hAbove = vWorldPos.y - vBaseY;                        // vBaseY = terrain height at the instance origin
float sand = smoothstep(0.62, 0.86, N.y + 0.25*detailH - 0.10) * uSandiness
           + smoothstep(0.9, 0.0, hAbove) * 0.7 * step(0.2, N.y);   // drift banked against the foot
albedo = mix(albedo, uSandColor, clamp(sand, 0.0, 1.0));
float ao = mix(0.45, 1.0, smoothstep(0.0, 0.18*vHeight, hAbove));    // baked-looking base occlusion
diffuseColor.rgb = albedo * ao;  roughness = mix(0.88 - 0.10*varnish, 0.95, sand);
```
`uSandColor` follows the regional sand tone (`world.sandColorAt?.(x,z)` else a per-region constant: Vael `#D2A66A`, Kessamir `#C9955E`, Saltglass `#E6DFCF`, Ribs `#CDB083`, Ashen `#A99477`, Narrows `#C98F5C`, Tharn `#B99A68`, Emberfall `#B8623A`), eased at 0.5/s. Modes: `bone` (no strata; albedo `#D8CCB0`, bleached `#EDE6D2` on up faces, `#9C8A6A` in pits, grain noise stretched 12:1 along the tube axis, cellular pitting); `ruin` (`#CDBB98`, course joints every 0.55 m as dark 1 cm lines); `salt` (`#EDE8DC`, roughness 0.5). Contact shadow: one multiply-blended soft blob (same blend as 2.2) under every rock larger than 1 m, radius 1.3 x the rock, darkest 0.55 at centre, so rocks sit *in* the terrain rather than on it. High and Ultra: reuse the ledge vertex chunk in `customDepthMaterial` so shadows match.

### 3.3 Chunks and determinism

- Scatter grid of 256 m cells, independent of terrain chunks. `generateChunk(world, cx, cz)` is pure and returns a `Float32Array` of records `(type, variant, x, y, z, yaw, tiltX, tiltZ, scale, priority)`.
- Candidates: per layer a jittered grid (cell = `1/sqrt(maxDensity)`), one candidate per cell from the layer RNG; accept when `rand < density(x,z)`. Density = sum over regions of `weight * table value`, so region borders blend. Nothing depends on visit order, time, or quality.
- Quality only filters: keep a record when `priority < BUDGET.density`. Records with a collider (size 1.2 m or more) have priority 0, so collision and layout are identical on every preset (Low is a strict subset of Ultra).
- Streaming: ring of `BUDGET.scatterRing` chunks around the camera; generate one chunk per frame within a 1.0 ms slice; rebuild instance buffers only when the chunk set or a chunk LOD changes.
- LOD per chunk by distance to chunk centre: LOD0 under 180 m, LOD1 under 520 m, LOD2 beyond.
- One `InstancedMesh` per archetype x LOD with a fixed capacity, `frustumCulled = false`, `count` = used. LOD0 and LOD1 cast shadows. Attributes `aSize`, `aBaseY`, `aHeight` per instance.
- **Landmarks** (buttes, arches, skeletons, ruins, wrecks, palms groves, cairn lines, bloom fields, salt features) are placed for the whole chart at init on a 1024 m grid, time-sliced, into `ctx.systems.scatter.landmarks = [{type, x, z, r, yaw, seed}]`. They render to 6 km (LOD1 past 600 m) and the map reads this list for symbols.
- Exclusions: 30 m around First Camp (0, 0), 22 m around beacon sites, bloom field discs, water.

### 3.4 Placement rules (densities per hectare unless noted; `ny` = `normalAt().y`)

| Region | Boulders | Scree | Buttes / arches (per km2) | Rule details |
|---|---|---|---|---|
| Vael Erg | 0.02, only where `rockDistance < 80` | 0 | 0 / 0 | Dunes stay clean. Cairns on crests |
| Kessamir Reach | 3.0 on rock, 1.0 on sand within 60 m | 60 in talus zones | 2.5 / 0.3 | Strata palette |
| Saltglass Pan | 0.05 | 0 | 0 / 0 | Salt features (4.6) |
| The Ribs | 0.3 | bone fragments 1.5 (`bone` mode slabs) | 0 / 0 | Skeletons (4.1) |
| Ashen Stair | 2.0 angular blocks (`basalt` on top steps) | 80 below each riser | 1.2 / 0 | Columnar variants |
| Windcut Narrows | 1.5 where `rockDistance < 25` (fallen blocks on canyon floors) | 40 | 0 / 0.6 | Arches only where rock lies within 30 m on both sides |
| Tharn Hollow | 0.6 | 5 | 0 / 0 | Oasis (4.5) |
| Emberfall Shelf | 0.1 | 0 | 0.2 / 0 | Lone towers, red palette |

- Boulder: `ny > 0.80`; sink 20 to 45% of height on sand, 5 to 15% on rock; tilt up to 12 degrees; half align to the terrain normal. Size distribution `0.6 * pow(8.3, u*u*u)` (many small, few large).
- Talus zone (scree): terrain rises more than 8 m within 15 m uphill (two `heightAt` samples along the gradient) and `0.55 < ny < 0.90`. Scree size shrinks down-slope.
- Butte: `surfaceAt === 'rock'`, `ny > 0.93`, and four samples 60 m out are all rock; one candidate per 128 m cell; spacing 90 m minimum.

### 3.5 Colliders

Each large record registers circles `(x, z, r)` in a uniform grid hash (32 m cells): boulders r = 0.8 x half-width, butte r = cliff radius, arch = one per leg, rib feet r 3, columns r 0.5, pedestals r 1.6, palms r 0.3. `scatter.update` (runs before `player`) in mode `foot`: for circles overlapping the player (radius 0.35), move `state.player.position` out along the separation axis and remove the inward component of `state.player.velocity`. Maximum penetration is one frame of travel (0.15 m at sprint). Export `obstaclesNear(x, z, r, out)` on the system for WP1.

---

## 4. Regional set dressing (`scatter.js`, landmark layer; one small builder function per kind)

### 4.1 The Ribs
- 4 skeletons, at least 900 m apart, each a spine line 260 to 420 m long with a random azimuth, laid where the Ribs weight is over 0.6 and the ground is sand.
- 9 to 13 rib pairs along the spine, 28 to 40 m apart. Each rib is a tube swept on a curve that rises from the sand 45 to 65 m either side of the spine, leans inward and stops short: tips leave a 10 to 25 m gap overhead. Height 38 to 72 m, tallest mid-spine (`sin` envelope). Section ellipse 3.2 x 2.0 m at the foot to 0.8 m at the tip, 28 path x 10 radial segments. Feet start 6 m below the surface.
- 25% of ribs are broken: truncated at 40 to 70% of length with a jagged cap (6 displaced end vertices); the fallen piece lies nearby half buried. 15% lean 8 to 15 degrees.
- Vertebrae: lumpy masses (chiselled boulders 7 to 9 m, `bone` mode, 70% buried) every 14 m on the spine.
- The 90 to 130 m wide nave between the feet is deliberately clear so a Waker can be ridden down it.
- Merge each skeleton into one geometry (4 draw calls). Material `bone`. Cast shadows always: the long curved shadows across the dunes are the look of this region.

### 4.2 Ruins (5 sites, deterministic, each within 300 m of a region border, flat ground, `ny > 0.95`)
Instanced pieces, `ruin` mode: column drum (lathe, 0.9 m diameter, 0.55 tall, slight barrel, chipped rim by vertex noise), three-ring banded capital, block 1.1 x 0.55 x 0.55, voussoir wedge. A site is 6 to 14 columns on a 4.2 m grid with 40% missing; standing heights 3 to 8 drums; 2 or 3 pier-and-arch spans with half the arch fallen; wall stubs; drums and blocks scattered downwind up to 12 m, 30 to 70% buried. Windward faces: `uSandiness` 1.4 and vertices pulled in 3% (abrasion).

### 4.3 Cairns
5 to 9 flat stones (slab archetype, descending size, each rotated and offset up to 15% of its width), 1.2 to 2.0 m tall, on dune crests or rock. A faded crimson rag (`#7C2A24`, one 0.5 x 0.08 m quad, 6 segments, vertex-shader flutter driven by `wind`) tied under the top stone. Placement: a line of cairns every 350 m (+/- 60) from First Camp toward the first known beacon, and a ring of three 120 m out from every beacon. They are the on-foot wayfinding.

### 4.4 Caravan wrecks (6 sites, sand regions, at least 500 m from rock)
Original sand-sledge design: two upturned curved runners 7 m long (swept tube r 0.07), 5 cross slats, 4 bent-wood hoops 2.2 m high over the bed, tattered canvas strips on two hoops (static curved quads with alpha-torn edges, light flutter), 2 to 5 clay jars (lathe, some broken) and a crate. Wood `#6E5A44` bleached to `#A8977B` on up faces. Tilted 10 to 25 degrees, 40 to 60% buried; 1 to 3 sledges in a line.

### 4.5 Tharn Hollow oasis
- Water extent: at init sample `surfaceAt` on a 16 m grid over cells where the Tharn weight is over 0.3. Level = `world.waterLevel ??` (maximum `heightAt` over water cells). Bake a 128 x 128 depth texture `depth = level - heightAt` over the water bounding box plus a 40 m margin.
- Water mesh: one flat quad over that box at `y = level`. No reflection pass, no depth read:

```glsl
float depth = texture(uDepth, vUv).r;                 // metres, baked
if (depth < 0.0) discard;
vec2 p = vWorldPos.xz;                                 // two ripple layers, sheltered water: small amplitude
vec3 n = normalize(vec3(0.0,1.0,0.0) + (uRipple) * (
   (texture(uRippleN, p*0.11 + uWind*uTime*0.020).xzy*2.0-1.0) +
   (texture(uRippleN, p*0.37 - uWind.yx*uTime*0.035).xzy*2.0-1.0)*0.5));   // uRipple = 0.03 + 0.10*wind.strength
vec3 V = normalize(cameraPosition - vWorldPos), R = reflect(-V, n);
float F = 0.02 + 0.98*pow(1.0 - max(dot(n,V),0.0), 5.0);
vec3 sky = mix(uHorizonColor, uZenithColor, pow(max(R.y,0.0), 0.45));      // horizon = fogColor
vec3 body = mix(vec3(0.231,0.290,0.227) /*#3B4A3A shallows*/, vec3(0.055,0.102,0.094) /*#0E1A18 deep*/, 1.0-exp(-depth*1.6));
vec3 col = mix(body*uSunLum, sky, F) + uSunColor*pow(max(dot(R,uSunDir),0.0), 600.0)*4.0;
float edge = smoothstep(0.0, 0.06, depth);             // soft shoreline, alpha blend only in the first 6 cm
```
- Damp shore: a ring mesh conformed to the terrain where height above the level is 0 to 0.5 m, multiply blend, factor `mix(0.58, 1.0, h/0.5)` with a noisy edge. Wet sand is darker; this band is what makes the water read as real.
- Palms: 3 variants, 7 to 12 m. Trunk: tube swept on a gentle S-curve, 10 x 24 segments, ring scars every 0.25 m as real ridges, base flare 1.4 x. Crown: 14 to 20 fronds, each a 6-segment strip bent on an arc (new fronds up, old fronds drooping below horizontal, 3 dead ones hanging), V cross-section (2 quads wide), alpha-tested leaflet texture (256 x 64 canvas: rachis plus 34 leaflet pairs). Colours: leaflets `#5F7038` to tips `#9A9450`, dead `#9C8454`, trunk `#6B5946`. Vertex sway: frond tip amplitude `0.15 + 0.5*wind.strength` m at 0.6 Hz with per-frond phase. 40 to 70 palms in clumps of 3 to 7 within 25 m of the shore; about 700 triangles each.
- Reeds: instanced crossed blades in clusters of 20 to 40, height 1.2 to 2.2 m, where depth is -0.3 to 0.25 m; `#6F7A3E` to tips `#B5A25A`, brown seed heads on 30%. Same sway.

### 4.6 Saltglass Pan
The polygon crack floor is WP0's terrain material. WP2 adds, in patches chosen by noise (40% coverage): pressure-ridge plates (slab archetype, `salt` mode, 1 to 3 m, tilted 10 to 30 degrees in pairs leaning on each other, 4 per hectare), crystal clusters (5 to 9 small boxes 5 to 20 cm, roughness 0.15, strong sun glint, 12 per hectare, culled past 120 m), and 8 brine pools (water shader on 3 to 10 m discs with a white crusted rim ring, only where local relief is under 0.15 m).

### 4.7 First Camp (authored, fixed offsets from (0, 0), built in `scatter.js`)
A lean-to shade cloth (pale `#CFC2A6`, 3 x 2.2 m, on two poles, gentle vertex flutter), a ring of 9 fire stones with a dark ash disc, two clay jars, a rolled blanket. All within 8 m; no colliders over 0.5 m.

---

## 5. Beacon Spires: `src/world/beacons.js`

### 5.1 Sites (`export function computeBeaconSites(world)`, pure, deterministic)

Region to beacon: Kessamir = Quiet Tooth, Saltglass = Salt Bell, Ribs = Rib Lantern, Ashen = Ash Choir, Narrows = Narrow Voice, Tharn = Low Hum, Emberfall = Ember Reed (ids `quiet-tooth`, `salt-bell`, `rib-lantern`, `ash-choir`, `narrow-voice`, `low-hum`, `ember-reed`). The Vael Erg (home) has none. For each region in that fixed order: candidates on a 120 m lattice with `|x|,|z| <= 5200`; reject if region weight < 0.6, distance to camp < 1800, distance to any chosen site < 2000, water within 40 m, or `ny < 0.94`. Score = `weight - 0.15*|dist - 3600|/3600 + 0.1*clamp((h - mean of 8 samples at 150 m)/20, -1, 1) + 0.3*(surface === 'rock') + 0.05*hash`. Highest score wins (ties: lowest lattice index). If a region has no candidate, relax weight to 0.4, then spacing to 1400.

### 5.2 Design (original: a three-sided twisted monolith with a bracketed ring)

- **Pavement** (fallback plinth): disc radius 12 m, 48 x 6, conformed to `heightAt`, +0.05 m at centre to -0.30 m at the rim (buried, ragged edge through the sand mask), `ruin` mode with radial joints.
- **Pedestal**: three-sided block, 3.2 m across, 1.1 m high, chamfered, two shallow steps.
- **Monolith**: 34 m tall, triangular plan with 0.25 m rounded arrises, 2.6 m across at the base to 1.4 m at the top, twisting 25 degrees over its height, 3 x 8 radial by 40 rings. Dark stone `#3A3530`, roughness 0.7, the lower 6 m sand-scoured paler (`#6B6158`). Incised groove every 2.2 m. Each face has a vertical channel 0.18 m wide: the **seam**, an emissive mask.
- **Ring**: torus major radius 4.2 m, minor 0.32 m, 48 x 12, at 24 m height, held by three thin brackets (r 0.06). Verdigris bronze `#5C6B58` over `#7A6A3C`, metalness 0.9, roughness 0.55.

| | Unlit | Lit |
|---|---|---|
| Ring | Tilted 12 degrees, still | Level, rotating 0.15 rad/s |
| Seams | Emissive `#3FE0C0` x 0.05, slow 0.2 Hz pulse | `#D8FFF4` x 3.0, upward-scrolling shimmer |
| Beam | None | 900 m column (5.3) |
| Light | None | One `PointLight` (`#9FF5E0`, range 60 m) on the nearest lit spire only |

### 5.3 Beam (must read from 6 km and through haze)

One instanced quad per lit spire, billboarded about Y, additive, `depthTest` on, `depthWrite` off, `fog: false`.

```glsl
float dist = length(cameraPosition.xz - base.xz);
float px = dist * 2.0 * uTanHalfFov / uViewportH;            // metres per pixel at that distance
float halfW = max(mix(2.5, 7.0, uv.y), 1.5 * px);            // never thinner than 3 px
// position = base + up*(uv.y*900.0*uGrow) + rightBillboard*(uv.x*2.0-1.0)*halfW
gl_Position.z = min(gl_Position.z, gl_Position.w * 0.9999);  // survive the far plane
// fragment
float core = exp(-pow(abs(uv.x*2.0-1.0)*2.2, 2.0));
float shimmer = 0.85 + 0.15*texture(uNoise, vec2(uv.x*0.5, uv.y*6.0 - uTime*0.4)).r;
float fadeTop = 1.0 - smoothstep(0.75, 1.0, uv.y);
float haze = mix(1.0, 0.35, 1.0 - exp(-dist/6000.0)) * (1.0 - 0.85*uStorm);
vec3 col = mix(vec3(0.247,0.878,0.753) /*#3FE0C0*/, vec3(0.847,1.0,0.957) /*#D8FFF4*/, core) * core * shimmer * fadeTop * haze * 4.0 * uPulse;
```
Day visibility: intensity 4.0 is above the bloom threshold; at night multiply by 0.6 to avoid blow-out.

### 5.4 Interaction and events

- `beacon:near {id}` once when the player comes within 60 m (re-arms beyond 80 m).
- Within 4.5 m of the pedestal centre, mode `foot`, beacon unlit: `ui:prompt {id:'beacon', key:'E', text:'Hold E: wake the spire'}`; `ui:prompt:clear {id:'beacon'}` on leaving.
- Hold E: `p += dt/2.5`; released: `p -= dt*1.5/2.5` (floor 0). Emit `beacon:wake:progress {id, p}` on every change. Visual feedback while holding: seam fills bottom to top to height `p`, ring trembles 2 mm.
- At `p >= 1`: set `b.lit = true`, `b.known = true`, `state.objectives.litCount++`, emit `beacon:lit {id, litCount, total: 7}`.
- **Visuals are derived from state**, not from the hold: each frame, any beacon with `lit` true and no ignition played runs it (so `debug.lightAll()` and save restore work). Ignition: 0 to 1.2 s seam floods to full; 0.4 to 1.6 s ring levels and spins up; 1.2 to 2.7 s `uGrow` 0 to 1 (ease-out) and `uPulse` 2.5 decaying to 1; at 1.2 s a ground dust ring (if `ctx.systems.particles.burst` exists). Restored beacons skip straight to the lit state.

## 6. Glassbloom: `src/world/glassbloom.js`

- Look (original): low thickets of thin curled glass petals that the sand has grown, 0.3 to 1.2 m high. Each bloom is 5 to 9 petals at golden-angle spacing (137.5 degrees), petal = curved sheet 3 x 4 quads, cupped, tips curled out. One instanced petal geometry plus one instanced amber core (small ellipsoid).
- Material is opaque fake glass (no sorting problems): `col = mix(uSandColor*0.55*tint, skyReflect, F) + sunGlint + glow`, `F = 0.04 + 0.96*pow(1 - N.V, 5)`, `tint = #8FD9C4`, `sunGlint = sunColor*pow(R.L, 300)*6`, `glow = #FFC66B * coreMask * (0.15 + 0.85*night) * charge`. DoubleSide, roughness irrelevant.
- 14 fields in the chart, landmark layer: sand, `ny > 0.96` (interdune flats), `rockDistance > 150`, 1,000 m or more apart, at least 800 m from camp; regions Vael (6), Emberfall (3), Ribs (2), Narrows (2), Tharn (1). Radius 35 to 60 m, `BUDGET.blooms` blooms per field, denser at the centre.
- Pickup: mode `riding`, `state.worm.position` within field radius + 6 m, `charge >= 1`: emit `bloom:collect {amount: 40}` once, set `charge = 0`. Blooms within 9 m of the Waker's path shatter: scale to 0 over 0.15 s with a shard burst. Regrow: `charge` rises to 1 over 180 s; blooms scale back with an ease-out in the last 30 s. `glassbloom.js` only emits; `ride.js` (WP1) applies the vigor.
- On foot nothing is collected; petals within 1 m bend away 10 degrees (vertex shader, player position uniform).

## 7. Storms: `src/world/weather.js`

### 7.1 Scheduler (pure: `export function createStormSchedule(rng)` returning `{ update(dt, playing), storm, phase, trigger(duration) }`)
- First storm no earlier than 480 s of play. After a storm ends, next start in `360 + 240*rng()` s. Duration `60 + 30*rng()` s. The clock only runs in modes `foot`, `mounting`, `riding`.
- Envelope: 12 s ramp in, hold, 15 s ramp out, `smootherstep`. `ctx.world.storm` = envelope value.
- Warning: for 20 s before the ramp, `wind.strength` eases to 1 and haze thickens 15%.
- `storm:start` when the ramp begins, `storm:end` when the value returns to 0. Expose `triggerStorm(duration = 75)` on the returned world/weather object and listen for a `debug:storm` event (for `debug.storm()`).
- For 180 s after `game:complete` no storm starts.

### 7.2 Visibility and particles
- Fog: if `scene.fog` is `FogExp2`, `density = mix(base, 1.978/120, storm)` (2% transmittance at 120 m); if `Fog`, `far = mix(base, 120, storm)`. Also publish `ctx.world.stormFog = { density, color }` for a custom WP0 fog. Colour: lerp `fogColor` toward `#B98A55` scaled by sun luminance (night `#2A2622`).
- Streaks: one instanced quad mesh, `BUDGET.streaks` instances, toroidally wrapped in a 40 x 20 x 40 m box around the camera, all in the vertex shader: `pos = mod(aSeed*box + uWindVel*uTime*aSpeed - cameraPosition, box) - 0.5*box + cameraPosition`. Each quad is stretched along the screen-projected wind velocity: length 0.6 to 2.2 m, width 1.5 to 4 cm, colour `#D9B27C` x sun colour, alpha `0.25*storm`, fade within 1.5 m of the camera and at the box faces. `uWindVel = wind.dir*26 + (0, -1.5, 0)`; 70% of streaks live in the lowest 4 m (saltation layer).
- Volume: 40 soft billboards 6 to 12 m across drifting with the wind inside 60 m, alpha 0.08 each, lit by sun colour. Without these the storm looks like rain; with them it has depth.
- High and Ultra: a storm wall during the warning: a 2 km wide, 400 m tall curved billboard strip 1.5 km upwind, noise-eroded top edge, `#8A6A45`, approaching at 75 m/s.

### 7.3 Grade and push
- Grade: a `div` inserted directly after the canvas, `position: fixed; inset: 0; pointer-events: none; background: #B58A56; mix-blend-mode: color; opacity: 0.75*storm`. The `color` blend keeps the frame's luminance and replaces hue and saturation: a warm monochrome grade with no post pass. `z-index` one above the canvas, below the HUD. Skip when `ctx.systems.post?.setGrade` exists and call that instead.
- Push (mode `foot` only): displace position, do not touch velocity (works with any controller): `position += wind.dir * 1.6 * storm * gust * shelter * dt`, `gust = 1 + 0.4*sin(t*0.9) + 0.25*noise(t*2.3)`. Shelter: if the ground 6 m upwind is rock and at least 1.5 m higher than the player, `shelter = 0.2`. Net effect: 5 m/s walk becomes about 3.4 into the wind and 6.6 with it.

## 8. Objectives: `src/game/objectives.js`

### 8.1 Knowledge rules (pure: `initialKnown(sites)`, `revealAfterLit(beacons, litIndex)`)
- On `game:start` with no save: fill `state.objectives.beacons` from the sites (`known: false, lit: false`); the beacon nearest to (0, 0) becomes `known`.
- On `beacon:lit`: the two nearest still-unknown beacons (distance from the one just lit; ties by index) become `known`; emit `ui:toast {text: 'Two more spires are marked on your chart.'}` (singular or none as fits). With 1 + 2 per lighting, all seven are known after the third.
- Sight rule: an unknown beacon within 500 m of the player becomes `known` (toast: its name).
- `litCount` is always recomputed from the array (never trusted), then `ui:toast {text: 'Beacons n / 7'}` is left to the HUD.
- `region:enter {id, name}`: if no file under `src/world/` emits it, objectives does: dominant region (largest weight) changed and held for 2 s.
- `serialize()` returns `{ lit: [ids], known: [ids], complete }`; `restore(obj)` applies it. Emit nothing on restore.

### 8.2 Finale (when `litCount === 7`, once; `state.objectives.complete = true`)

| Time | Event |
|---|---|
| 0.0 s | Last ignition plays (5.4). Weather: force the storm envelope to ramp out; lock storms 180 s |
| 3.0 s | Emit `game:complete`. Toast: 'All seven are singing.' |
| 3.0 to 7.2 s | Chorus: each beam in pitch order gets `uPulse = 2.2` for 1.2 s, 0.6 s apart |
| 7.5 s | All beams: width x 2.5 and `uPulse` 1.8 for 20 s, then ease to width x 1.5, `uPulse` 1.2 permanently; ring speed x 3 for 20 s |
| 7.5 s | A bright band travels up every beam (0 to 900 m in 3 s), repeating every 6 s for 30 s |
| 8.0 s | Every glassbloom field sets `charge = 1` and flares (`glow` x 3 for 10 s) |
| 40 s | Toast: 'The sands are awake. Ride on.' Free roam continues; beams stay lit |

Control is never taken from the player; WP1 and WP3 may add their own response to `game:complete`.

---

## 9. Map: `src/ui/map.js` and minimap: `src/ui/minimap.js`

### 9.1 Build pipeline (never blocks: time-sliced, 6 ms per frame in `title`, 2 ms otherwise; progress 0..1)

| Step | Data | Cost |
|---|---|---|
| 1 Heights | `H = Float32Array(513*513)`, node spacing 23.44 m over +/- 6000 | 263,169 `heightAt` |
| 2 Classes | `R = Uint8Array(257*257)` dominant region; `S = Uint8Array(257*257)` surface (0 sand, 1 rock, 2 salt, 3 water) | 66,049 each |
| 3 Derivatives | per node `gx, gz` (central difference / 46.88) and Laplacian `L` | arithmetic |
| 4 Shade | 1024 x 1024 `ImageData` (11.72 m per pixel; 2048 on High and Ultra), 32 rows per slice | arithmetic |
| 5 Ink | lettering, symbols, rose, scale, border on the 1216 x 1216 sheet (96 px margin) | one frame |

If the map is opened early, draw what exists and stamp 'Surveying... 62%' in the cartouche.

### 9.2 Per-pixel shading (bilinear-sample `H, gx, gz, L`; perturb the sample position by a 2-octave noise of +/- 1.2 px for a hand-drawn wobble)

```js
const Z = 2.0;                                           // vertical exaggeration
let nx = -Z*gx, ny = 1, nz = -Z*gz; const il = 1/Math.hypot(nx, ny, nz); nx*=il; ny*=il; nz*=il;
const shade = 0.7*(nx*-0.5 + ny*0.7071 + nz*-0.5)        // light from the north-west, 45 degrees up
            + 0.3*(ny*0.866 + nz*-0.5);                  // fill from the north, 60 degrees up
const v = (shade - 0.7548) * 1.6;                        // 0.7548 = value on flat ground
// paper #E9DCC0; region wash; then relief
rgb = mix(paper, WASH[region], washAlpha);               // washes blend across 3 px at borders
rgb = v < 0 ? mix(rgb, rgb*INK /*#5B4028*/, Math.min(1,-v)*0.60) : mix(rgb, HILITE /*#FBF3DF*/, Math.min(1,v)*0.50);
// contours: interval I = 20 m, index every 100 m
const slope = Math.hypot(gx, gz), mpp = 12000/1024;
const cdist = (I) => { const t = h/I; return Math.abs(t - Math.round(t))*I / Math.max(slope*mpp, 1e-4); };  // pixels
const minor = (1 - smoothstep(0.6, 1.4, cdist(20)))  * 0.22 * step(0.02, slope);
const major = (1 - smoothstep(0.9, 1.9, cdist(100))) * 0.45 * step(0.02, slope);
rgb = mix(rgb, CONTOUR /*#6B4A2E*/, Math.max(minor, major));
// dune crests: sharp negative curvature gets a thin ink line (reads as pen-drawn ridges)
rgb = mix(rgb, INK, smoothstep(0.010, 0.022, -L) * 0.30 * (surface === SAND));
```
- Washes (alpha): Vael `#E3C690` 0.16, Kessamir `#C9A27E` 0.18, Saltglass `#F2EEE2` 0.30, Ribs `#D9CDB0` 0.14, Ashen `#A89C90` 0.20, Narrows `#C9946A` 0.18, Tharn `#A9B48C` 0.18, Emberfall `#D08A5E` 0.20.
- Rock: replace smooth shade above `slope > 0.35` with hachures: 5 px strokes along the fall line, one per 6 x 6 px cell (jittered), `INK` alpha 0.5. Salt: sparse stipple (1 dot per 40 px2, alpha 0.25). Water: flat `#4E6A66` with 3 concentric shoreline lines 2 px apart inside the edge.
- Paper: fibre noise multiply +/- 4% (fbm stretched 6:1 at two angles), 300 flecks (`#8A7350`, alpha 0.2), 5 soft stains (radius 80 to 200 px, `#C9B78F`, alpha 0.12), fold creases at one third and two thirds both ways (1 px dark line alpha 0.10 beside a 1 px light line), edge burn toward `#8A6A44` reaching 25% at the sheet edge.

### 9.3 Ink layer (canvas 2D, drawn once onto the sheet)

- Lettering font stack: `var(--font-serif, "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif)`. Hand-lettered effect: place glyphs one at a time along a circular arc; per-glyph seeded jitter (rotation +/- 1.5 degrees, baseline +/- 0.6 px, size +/- 2%); draw twice: `#3E2A18` alpha 0.85, then offset 0.4 px alpha 0.25 (ink bleed).
- Region names (exactly as PLAN 3.5): position = centroid of the cells where that region is dominant (from `R`); arc direction = principal axis of those cells (2 x 2 covariance), sagitta 6% of the name's length; small caps, tracking 0.28 em, 22 to 34 px scaled by `sqrt(area)`. Names stay legible over fog at 70%.
- Symbols from `scatter.landmarks`, pen style, 10 to 14 px: ribs = three nested arcs; ruin = two broken columns; wreck = curved runner; cairn = three stacked dashes; bloom field = three-petal glyph; palms = small frond tuft. First Camp: a ring of five dots around a small triangle, labelled in italic 13 px.
- Compass rose (original): bottom-left, radius 58 px; eight slim points, alternate points hatched; the north point is replaced by a curved horn silhouette; the centre is an open ring (the spire ring motif); letters N, E, S, W.
- Scale bar: bottom-right, 2 km = 170.7 px in four alternating segments, ticks at 0, 1, 2 km, label 'kilometres'.
- Border: outer rule 2 px, 6 px gap, band of alternating 8 px dashes, inner rule 1 px; kilometre ticks on the inner rule every 85.3 px; each corner carries seven small rings in an arc (one per spire).
- Cartouche, top-right, plain double-ruled box: 'A CHART OF THE VAEL ERG AND ITS MARCHES', 15 px, tracking 0.2 em.

### 9.4 Markers (drawn every frame in screen space, constant size)

| Marker | Glyph | Colour |
|---|---|---|
| Player | Arrow 14 px, rotated to yaw, 1 px paper outline | `#9E1F22` (the sash) |
| Waker (when `worm.present`) | Chevron with a two-wave wake behind, rotated to heading | `#1F8F84` |
| Beacon, known and unlit | Hollow ring r 7, 2 px, with name in italic 12 px | `#3E2A18` |
| Beacon, lit | Filled disc r 7 plus 8 short rays | `#1F8F84`, ring `#3E2A18` |
| Beacon, unknown | Not drawn | - |

### 9.5 Fog of war

- `state.fog = { w: 256, h: 256, data: Uint8Array(65536), rev }`; one cell is 46.875 m. 0 unseen, 255 seen.
- Reveal (pure `revealFog(data, x, z, radius)` returning whether anything changed): when the player has moved 20 m since the last stamp, for cells in the bounding box `value = max(value, 255*clamp((radius - d)/93.75, 0, 1))`. Radius 350 m on foot, 700 m when mode is `riding`; a 200 m disc around First Camp is seen from the start.
- Draw: (1) the sheet; (2) veil: paper colour `#DCCDAC` with alpha `(1 - v/255)*0.86`, from a 256 x 256 canvas scaled up with smoothing, so a ghost of the relief (14%) shows through unvisited ground; (3) hatch: diagonal ink lines, 6 px pitch, alpha 0.10, masked by the same canvas (`destination-in`); (4) region names again at 70%; (5) markers. Landmark symbols sit under the veil, so they are found by exploring.
- Rebuild the fog canvas only when `rev` changes.

### 9.6 Persistence (pure `encodeFog(data)`, `decodeFog(str)` exported for `save.js`)

Threshold to bits (`value >= 128`), row-major run lengths alternating and starting with an unseen run, each run as LEB128 (7 bits per byte, high bit continues), then `'F1.' + base64(bytes)`. Typical size under 2 KB. Decode: reject unless the prefix matches and runs sum to 65,536 (return an empty mask); set seen cells to 255 and apply one 3 x 3 box blur to restore soft edges. Map also listens for a full-reset (`settings` reset progress) and clears.

### 9.7 Map view and minimap

- Map view: a full-screen 2D canvas (device-pixel-ratio aware, capped at 2). `KeyM` toggles: remember the previous mode, set `state.mode = 'map'`, `document.exitPointerLock()`; `KeyM` or `Escape` restores. Opens centred on the player with a 0.25 s ease.
- Zoom 1x (chart fits 90% of the shorter screen side) to 6x; wheel zooms about the cursor by 1.15 per notch; drag or WASD/arrows pan (600 px/s); `KeyC` recentres; pan is clamped so the sheet centre stays on screen. Use `imageSmoothingQuality = 'high'`.
- Minimap (`createMinimap(ctx, mapCore)`, created by the map system): 176 px circle top-right (inside `#minimap-slot` if the HUD provides one, else fixed 16 px from the corner), inline styles only, brass rim (`#8A6B32` 3 px, inner shadow). Same sheet and fog canvases. **Rotates with the camera yaw** (view direction up); an 'N' tick rides the rim. Scale 4 m per px on foot, 9 m per px riding, eased over 1 s. Redraw at 20 Hz. Hidden when setting `minimap` is false; `Tab` toggles that setting (`preventDefault`).

---

## 10. Unit tests (Vitest, `tests/wp2-*.test.js`; use a small analytic mock `world`, plus the real heightfield when it exports)

| File | Assertions |
|---|---|
| `wp2-gait.test.js` | `stepLength(5) ≈ 1.6`, `stepLength(9) ≈ 2.44`, clamps; phase advances exactly 2π per two step lengths travelled |
| `wp2-cloth.test.js` | After 2 s in still air every structural constraint is within 3% of rest; no NaN after a 1,000 m anchor jump; no particle beyond 1.06 x its LRA length in 32 m/s wind; sash mean direction within 25 degrees of downwind at 30 m/s; particles never below the ground plane |
| `wp2-scatter.test.js` | `generateChunk` is identical across two calls and across call orders; Low set is a subset of Ultra; collider records identical on all presets; nothing inside exclusion discs; buttes only on rock; boulders only where `ny > 0.80` |
| `wp2-beacons.test.js` | 7 sites, unique ids, one per non-home region, all 1,800 m or more from camp and 2,000 m apart (or the documented relaxed values), inside +/- 5200; deterministic for a seed; different for another seed |
| `wp2-objectives.test.js` | Exactly one known at start (the nearest); lighting reveals the two nearest unknown; all known after 3; `litCount` recomputed; finale fires once at 7; serialize and restore round-trip |
| `wp2-fog.test.js` | Reveal marks a disc of the right radius (cell count within 5% of πr²) and is monotonic; `decodeFog(encodeFog(x))` equals thresholded `x` for empty, full and random-blob masks; malformed strings give an empty mask; encoded size of a 20-stamp trail under 2,048 characters |
| `wp2-map.test.js` | Hill-shade on flat ground gives `v = 0`; a north-west facing slope is lighter than a south-east one; contour alpha peaks on multiples of 20 m and is 0 on flat ground; world to sheet mapping puts (0, 0) at the centre and -Z at the top |
| `wp2-storm.test.js` | First storm at or after 480 s; gaps within 360 to 600 s; durations 60 to 90 s; envelope is continuous, in 0..1, and `storm:start`/`storm:end` fire once each per storm; clock frozen when not playing |
| `wp2-footprints.test.js` | Ring buffer overwrites the oldest; fade is 1 before 40 s and 0 at 60 s; no print on rock |

## 11. Acceptance checklist (reviewer, via `?debug=1`)

- [ ] Caller from behind at 6 m: reads as `docs/specs/character-direction.md` describes (lean traveller in dark practical leathers, long weathered cloak moving, sash, bone horn across the back), and none of that file's excluded items.
- [ ] Photo mode close-up: thread weave visible and the same pitch on mantle, sleeves and hem; hem and cuffs sand-stained.
- [ ] Walk and sprint: feet do not slide; the hem is pushed by the knees and opens at the front slit; the sash trails behind and flutters faster when sprinting; nothing passes through the legs or the ground.
- [ ] `debug.mount()` then surge: sash and hem stream back without stretching past about 5% or exploding; `debug.teleport` causes no cloth spike.
- [ ] Horn: the horn leaves the pack and reaches the mouth; returns on cancel.
- [ ] Footprints: alternating left and right, sun-side wall lighter than the far wall, gone by 60 s, none on rock.
- [ ] Kessamir: bands are horizontal, continuous from one tower to the next and onto boulders; ledges line up with band colours; sand lies on ledges and is banked at every base; no rock looks placed on top of the sand.
- [ ] Reloading the page gives the same rock at the same place; switching quality never moves a large rock.
- [ ] The Ribs are visible from 3 km and a Waker can be ridden down the nave. Ruins, cairn lines, wrecks, salt plates and the oasis (dark water, damp shore band, swaying palms and reeds) are all present.
- [ ] Unlit spire: tilted still ring, faint seam. Hold E for 2.5 s: seam fills, ring levels and turns, beam rises. From 5 km the beam is still at least 3 px wide and brighter than the sky. `debug.lightAll()` lights all seven and the finale runs once.
- [ ] Glassbloom: glints in sun, glows at night; riding through emits `bloom:collect {amount: 40}` once and the field shatters and regrows.
- [ ] `debug.storm()`: visibility about 120 m, streaks along the wind, warm monochrome frame, the player drifts downwind and is sheltered behind rock; `storm:start` and `storm:end` each fire once.
- [ ] Map: ready within 5 s of load without a frame over 20 ms; relief matches the terrain walked; all eight region names spelled as in PLAN 3.5; rose, scale bar, border, cartouche present; unvisited ground veiled and hatched; reveal 350 m on foot and 700 m riding; known beacons hollow, lit filled, unknown absent; pan and zoom work; minimap turns with the camera; fog survives reload.
- [ ] No console errors; `npm test` and `npm run build` pass; nothing in the diff outside WP2's files and `tests/wp2-*`.

## 12. Budgets

| Item | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Scatter ring (256 m chunks) | 3 | 4 | 5 | 6 |
| Scatter density filter | 0.35 | 0.6 | 0.85 | 1.0 |
| Small-rock instances (max) | 1,200 | 2,500 | 4,500 | 7,000 |
| Scatter + landmark triangles on screen | 180k | 350k | 600k | 900k |
| Rock shadow casters | LOD0 | LOD0-1 | LOD0-1 | all |
| Palms / reed clusters | 30 / 20 | 50 / 40 | 70 / 60 | 70 / 80 |
| Blooms per field | 60 | 120 | 180 | 220 |
| Cloth: hem grid, iterations | 12 x 4, 2 | 20 x 6, 4 | 20 x 6, 4 | 24 x 7, 5 |
| Footprint pool | 120 | 256 | 256 | 320 |
| Storm streaks / volume puffs | 1,500 / 16 | 4,000 / 40 | 8,000 / 40 | 12,000 / 60 |
| Storm wall | no | no | yes | yes |
| Map sheet relief | 1024 | 1024 | 2048 | 2048 |

Fixed at every preset: WP2 draw calls 90 or fewer; WP2 CPU 2.0 ms per frame or less in play at Medium (cloth 0.3, rider pose 0.1, scatter streaming 1.0 amortised and sliced, minimap 0.3 at 20 Hz, the rest 0.3); startup generation never takes more than 6 ms of any frame; no allocation in any `update` (reuse vectors and typed arrays); texture memory for WP2 under 24 MB at Medium.

## 13. Integration requests (each already has a working fallback in 0.2; listed so the reviewer can confirm)

1. WP0: stamp the seven plinths (radius 12 m, rock, +1.2 m) into the heightfield from `computeBeaconSites` and expose `world.beaconSites`, so `surfaceAt`, `rockDistance` and the horn rule see them.
2. WP1: apply `bloom:collect {amount}` to vigor in `ride.js`; optionally steer around `scatter.obstaclesNear`.
3. WP3: persist `encodeFog(state.fog.data)` and `objectives.serialize()`; call `decodeFog` and `restore` on Continue; provide `#minimap-slot` and `--font-serif` if a serif is bundled.
4. WP0: read `ctx.world.storm` in `post.js` for the grade if preferred; the CSS overlay then switches itself off.
