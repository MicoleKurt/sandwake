# v2/mouth: the open mouth (build plan)

Design of record: `docs/specs/waker-worm-design.md`, section 2 "Head" and section 3. Branch
`v2/mouth`, local commits only. Owned: `src/worm/*`, new `src/worm/mouth/*`, `tests/worm-*.test.js`,
`tools/views/*mouth*.json`, this file.

**Superseded in part (branch v2/worm-head): the closed pose is gone.** Every line below about a
closed or shut mouth, a dome, a cross seam, teeth folding flat or teeth not drawn at rest describes
the old head, which the owner rejected. The key pose `position` is now a parted maw, `MOUTH_DEAD` means
"rest pose" and not "shut", and cruise is 0.15 +- 0.03. See section 11 of `docs/notes/v2-worm.md` and
the Head section of the design. The spiral lattice, the driver and the draw budget still hold.

## 0. Where we start (measured on this branch, 720669f)

A first mouth already exists and works end to end; this track reworks it, it does not start over.

- `wormMesh.js`: `LIP`, `lipPoint/lipFrame/lipThick` (four lips, three key poses closed / half /
  open, blended on the GPU by `uJaw`), `toothLayout` (836 teeth: 485 on the lips, 351 in the
  throat, lengths 0.24 to 3.99 m), `buildToothGeometry` (one `InstancedBufferGeometry`, one
  draw), `buildThroatGeometry` (ribbed tube to s = 40 with a cap).
- `wormMaterial.js`: deform paths `lip`, `tooth`, `rigid`; shading `WK_LIP`, `WK_FLESH`,
  `WK_TOOTH`; `MOUTH_DEAD = 0.1` (at or below it the mouth is shut), `GAPE` (head distends 1.7x).
- `wormSim.js` line 1366: `state.jaw` target 0.07 at cruise, 0.69 on a roar or rear, 1 in a
  breach; linear rate 2.2 /s opening, 3.5 /s closing. `wormSystem.js` copies it to `uJaw` and
  a lagged `uJawLow`.
- Teeth and throat are hidden when `uJaw <= MOUTH_DEAD + 0.005`; instance count drops to 70% past
  320 m and 40% past 700 m.

Looked at `worm-head-open-30` and `worm-head-closed-60` (captured on this branch):

- Closed at cruise: good. Blunt dome, cross seam, wrinkles. (REJECTED since: never restore it.)
- Open: FAILS the design's own rule "not a flower". The lobes open almost flat (turn 1.0 rad)
  and read as four thin petals; the teeth lie flat and radial like seeds on a sunflower; they
  are long straight cones with little visible curve; the spiral rows do not read (the count per
  row changes every row and the jitter hides the lattice); the throat teeth are specks; gums
  are flat brown with no ridges; the throat is matt, not wet; no sand comes off the lips; the
  inside of the mouth is lit as if it were outside (no cavity shadow).
- Driver gaps: nothing opens the mouth when it surfaces near the Caller, the called arrival
  only reaches 0.69, and the linear rate starts and stops with a pop.

## 1. Geometry of the four lobes and the hinge

Keep the three-key-pose scheme (attributes `position` = closed, `aMid`, `aOpen`, quadratic blend
`wkLag` at t = 0, 0.5, 1 of `wkJawT(uJaw)`), the closed pose and `LIP_ROOT_S = 4`.

- Hinge: each lobe hinges on the floor of the first ring groove (arc s = 4 m, radius
  `lipRootRadius(key)`, which grows with `GAPE.K = [1, 1.4, 1.7]`). The lobe is a circular arc
  in the (radius, s) plane that starts tangent to the body axis at the hinge: turn angle
  `A(key)`, length `Ln(key)`; point at `v` is `r = R0 + (1 - cos(A v)) / k`, `s = 4 - sin(A v) / k`,
  `k = A / Ln`. So "hinging" is the arc unrolling: A goes from -pi/2 (curled in to the seam)
  through 0.35 (half) to 0.78 (open).
- New open numbers (was TURN 1.0, a flat flower): `TURN = [-pi/2, 0.35, 0.78]`,
  `OPEN_R = 23` (46 m across, unchanged), which gives a lobe 21.9 m long reaching 19.7 m
  forward of the hinge: a deep funnel, 46 m wide and 20 m deep, not a dish.
- Lobes, not petals: thickness `T_ROOT 3.2 -> 4.4`, `T_RIM 1.7 -> 2.8`; the last 15% of `v`
  rolls outward another 0.5 rad (a fat rolled lip, radius about 1.4 m) instead of ending in a
  thin edge; `CORNER_K 0.8 -> 0.7` and `NOTCH[2] 0.1 -> 0.16`, so the four lobes are distinct,
  but a web of lip joins neighbours from the hinge up to v = 0.45 (the notch only opens above
  that), so there is never a gap down to the throat between lobes.
- Count is fixed by code and by test: `LOBES = 4` at azimuth 0, 90, 180, 270 degrees
  (top, right, bottom, left). Section stays the body's 1.06 x 0.94 ellipse.
- Stagger: the top lobe leads and the bottom lobe lags by 0.08 s (existing `uJaw` / `uJawLow`
  mix by the dorsal weight). Keep.
- Grid stays `LIP_GRID` (low 8x8x3 .. ultra 20x20x6); one mesh, one draw, casts shadow.
- New per-vertex attribute on the flesh face `aGum` = continuous tooth-row index at that `v`
  (from the same row march as the teeth), used by the shader for gum ridges.

## 2. Throat tube

- One tube (existing `buildThroatGeometry`), from 1.5 m ahead of the hinge to `GULLET_END = 40`,
  radius `gulletRadius(s) = g0 (1 - 0.45 smoothstep(4, 40, s))`, g0 = 6.9 m (11.7 m once gaped
  open), ribs every 1.5 m, 0.24 m high rising to 0.45 m in the first 8 m so they read from 30 m.
  Closed by the cap at s = 42.5 so no sky ever shows through.
- It widens with the head by the shader's `wkGape`, the same factor the tooth layout bakes in.
- One draw, no shadow casting, hidden with the teeth.

## 3. Teeth

### Shape (one shared mesh, instanced)
- A short thick recurved tooth, unit height along +y: base radius 0.30 of the length (`THICK
  0.23 -> 0.30`, so a 3 m tooth is 1.8 m across at the gum: stubby, never a needle), oval
  section 1 : 0.78 (narrower fore and aft), a swollen collar at the gum (+16% in the first 10%),
  profile `r(t) = (1 + 0.16 exp(-9 t)) (1 - t^1.8)^0.62`, blunt worn tip (radius 0.07).
- Curve: the tip is carried toward the throat by `0.45 * len * t^2.2` (was 0.3 t^2), so the
  bend sits in the outer half and reads as a hook from the side.
- Grid `[around, along]`: near low 5x2, medium 6x3, high 7x4, ultra 8x5; far tier 5x2 for all.

### Placement: a banded helical lattice
One generator runs from the lip rim down the lobe's inner face to the hinge and on down the
gullet. Rows are rings across that generator; every ring is turned by the same fraction of a
tooth spacing, always the same way, so teeth line up along left-handed helices.

    ring i sits at generator distance m_i:   m_0 = rim,   m_(i+1) = m_i + 0.62 len(m_i) + 0.75 m
    lips   (10 rings per lobe):  a(i, k)  = -0.88 + 1.76 (k + frac(i SIGMA)) / N_LOBE,  k = 0 .. N_LOBE - 1
    throat (10 rings):           th(i, k) = 2 pi (k + frac(i SIGMA)) / n_band(i),       k = 0 .. n_band - 1
    SIGMA = 1/3,  N_LOBE = 11  (44 round the mouth),  n_band = 44, 44, 44, 44, 36, 36, 36, 28, 28, 28
    len(m): rim rows 2.5 .. 4.0 m (seeded per tooth), 1.6 m at the hinge, 0.5 m at the last
            throat ring (s = 24), smoothstep between; base radius = 0.30 len (+-10%)

- Constant count per band is what makes the helices legible (today the count changes every
  row). 11 across a lobe is 2.1 m apart at the hinge and 2.9 m at the rim, matching the tooth
  size there, so bases nearly touch everywhere.
- Count: lips 4 x 11 x 10 = 440, throat 4 x 44 + 3 x 36 + 3 x 28 = 368, total 808; 4% missing
  leaves about 775 (must stay in 600 .. 900 at High; test). 7% broken (35 to 60% length).
- Irregularity: jitter 0.12 of a spacing across and 0.15 m along (small enough to keep the
  helices), +-10% size, the missing and broken teeth above.
- Stance: axis = gum normal leaned toward the throat by `LEAN = [1.5, 0.8, 0.4]` rad for
  closed / half / open: folded flat under the closed lips, standing as the lobe peels back.
  Throat teeth lean 0.9 rad down the gullet. Length grows from 35% to 100% over the first third
  of the opening (existing `grow`), so nothing pokes through the closed seam.
- Three key poses of base point and axis per tooth are baked (existing `iC0..2`, `iD0..2`,
  `iS`); the list stays shuffled so a leading share is an even subsample.
- The layout moves to a pure module `src/worm/mouth/toothLayout.js` that receives the lip and
  gullet functions as arguments (no import cycle); `wormMesh.toothLayout()` stays as the wrapper.

## 4. Materials

- Teeth (`WK_TOOTH`): opaque. Ivory `cBone` to amber-brown `cAmber` by seed, darker worn tip
  (top 45%), sand-stained base (bottom 30%), growth lines, cracks from the hide atlas, roughness
  0.48 to 0.72, a dark contact band at the gum. No translucency, no emission.
- Gums (flesh face of the lips, `WK_LIP`): dark umber, raised ridges under every tooth row from
  `aGum` (normal bend and a darker trough between rows), wet: roughness 0.35, strong specular,
  paler and drier toward the rolled rim where sand sticks.
- Throat (`WK_FLESH`): wet and dark: roughness 0.7 -> 0.3, specular 0.25 -> 0.9 in the first
  third, a thin moving sheen along the ribs (`uTime`), albedo falling to near black by 55% depth,
  the faint teal `uTeal` glow beyond 50% depth scaled by `uGrooveGlow` (existing).
- Cavity light (new, shared by gums, teeth and throat): one function
  `wkCavity(depth m, mouth axis, sun dir)`. Sky and ambient light fall with depth as
  `1 / (1 + (m / 9)^2)`; direct sun reaches down the throat only as far as the opening allows:
  `sun *= smoothstep(tan(angle between sun and mouth axis) * m, +4 m, opening radius at m)`.
  The mouth axis comes from spine node 0 (uniform `uMouthAxis`, written with the spine). This
  gives the lit near lobe, the shadowed far lobe and the black gullet without a shadow pass.
- Real shadows: the lips keep casting and receiving cascaded shadows (one shadow draw); teeth
  and throat receive but do not cast (cost), and each tooth gets a baked contact shade at the
  base instead.
- Sand on the lips: hide side of the lobes carries the same drift as the body, scaled by a new
  uniform `uLipSand` that runs 1 -> 0 over 2.5 s after the mouth opens (the sand slides off) and
  recovers over 20 s closed; sand-coloured streaks run down the gums from the rim for the same
  2.5 s.

## 5. Sand spilling off the lips (`wormFx.js`)

- New emitter `emitLipSpill(dt, k)`: falling sheets and streaks from the four rims, using the
  existing grain pool (`grain(..., sheet = 1)`) and a few puffs. Rate `k = clamp(d(jaw)/dt, 0, 2)
  + 0.6 * uLipSand` while open, so it pours hardest as the lips part and dies in about 2.5 s.
  Budget at High 220 grains/s for all four lobes, scaled by the existing preset rate scale,
  inside the existing pool capacity (no new draw call, no new buffers).
- Rim positions without an import cycle and without allocation: `wormMesh` precomputes 5 rim
  points per lobe for the three key poses into one `Float32Array(180)`, and each frame blends
  them (same quadratic as the shader) and moves them by the head frame into a preallocated
  `Float32Array(60)` that `wormSystem` hands to the effects as `src.lipRim` with `src.jaw` and
  `src.jawRate`. `devPose.js` passes the same.

## 6. The mouth-open driver

Pure module `src/worm/mouth/mouthDriver.js`: `mouthTarget(inputs) -> 0..1` and
`stepMouth(value, velocity, target, dt)`; `wormSim.js` calls it where the "Jaw" block is now and
keeps writing `state.jaw` (the name the system, materials and dev pose already use).

| State | Target | Notes |
|---|---|---|
| cruise, ridden, far approach, leaving | 0.15 +- 0.03 breathing (was 0.06, shut) | parted maw, front teeth always drawn |
| called, on the pass (`approach` / `pass`, head within 260 m of the Caller, emergence > 0.3) | 0.6 (was 0.35) | four lobes parted, teeth standing |
| arrival roar with the rear (unridden, `state.rear > 0.2`) | 1.0 | was 0.69 |
| roar while ridden | 0.69 | unchanged, the head only lifts |
| surfaces near the Caller (`circle` or `idle`, head within 120 m, emergence rising through 0.45, Caller within 60 degrees of the heading) | 0.8 for 4 s (was 0.6) | 12 s cooldown |
| at rest (`idle`, speed < 3 m/s) | 0.75 for 3 s (was 0.55) | every 25 to 40 s, seeded |
| breach, from launch until 0.3 s before landing | 1.0 | |
| stunned | 0.3 | slack |

- Motion: a critically damped spring on the value, omega 7 rad/s opening (about 0.6 s to 95%),
  4.5 rad/s closing (about 1 s), clamped to 0..1, no overshoot; replaces the linear clamp.
- `wormSystem.js`: unchanged contract (`uJaw`, lagged `uJawLow`), plus `uLipSand`, `uMouthAxis`
  and the effects fields of section 5. `state.worm.jaw` stays the public reading.
- `devPose.js`: `jaw` option stays; add `lipSand` (default 0) so captures can show the spill.

## 7. LOD and draw-call budget

Mouth cost when open: lips 1 draw (+1 per shadow cascade, as today), teeth 1 draw, throat 1 draw.
At rest: the same three draws with fewer inner teeth (it was the lips only while a shut pose
existed). No second tooth mesh: the far tier swaps the base geometry on the same
mesh (both tiers share the instance attribute buffers).

Pure function `src/worm/mouth/mouthLod.js`: `toothDraw(preset, open, dist, facing) -> {count, tier, fat}`.

| Condition | Teeth drawn |
|---|---|
| `open <= MOUTH_DEAD + 0.005` | none, teeth and throat hidden |
| camera behind the head (`facing` = dot(camera direction from head, mouth axis)) | inner teeth thin out from -0.45 to -0.85 (no pop), then only the front teeth; throat hidden past -0.85 |
| head farther than 1400 m | none |
| under 150 m | share(preset) x 100%, near geometry |
| 150 to 320 m | share x 100%, far geometry (5x2) |
| 320 to 700 m | share x 55%, far geometry, radius x 1.3 |
| over 700 m | share x 30%, far geometry, radius x 1.6 |

`share`: low 0.42, medium 0.72, high and ultra 1. The radius scale (uniform `uToothFat`) keeps
the far mouth reading as toothed with fewer instances. Triangles, teeth only: High near
775 x 56 = 43k; High at 300 m 775 x 20 = 15.5k; Low 325 x 20 = 6.5k.

Per frame: no allocation. The driver, the LOD pick and the rim blend use numbers and
preallocated typed arrays only; `lipPoint`/`lipFrame` (which allocate) run only at build time.

## 8. Shot views (`tools/views/v2-mouth.json`, all via `mountDevWaker`)

| View | Pose | Camera | Checks |
|---|---|---|---|
| `mouth-open-34` | rear, jaw 1, golden hour | three-quarter front, 35 m from the rim, fov 60 | four thick lobes, helical rows, gum ridges, not a flower |
| `mouth-throat` | rear, jaw 1 | on the mouth axis 40 m out, looking straight down the gullet | rows spiral down, wet ribs, black end, teal far down |
| `mouth-closed-cruise` | cruise, jaw 0.06, speed 16 | three-quarter, 60 m | retired: see `wh-01` in `v2-worm-head.json` |
| `mouth-breach-300` | breach, jaw 1, fx breach | Caller's eye, 300 m | reads as a toothed mouth at distance |
| `mouth-half` | rear, jaw 0.55 | three-quarter, 35 m | teeth half unfolded, nothing through the lips |
| `mouth-called-45` | rear, jaw 1, fx rear, lipSand 1 | Caller's eye on foot, 45 m, fov 70 | the game view; sand pouring off the lips |
| `mouth-noon` | rear, jaw 1, time 0.5 | three-quarter, 35 m | cavity shadow, lobe shadow on the throat |
| `mouth-night` | rear, jaw 1, time 0.02, glow 1 | three-quarter, 35 m | teal deep in the gullet only |
| `mouth-low` | as `mouth-open-34`, quality low | same | Low still reads as full of teeth |
| `mouth-jaw20`, `mouth-jaw30` | rear, jaw 0.2 / 0.3 | as `mouth-half` | lips parting: no tooth through the hide |
| `mouth-pass-front`, `mouth-near-front` | rear, jaw 0.6 / 0.8 | on the axis, 62 m, fov 55 | the held poses read as four parted lobes |
| `mouth-side` | rear, jaw 0.8 | side, 70 m | solid lobe corners, rim end caps, no hole at the notch |
| `mouth-lod-305`, `mouth-lod-330` | rear, jaw 1 | on the axis, 305 / 330 m | no step across the old 320 m band edge |
| `mouth-spill-35`, `mouth-spill-side` | rear, jaw 0.8, lipSand 1, jawRate 1.5, fx rear | as `mouth-half` / side, 55 m | sand and dust falling off the rims |
| `mouth-night-throat` | rear, jaw 1, time 0.02, glow 1 | down the gullet, 40 m | teal glow deep in the throat, damped teeth |

The machine is shared: capture one or two views per run, `settle` 6 or more ("terrain or
far-shadow bake not ready after 15 s" is only a warning; a screenshot timeout means run it again).

## 9. Tests

New `tests/worm-mouth.test.js` (run with `--testTimeout=60000`):

1. Tooth count at High is 600 to 900; Low draws at least 85% of them with the far tooth (under 20k triangles).
2. Exactly four lobes; the open rim spans 44 to 48 m; open lobe depth at least 16 m (a funnel).
3. Thick, not needles: base radius / length >= 0.25 for every unbroken tooth; lengths 0.4 to 4 m;
   rim rows 2.5 to 4 m, last throat ring <= 0.7 m.
4. Not a flat ring: at least 16 distinct rings; at least 35% of the teeth are in the throat;
   the generator distance of the teeth spans more than 35 m.
5. Spiral: in every band the mean azimuth step from ring to ring is SIGMA of a spacing, same
   sign on all lobes and in the throat.
6. (Retired with the shut pose.) Folded when shut: in the closed pose every tooth tip (at 35% length) is inside the lips'
   outer surface; all attributes finite at every preset.
7. `toothDraw`: the front teeth always, only those from behind (facing below -0.5), falls with distance, never above
   the layout count; count and fat change by at most 2% per metre; the 150 m geometry swap has
   hysteresis (a camera dithering by 2 m across it swaps at most once).
10. Fold while parting: at jaw 0.12, 0.15, 0.2, 0.25, 0.3 and 0.35 no point of any lip tooth
   (five rings of eight round, JS twin of the shader in `mouth/toothTwin.js`) lies outside its
   lobe's blended hide; at jaw 0.8 most rim teeth stand clear of the gum.
11. Lobes are solid: in all three key poses no open edge above the root (hide, flesh, rim, side
   walls and rim end caps close), and the flesh corners below the web are welded between lobes;
   the half pose notches open over 3 m at the rim.
8. Driver: cruise stays below `MOUTH_DEAD`; a breach reaches 0.95 within 0.8 s and is under
   0.2 again 1.2 s after it ends; the called arrival reaches 0.95; near-Caller surfacing reaches
   0.5; the value never leaves 0..1 and never overshoots; ridden roar peaks at 0.69.
9. Design guard: lobe count constant is 4; no export named for a beak, tongue, plate, fin, sail,
   horn or crest; the two banned words are absent from `src/worm/**`.

Existing suites that must stay green: `tests/worm-visual-mesh.test.js`,
`tests/worm-visual-fx.test.js`, `tests/worm-sim-*.test.js` (none of them pins the jaw value).

## 10. Build order (one commit each)

1. `mouth/toothLayout.js`, `mouth/mouthLod.js`, `mouth/mouthDriver.js` (pure) + `tests/worm-mouth.test.js`.
2. Lobes: new open and half poses, thickness, rolled rim, web, `aGum`. Capture `mouth-open-34`,
   `mouth-closed-cruise`, `mouth-half`.
3. Teeth: new shape, curve, lattice, far geometry, `uToothFat`, LOD wiring in `wormMesh.update`.
   Capture `mouth-throat`, `mouth-breach-300`, `mouth-low`.
4. Materials: gum ridges, wet throat, cavity light, `uMouthAxis`. Capture `mouth-noon`, `mouth-night`.
5. Driver into `wormSim.js` / `wormSystem.js`; sim tests.
6. Lip sand: `uLipSand`, `emitLipSpill`, rim hand-over. Capture `mouth-called-45`.
7. `npx vitest run tests/worm-visual-mesh.test.js tests/worm-visual-fx.test.js tests/worm-mouth.test.js --testTimeout=60000`,
   `npm run build`, all nine views, then fill in "Result" below.

## 11. Hooks outside `src/worm`

None planned. If one becomes necessary it is under 15 lines, marked `// v2/mouth hook`, and
listed here.

## 12. Originality check (hard limits)

Four lobes, never three. Teeth short, thick, curved, opaque, ivory to stained brown, in helical
rows on the lobes and down the gullet: never a flat ring of long thin needle or crystal teeth
round a round hole. No beak, no tongue or tentacles (so no saliva strands either), no scales,
plates, fins, sails, horns or crest. No name or design taken from any film, book or game.

## Result

Built on v2/mouth (local commits only). No hooks outside `src/worm`.

What was built
- `src/worm/mouth/toothLayout.js` (pure): the banded helical lattice. 10 rings per lobe x 11
  teeth (44 round the mouth) and 10 throat bands (44, 44, 44, 44, 36, 36, 36, 28, 28, 28) down to
  s = 24 m; every ring turned 1/3 of a spacing the same way. After 4% missing: 777 teeth
  (420 on the lobes, 357 in the throat), 7% broken. Rim rows 2.5 to 4 m, 1.6 m at the hinge,
  0.5 m at the last throat ring; base radius 0.30 of the length. Lean from the gum
  [1.5, 0.75, 0.25] rad (closed, half, open; 0.25 rather than 0.4 after the first captures,
  so the teeth stand up off the gum instead of lying like shingles); throat teeth 0.9 rad.
  `wormMesh.toothLayout()` is the wrapper.
- `src/worm/mouth/mouthLod.js` (pure): `toothDraw` as in section 7 (one reused result object).
- `src/worm/mouth/mouthDriver.js` (pure): `mouthTarget` + `stepMouth` (exact critically damped
  step, 7 rad/s opening, 4.5 closing, clamped, lands on the target instead of crossing it).
  The near-Caller trigger fires when the head comes within 120 m of the Caller, facing them,
  surfaced (emergence > 0.45), or when emergence rises through 0.45 there (12 s cooldown):
  emergence alone barely changes in the ring, so a crossing-only trigger would rarely fire.
- Lobes (`wormMesh.lipPoint`): open TURN 0.78, half 0.35, closed unchanged; rim rolled outward
  0.5 rad over the last 15%; thickness 4.4 to 2.8 m open (closed keeps 1.76 to 0.935, so the
  closed head is unchanged); CORNER_K 0.7, NOTCH 0.16 from v = 0.45 (the web); `LOBES = 4`;
  `aGum` row index on the flesh face; LIP_GRID rows raised (10/14/20/24) for the roll.
  Measured: rim 47 m across (middle of the rolled rim), funnel 19 m deep.
- Teeth geometry: oval section 1 : 0.78, recurve 0.45 len y^2.2, `uToothFat`; a 5x2 far tooth
  sharing the instance buffers. Triangles: High near 43.5k, far 15.5k.
- Materials: gum ridges from `aGum` (wet, drier at the rolled rim), wet ribbed throat with a
  moving sheen, cavity light (`uMouthAxis`, sky light 1 / (1 + (m / 9)^2), sun only through the
  opening), teeth with dark worn tips, sand-stained bases and a dark gum contact band,
  `uLipSand` coat on the outer lips and sand streaks down the gums.
- `wormSystem`: `uLipSand` (off over 2.5 s open, back over 20 s shut), fx fields `jaw`,
  `jawRate`, `lipSand`, `lipRim`. `wormFx.emitLipSpill` (220 grains/s at k = 1, shared grain
  pool). `wormMesh` blends 4 x 5 rim points per frame into a preallocated array.
- `devPose`: `lipSand`, `jawRate` and a rear `curl` option (degrees the head bows at the top;
  the sim's rear curls it about 110 so the Caller below looks into the mouth).

Checks (final run)
- `npx vitest run tests/worm-visual-mesh.test.js tests/worm-visual-fx.test.js tests/worm-mouth.test.js
  tests/worm-sim-sim.test.js tests/worm-sim-motion.test.js tests/worm-sim-ride.test.js --testTimeout=60000`:
  6 files, 72 tests passed (worm-mouth: 18).
- `npm run build`: passes.
- Views captured (./shots): mouth-open-34, mouth-throat, mouth-closed-cruise, mouth-breach-300,
  mouth-half, mouth-called-45, mouth-noon, mouth-night, mouth-low.

Known rough edges
- Elevated rear captures sometimes show a grey sky and a square of terrain: the terrain bake was
  not ready (harness warning), not the mouth. mouth-noon shows the same pose with terrain.
- (Fixed in review round 1, item 2.) A thin light seam showed where two lobes met at the corner.
- The lip spill grains are too small to see from the Caller's 45 m view of a head 110 m up;
  they read from the open-34 distance.

## Review round 1: fixes

All in owned files; still no hooks outside `src/worm`.

1. Teeth through the lips while parting (jaw 0.15 to 0.3). Lip teeth now stay buried stubs
   (4% length, 14% radius) until the lips have parted and grow over pose t 0.1 to 0.42
   (`wormMaterial.TOOTH_GROW`, JS twin `toothGrow`; the shader tells throat teeth by their
   unchanging axis). New test samples jaw 0.12 to 0.35 against the blended hide; the old growth
   fails it (33 teeth up to 0.9 m out at jaw 0.2). Captures `mouth-jaw20`, `mouth-jaw30`.
2. Lobe corners. `buildLipGeometry` welds the corners where two lobes are joined (closed, and
   below the web when open): the normal at the shared corner is the mean of both lobes', so the
   hide has no crease and both flesh faces meet at one point (no flap, no hairline seam). Side
   walls run hide to flesh in three columns, lit as gum (`aLip.y` 0.8 to 1); the rolled rim gets
   half-disc end caps at both edges (no hollow ribbon, no hole at the notch). Test: no open edge
   above the root in any key pose, flesh corners welded.
3. Held poses. NOTCH [0, 0.18, 0.2], half TURN 0.5 (was 0.35), half LEAN 0.45 (was 0.75), and the
   driver holds higher: pass 0.6, near-Caller 0.8, rest 0.75. The half-pose notch opens 3.9 m at
   the rim (open 6.7 m). Captures `mouth-pass-front`, `mouth-near-front`: four parted lobes.
4. LOD pops. `toothDraw` share and fat are piecewise linear in distance (share 1 to 320 m, 0.55
   at 500, 0.3 at 900; fat 1 to 110 m, 1.2 at 150, 1.35 at 500, 1.6 at 900); the near/far swap
   at 150 m has 10% hysteresis (`wormMesh` keeps last frame's tier). Captures `mouth-lod-305`,
   `mouth-lod-330`.
5. Low. Draws every tooth with the far 5x2 tooth at fat 1.2 (about 15.5k triangles, one draw);
   Medium 0.9 of them.
6. Lip spill. 380 grains/s at k = 1 (was 220), the opening rate weighted 1.5x, 55% sheets 3 to
   6 m wide (were 30%, 1 to 2.4 m), darker damp sand, life up to 6 s so a grain falls the 110 m
   of a reared head, plus 7 dust curtains/s trailing below the rims (same puff pool, no new
   draw). Captures `mouth-spill-35`, `mouth-spill-side`, `mouth-called-45`: the dust curtains
   read; single sheets remain faint against sunlit sand from far off.
7. Far teeth fat 1.2 from 150 m (ramped in before the swap, see 4); High near tooth 9 sides
   (was 7), Ultra 10; recurve TOOTH_CURVE 0.6 (was 0.45).
8. Teeth culled from behind at facing -0.5 (was -0.25); the throat is hidden with them.
9. Quality change: the shared instanced attributes are taken off the old near tooth before its
   dispose, so only its own position, normal and index are freed.
10. Night: tooth albedo damped to 0.5 at night (sun below the horizon), and a mild cavity term on
   the lobe teeth toward the hinge (0.62 at the hinge, 1 at the rim). `mouth-night-throat` shows
   the teal glow down the gullet.

Triangles now: High near teeth 9x4 = 72 per tooth, 56k for 777; far and Low 20 per tooth, 15.5k.
