# The Caller's face and head: realism direction

Owner request: "make the character face more realistic". Target: a face that would pass in a
modern third-person game. A believable, weathered desert traveller in their late twenties, an
invented individual who resembles no real person.

This file directs the build. It replaces the head, face, eye, ear and hair parts of
`docs/notes/caller.md` ("Head") and the one-line face description in
`docs/specs/character-direction.md`. Costume, cloak, body, rig, gait and gameplay are untouched.

Hard rules that still apply: everything is generated in code at load (no models, photos, scans or
downloaded textures); no names or designs from any existing film, book or game; no nose or mouth
apparatus; no glowing or blue eyes; the face must not be modelled on any real person (see 10.3).

## 0. What is wrong now, and why

Seen in `caller-head-front / -golden / -noon / -profile`, `caller-front34`, `caller-game-cam`,
`caller-shade`, `caller-storm-head`:

| Seen | Cause in `src/player/riderMesh.js` |
|---|---|
| Nose is one wedge from brow to tip; no nostrils; chin and jaw are a ball; lower face recedes | The head is an ellipsoid pushed out *radially* by a sum of small Gaussians (`faceDisp`). Radial offsets cannot make overhangs (nose underside, brow, lip roll, jaw line) and the ellipsoid has no facial plane: the chin sits 30 mm behind the forehead. |
| Lids are flat cut-outs, eyes stuck on, no socket depth | Lids are separate shells that intersect the skin; the grid is not aligned to the lid margin; nothing shades the eyeball under the lid. |
| No lips, brows, pores; uniform clay | All colour is per-vertex on a 86 x 108 grid (about 4 mm per vertex). One roughness, one sheen lobe, no colour zones a camera can resolve, no subsurface term. |
| Hair is paper strips, hairline is a cut | 2,700 narrow alpha-tested cards with hard 1-bit edges and scalp normals only; the hairline is a vertex-colour threshold. |

So the fix is structural, not a tune: a sculpted signed-distance head, a grid wrapped onto it,
baked textures, a skin shader, real lids, and a new groom.

## 1. Anatomy

### 1.1 Head frame

All numbers below are millimetres in the **head frame H**: origin at the existing head centre
`HC = (0, 1.635, -0.005)` in rig space (the eye line), `x` to the character's right, `y` up,
`f` forward (`f = -(z_rig + 0.005)`). The head bone is at H `(0, -95, 0)`; the neck bone at
`y = -165`. Rig units are metres; the rig is scaled 1.015 in the world.

### 1.2 Overall size (kept inside the existing envelope, see 2.9)

| Measure | Value |
|---|---|
| Head height, vertex to menton | 229 (y +116 to -113); eye line at mid-height |
| Head breadth (euryon) | 152 at y +35, f -15 |
| Head depth, glabella to back | 203 (f +103 to -100) |
| Minimum forehead breadth | 115 at y +30, f +70 |
| Cheekbone breadth (bizygomatic) | 141 at y -20 |
| Face breadth at the masseter | 120 at y -58 |
| Jaw-angle breadth (bigonial) | 114 +/- 4 at y -88 |
| Body height / head height | 1.75 m / 0.229 m = 7.6 heads |

### 1.3 Landmarks (the contract)

Surface landmarks are tested as `|headSdf(P)| <= 2 mm` with the asymmetry warp off. The starting
table in 2.2 puts every one of them within 1.3 mm. Eye centre and corneal apex are definitions,
not surface points.

Midline, `(y, f)`:

| Landmark | y | f | Note |
|---|---|---|---|
| Vertex | +116 | -12 | under the hair |
| Trichion (hairline) | +72 | +83 | irregular, see 6.2 |
| Glabella | +14 | +103 | |
| Nasion | +2 | +98 | 4 to 7 behind the glabella |
| Rhinion | -14 | +107 | faint 0.8 mm dorsal hump |
| Pronasale (tip) | -38 | +119 | hard limit f <= 120 (face wrap) |
| Subnasale | -50 | +95 | nasolabial angle about 100 deg |
| Labrale superius | -63 | +98.5 | Cupid's-bow peaks at x +/-6, y -62 |
| Stomion (lip line) | -68 | +95.5 | |
| Labrale inferius | -73 | +97.5 | |
| Mentolabial fold | -83.5 | +86 | |
| Pogonion | -100 | +92 | |
| Menton | -113 | +82 | |
| Back of skull | +8 | -100 | +/- 2, strap clearance |

Paired, `(+/-x, y, f)`:

| Landmark | x | y | f |
|---|---|---|---|
| Brow ridge over the pupil | 31.5 | +18 | +95 |
| Eye centre (eyeball radius 12.0) | 31.5 | 0 | +74 |
| Corneal apex | 31.5 | 0 | +87.1 |
| Inner canthus | 15 | -1 | +80.5 |
| Outer canthus | 44.5 | +1.5 | +79 |
| Infraorbital rim | 31 | -15 | +83 |
| Lateral orbital rim | 51 | 0 | +77 |
| Cheek apex | 42 | -24 | +84.5 |
| Zygion | 70.5 | -20 | +25 |
| Alare (nostril wing) | 18.5 | -42 | +96 |
| Alar base | 20 | -44 | +88 |
| Nostril centre | 7 | -46.5 | +99 |
| Mouth corner | 25 | -68.7 | +84.5 |
| Jaw angle (gonion) | 57 | -88 | +10 |
| Tragion | 70.5 | -8 | -6 |

Proportions that follow, and that a reviewer can check on a front capture:

- Thirds: hairline to glabella 58, glabella to subnasale 64, subnasale to menton 63.
- Eyes: fissure width 29.5, intercanthal distance 30, interpupillary 63. One eye-width between the
  eyes; the head is about five eye-widths across at the eye line.
- Fissure height 10 at the pupil. The upper lid covers the top 1.3 mm of the iris; the lower lid
  touches the lower limbus. No white shows above or below the iris.
- Outer canthus 2.5 mm above the inner one (about 5 deg upward tilt).
- Nose: length 52 (nasion to subnasale), width 37 at the wings, tip projection 27.
- Mouth: width 50 (the corners sit under the inner edge of each iris); upper vermilion 6 high,
  lower 9.5; lip line to chin 45.
- Ear: 64 long from brow level (y +17) to nose-base level (y -47), 34 wide.
- Corneal apex 8 mm behind the brow ridge and 10 mm in front of the lateral orbital rim.

### 1.4 Forms that must exist

Every one of these must be visible as shape (geometry or baked normal) in the close captures.

- **Skull.** Not a sphere: an ovoid widest behind the ears, narrowing to the forehead; forehead
  sloping back about 12 deg; a flat-ish temple plane between the forehead corner and the
  cheekbone; a rounded occiput that turns in to the nape.
- **Brow and orbit.** Brow ridge, heavier toward the nose, with a soft glabella between; the
  orbit as a real hollow: the supraorbital sulcus under the brow (about 10 mm deep relative to
  the ridge), the lateral rim, the infraorbital rim and a shallow tear trough running down and
  outward from the inner canthus.
- **Lids.** Upper and lower lid as skin with thickness (1.9 and 1.6 mm), a rounded margin with a
  flat wet "waterline", the upper lid crease 5 mm above the margin, slight lateral hooding, the
  caruncle in the inner corner.
- **Nose.** A narrow root, a bridge with planes (dorsum plus two side walls), a rounded tip a
  little broader than the bridge, wings (alae) with the alar crease, two real nostril openings
  that go 6 to 8 mm into the nose, the columella between them, a soft-triangle facet where tip
  meets wing.
- **Mouth.** Philtrum with two columns, a defined vermilion border, Cupid's bow, upper-lip
  tubercle, a lip line that is a groove (closed mouth, no teeth, never opened more than 1.5 mm),
  mouth corners with a small pocket, a fuller lower lip, the mentolabial fold.
- **Chin and jaw.** A squared chin pad, a jaw line that reads as an edge from chin to angle with
  the submental plane tucked up behind it, the jaw angle, the masseter.
- **Cheek.** Cheekbone, a lean hollow under it, the nasolabial fold as a soft change of plane (not
  a carved line at this age).
- **Ear.** Helix rim, scapha, antihelix with its two crura, concha with a dark canal, tragus,
  antitragus, lobe (see 2.7).
- **Neck.** Column with a hint of the sternomastoid from behind the ear toward the collar, the
  soft floor of the mouth, a slight laryngeal bump; nearly all of it sits under the cowl.

### 1.5 This individual

Male-presenting, late twenties, lean. A long oval face with a strong but not wide jaw and a
squared, slightly forward chin. Moderately deep-set almond eyes, a little hooded at the outer
corners from years of squinting, dark brown irises. Thick, straight, low-set brows; the tail of
each thins out. A straight nose with a faint dorsal hump and a rounded, slightly broad tip.
Medium-full lips, the lower fuller, dry and a little chapped. Cheekbones with a lean hollow
beneath. Ears medium-large and slightly protruding. Two days of stubble. Short, dark, tousled
hair, sun-bleached at the tips, swept forward and toward his right.

Skin: warm medium brown, sun-darkened on the nose, cheekbones and forehead; paler under the jaw
and behind the ears; a faint lighter "goggle tan" around the eyes; fine squint lines at the outer
corners; sparse sun freckles over the nose bridge; one small pale nick scar on the right
cheekbone (7 mm, diagonal). Dust in the creases and at the hairline.

Asymmetry (applied as a warp of the sculpt, section 2.3; x < 0 is his left). No region moves
more than 1.5 mm in total:

| Region | Centre (x, y, f) | Falloff sigma | Shift (x, y, f) |
|---|---|---|---|
| Nose tip leans left | (0, -38, 115) | 14 | (-1.2, 0, 0) |
| Left brow lower | (-30, 18, 92) | 16 | (0, -1.0, 0) |
| Right mouth corner higher | (25, -68, 84) | 9 | (0, +0.8, 0) |
| Right jaw angle wider | (48, -80, 20) | 25 | (+1.0, 0, 0) |
| Chin leans left | (0, -104, 84) | 16 | (-0.8, 0, 0) |
| Left cheekbone flatter | (-46, -20, 56) | 14 | (0, 0, -0.7) |

Plus: left fissure 5% lower than the right; right ear 2 mm higher and 3 deg more protruding;
textures are never mirrored (every noise is seeded over the whole face).

## 2. Construction

**Chosen approach: a signed-distance sculpt, wrapped by a structured grid.**

1. The head is an analytic signed-distance field (SDF): about 45 ellipsoids and tapered capsules
   joined by smooth unions and smooth subtractions (2.2).
2. A tensor-product grid (dense over the face) is shot onto the SDF surface from inside, then
   relaxed along the surface (2.4). It gives clean UVs, exact normals (the SDF gradient),
   curvature, ambient occlusion and thickness for free.
3. The two eye openings are holes in that grid, filled by ring patches whose innermost ring is
   the analytic lid margin (2.5). Blink and squint rotate lid vertices in the vertex shader.
4. Eyeballs, ears, lashes, brow cards and hair are separate meshes (2.6, 2.7, section 6).

Rejected: more Gaussians on the ellipsoid (cannot overhang; this is what failed); marching-cubes
extraction (no UVs, no edge loops for lids, no cheap levels of detail); hand-entered vertex
tables (unreviewable).

The table in 2.2 was evaluated in a scratch ray-march before this spec was written. It produces
a believable lean bust whose measured landmarks are the ones in 1.3. It is a starting sculpt, a
little gaunt and heavy-browed: tune it against captures, keep the landmark test green.

### 2.1 Files (all new; the only edits to existing files are in 2.10)

```
src/player/face/faceSpec.js        constants: landmarks, primitive table, palette, budgets, tiers
src/player/face/faceSdf.js         primitives, smooth ops, headSdf(p), earSdf(p), gradient, AO, thickness
src/player/face/faceMesh.js        grid, wrap, relax, eye patches, ears, eyeballs, levels of detail
src/player/face/faceHair.js        groom field, hair cards, lashes, brow cards, far cap
src/player/face/faceTextures.js    albedo, normal/cavity/roughness, micro tile, iris, hair atlas, SSS table
src/player/face/faceBake.worker.js runs the five modules above off the main thread
src/player/face/faceMaterials.js   skin, eye and hair materials (three.js + GLSL patches)
src/player/face/faceAnim.js        blink, gaze, squint controller (pure, seeded)
src/player/face/face.js            createCallerFace(ctx, deps): assembly, levels of detail, debug API
tests/face-*.test.js               see 2.11
tools/views/look-face.json         section 9
docs/notes/face.md                 written by the builder at the end
```

`faceSpec`, `faceSdf`, `faceMesh`, `faceHair`, `faceTextures` and `faceAnim` import nothing from
three.js (typed arrays in, typed arrays out), like `world/textureBake.js`, so they run in the
worker and in Vitest.

### 2.2 The sculpt

Operators (k in mm; k = 0 means a hard min):

```
smin(a, b, k) = min(a, b) - h*h*k/4,  h = max(k - |a - b|, 0) / k
smax(a, b, k) = -smin(-a, -b, k)
ellipsoid(p; c, r):   q = p - c;  k0 = |q / r|;  k1 = |q / r^2|;  d = k0 * (k0 - 1) / k1
capsule(p; a, b, ra, rb):  h = clamp(dot(p-a, b-a) / |b-a|^2, 0, 1);  d = |p - a - (b-a)h| - mix(ra, rb, h)
```

Rows are applied in order: `add` is `d = smin(d, prim, k)`, `sub` is `d = smax(d, -prim, k)`.
`+/-` rows are evaluated at `(|x|, y, f)`. `yaw` turns the primitive's local +f toward +x.
`sx` evaluates the primitive at `(x / sx, y, f)`.

| # | Name | Type | Mirror | Geometry (mm) | Op | k |
|---|---|---|---|---|---|---|
| 1 | cranium | ell | | c (0, 32, -12) r (76, 84, 86) | add | 0 |
| 2 | forehead | ell | | c (0, 38, 32) r (61, 52, 66) | add | 25 |
| 3 | occiput | ell | | c (0, 8, -70) r (52, 40, 22) | add | 25 |
| 4 | midface | ell | | c (0, -30, 38) r (55, 60, 52) | add | 22 |
| 5 | temple | ell | +/- | c (52, 14, 30) r (18, 34, 40) | add | 20 |
| 6 | sideFace | ell | +/- | c (43, -48, 14) r (15, 46, 36) | add | 18 |
| 7 | zygoma | ell | +/- | c (46, -20, 54) r (22, 14, 22) yaw 35 | add | 18 |
| 8 | zygArch | ell | +/- | c (58, -16, 18) r (9, 12, 30) | add | 16 |
| 9 | malar | ell | +/- | c (36, -34, 56) r (22, 26, 24) | add | 20 |
| 10 | buccal | ell | +/- | c (36, -66, 44) r (20, 22, 26) | add | 18 |
| 11 | ramus | cap | +/- | a (42, -82, 12) b (60, -24, -2) r 9 to 8 | add | 14 |
| 12 | mandible | cap | +/- | a (42, -84, 14) b (14, -102, 78) r 9 to 10 | add | 14 |
| 13 | chin | ell | | c (0, -100, 80) r (23, 13, 12) | add | 10 |
| 14 | muzzle | ell | | c (0, -62, 66) r (30, 22, 26) | add | 14 |
| 15 | submental | ell | | c (0, -84, 42) r (32, 12, 38) | add | 14 |
| 16 | neck | cap | | a (0, -85, -6) b (0, -160, -6) r 52 to 56, sx 1.07 | add | 14 |
| 17 | nape | ell | | c (0, -92, -45) r (38, 40, 16) | add | 18 |
| 18 | sternomastoid | cap | +/- | a (55, -50, -28) b (16, -190, 36) r 6 | add | 12 |
| 19 | browRidge | cap | +/- | a (12, 17, 92) b (46, 19, 82.5) r 8 | add | 12 |
| 20 | glabella | ell | | c (0, 14, 94) r (12, 9, 9) | add | 8 |
| 21 | lateralRim | cap | +/- | a (48, 16, 76) b (50, -12, 65) r 6 | add | 10 |
| 22 | infraorbital | ell | +/- | c (30, -20, 72) r (16, 9, 10) | add | 10 |
| 23 | orbit | ell | +/- | c (31.5, 0, 88) r (18, 13, 12) | sub | 8 |
| 24 | lidBall | ell | +/- | c (31.5, 0, 74) r (13.9, 13.9, 13.9) | add | 5 |
| 25 | dorsum | cap | | a (0, 3, 89) b (0, -30, 110) r 5 to 7 | add | 8 |
| 26 | tip | ell | | c (0, -38, 110.5) r (9, 8, 8.5) | add | 6 |
| 27 | ala | ell | +/- | c (11.5, -41, 96) r (6, 6.5, 7.5) yaw 25 | add | 5 |
| 28 | columella | cap | | a (0, -43.5, 109) b (0, -48, 93) r 3.3 | add | 3 |
| 29 | noseSide | cap | +/- | a (6, -4, 85) b (13, -36, 90) r 5 | add | 10 |
| 30 | nostril | ell | +/- | c (7, -46.5, 99) r (3.2, 3.6, 6.5) yaw 32 | sub | 2.5 |
| 31 | upperLipA | cap | +/- | a (0, -64, 93) b (12, -64.3, 91) r 4.4 to 4.1 | add | 6 |
| 32 | upperLipB | cap | +/- | a (12, -64.3, 91) b (21, -66.5, 85.5) r 4.1 to 3 | add | 6 |
| 33 | upperLipC | cap | +/- | a (21, -66.5, 85.5) b (25, -68, 80.5) r 3 to 2 | add | 6 |
| 34 | tubercle | ell | | c (0, -65, 94.5) r (5.5, 3.6, 4.2) | add | 3 |
| 35 | lowerLipA | cap | +/- | a (0, -72.8, 91.5) b (11, -72.5, 89.5) r 5.4 to 5 | add | 6 |
| 36 | lowerLipB | cap | +/- | a (11, -72.5, 89.5) b (20, -70.5, 85) r 5 to 3.4 | add | 6 |
| 37 | lowerLipC | cap | +/- | a (20, -70.5, 85) b (25, -68.8, 80.5) r 3.4 to 2 | add | 6 |
| 38 | philtrum | cap | | a (0, -50, 97) b (0, -60, 99.5) r 2.6 | sub | 3 |
| 39 | mouthA | cap | +/- | a (0, -67.9, 97.4) b (10, -68.1, 95.6) r 1.8 | sub | 2 |
| 40 | mouthB | cap | +/- | a (10, -68.1, 95.6) b (19, -68.5, 89.8) r 1.8 | sub | 2 |
| 41 | mouthC | cap | +/- | a (19, -68.5, 89.8) b (25.5, -68.8, 86.5) r 2 | sub | 2.5 |
| 42 | mentolabial | cap | +/- | a (0, -84, 94.5) b (16, -83, 87) r 4 | sub | 6 |

To add while tuning (each small, each judged in a capture): lateral lid hooding (ell
c (42, 9, 82) r (9, 4, 6), add, k 4); tear trough (cap a (17, -9, 82) b (34, -17, 79) r 3, sub,
k 6); alar crease (cap a (15, -34, 92) b (20, -44, 90) r 1.6, sub, k 3); soft-triangle facet;
laryngeal bump (ell c (0, -128, 46) r (9, 12, 6), add, k 8).

Known weak spots of the starting table, in the order to fix them: cheeks 2 to 3 mm too hollow
for the age (raise `malar` and `buccal`); brow ridge 1 mm too heavy; the columella-to-lip corner
is abrupt; mouth corners need their pocket.

Evaluate global primitives first (1 to 18) and the rest only inside a bounding sphere of
`radius + k + 4 mm`, so an average sample costs about 15 primitives.

### 2.3 Asymmetry

`headSdf(p) = sculpt(p - warp(p))`, with `warp(p)` the sum of the rows in 1.5, each
`shift * exp(-|p - centre|^2 / sigma^2)`. The warp is part of the field, so geometry, normals,
bakes and collision tests all agree.

### 2.4 Head shell (skin, scalp and neck in one grid)

**Rays.** Column angle `theta` (0 at the front, positive toward +x), row parameter in two parts:

- Part A (cranium, face, under the chin): origin `C0 = (0, +10, -5)`, elevation from +90 deg
  down to -62 deg. Direction `(sin(theta) cos(e), sin(e), cos(theta) cos(e))`.
- Part B (under the jaw and the neck): the origin slides from `C0` straight down to
  `(0, -165, -6)` while the elevation eases from -62 deg to 0 deg (both with the same
  smoothstep), ending on a horizontal ring at the neck-bone height.

For each ray, march from 260 mm outside inward to the first surface (outside-in, so overhangs
resolve to the visible sheet), then bisect to 0.01 mm.

**Density.** Columns follow the density `1 + 3.0 exp(-(theta / 0.72)^2)` (about 1.7 mm apart on
the nose, 7 mm at the back). Part A rows follow `1 + 2.5 exp(-((e + 20 deg) / 30 deg)^2)`
(about 1.6 mm from brow to chin). The column count is odd so one column is the midline; the
seam at `theta = +/-pi` is welded.

**Relax.** Eight passes of: move every vertex toward the average of its four grid neighbours
(factor 0.5), then put it back on the surface with one Newton step along the SDF gradient
(step clamped to 2 mm). Pinned: the pole, the last ring (kept on the plane y = -165) and the lid
margins. Window-border vertices belong to the shell and move with it; the patch reads their
final positions. The relax evens out the stretched quads on the nose flanks, wings and jaw
underside.

**Attributes** (per vertex): `position`, `normal` (normalised SDF gradient, central difference
0.2 mm), `uv`, `skinIndex/skinWeight`, `aAO` = 1 (the shared rider shader multiplies by it; the
face carries its own occlusion), and `aSkin` (4 normalised bytes):

- x: curvature, `clamp(laplacian(sdf) / 2, 0, 0.25 per mm) / 0.25`, sampled with a 1.5 mm stencil;
- y: thickness, `clamp(t / 20 mm, 0, 1)`, where `t` is the distance along `-normal` to the far
  side of the field (march up to 20 mm);
- z: ambient occlusion, five SDF taps along the normal at 2, 5, 10, 18 and 30 mm, plus analytic
  occluders: the cowl's upper turn, the goggles and strap on the brow, the hair volume (6.4);
- w: micro-detail strength (0 on lips, lids, ears and scalp; 1 on nose and cheeks; 0.7 forehead).

**Skinning.** The same ramps as `torsoW` in riderMesh.js, by rest height in rig space: chest to
neck over 1.44 to 1.50, neck to head over 1.50 to 1.56, head above. The old neck sweep stays
where it is, inside the new neck, and deforms with it.

**Levels of detail.** Each level runs the same pipeline at its own resolution (no dependency
between levels; the UV mapping is the same function at every level):

| Level | Columns x rows (A + B) | Relax passes | Eye windows |
|---|---|---|---|
| 0 | 145 x (89 + 24) | 8 | patches, 92 sectors |
| 1 | 73 x (45 + 12) | 6 | patches, 46 sectors |
| 2 | 37 x (23 + 6) | 2 | none: the eye is painted (3.2) |
| 3 | 19 x (12 + 3) | 0 | none; built synchronously at start-up |

### 2.5 Eyes: sockets, lids, patches

Per eye, the **lid frame**: origin at the eye centre; `alpha` is the angle toward the outer
corner, `beta` the angle up; a direction is
`fwd cos(beta) cos(alpha) + out cos(beta) sin(alpha) + up sin(beta)` with `fwd` turned 4.5 deg
outward from +f.

**Margins** (radians). With `t = (alpha - alpha_m) / (alpha_l - alpha_m)`, inner corner
`alpha_m = -1.25`, outer corner `alpha_l = +1.21`:

```
canthal line   beta_c(t) = mix(-0.057, +0.108, t)
upper margin   beta_u(t) = beta_c(t) + 0.31 * pow(sin(pi * pow(t, 0.86)), 0.62)
lower margin   beta_l(t) = beta_c(t) - 0.43 * pow(sin(pi * pow(t, 1.18)), 0.80)
```

At the pupil this gives +4.5 mm and -5.4 mm on the lid surface; the upper lid's highest point
is a little toward the nose, the lower lid's lowest point a little toward the ear. The left eye
uses 0.295 and 0.41.

**Window.** In the shell, the quads covering x from 9 to 56 and y from -17 to +20 are removed
(snap the window to grid lines that also exist at level 1). Its border vertices stay.

**Patch.** A ring grid with one sector per border vertex. Ring 0 is the margin: for each sector,
the margin point at the same polar angle about the fissure centre, placed by shooting from the
eye centre onto the SDF (the lid ball laterally, the canthal skin medially). Rings 1 to 8 (4 at
level 1) run out to the border, spaced 0.8 mm at the margin growing to the shell's spacing.
Start them by blending margin and border positions, then run the relax of 2.4 on the patch: it
pulls the rings down into the sulcus under the brow and round the brow's lower edge. (Rays from
the eye centre cannot see past the brow; closest-point projection can.)

**Lid rim** (three more rings inside ring 0, giving the lid its thickness):

| Ring | Distance into the opening | Radius from the eye centre | Role |
|---|---|---|---|
| R1 | 1.0 mm | 13.2 | rounded edge, lash roots |
| R2 | 1.6 mm | 12.3 | waterline (flat, wet, pink) |
| R3 | 2.0 mm | 11.6 | hidden inside the eyeball |

R3 ends *inside* the eyeball, so the lid meets the eye along a clean intersection, never a gap
and never two coincident surfaces. At the inner corner (t < 0.12) the rim wraps the caruncle
instead (an ellipsoid 5 x 3.5 x 3 at (16.6, -0.8, 79.5), skin material, wet).

**Lid motion** (no bones). Each patch vertex carries `aLid = (blinkAngle, squintAngle, eye)`,
with eye = -1 on vertices that do not move. In the vertex shader, before skinning:

```
angle = aLid.x * uBlink[eye] + aLid.y * uSquint
q = rotate(position - eyeCentre[eye], canthalAxis[eye], angle)
q *= max(1.0, (12.35 + corneaBulge(normalize(q), uGaze[eye])) / length(q))   // ride over the cornea; not ring R3
position = eyeCentre[eye] + q;  normal = rotate(normal, canthalAxis[eye], angle)
```

- `canthalAxis`: the direction from inner to outer canthus, through the eye centre. Vertices
  near the corners sit close to the axis and barely move, as real lids do.
- `blinkAngle`: upper-lid vertices rotate down to `beta_l(t) + 0.035`, weighted
  `(1 - ring / 6)^1.3` from the margin to ring 6 (the skin above unfolds); lower-lid vertices
  rise by 0.035 with the same weight. Rim rings take the margin's angle.
- `squintAngle`: at full squint the lower margin rises 2.2 mm and the upper drops 1.8 mm
  (fissure 10 to 6 mm).
- `corneaBulge(d, gaze) = 1.1 mm * (1 - (rho / 6.2)^2)^2` for `rho` < 6.2 mm from the gaze axis.

Lashes and the eye shader's lid shadow use the same uniforms, so they follow the lid.

**Eyeballs.** Two small meshes parented to the head bone (so a gaze change is a rotation of the
mesh, no shader work), named `caller-eye` so the own-shadow pass keeps skipping them. A sphere
of radius 12.0 covering the front 110 deg (24 x 12 quads at level 0, 12 x 6 at level 1), with
the corneal bulge above. No eyeball mesh at levels 2 and 3.

### 2.6 UV layout (one atlas for every skin texture)

Origin bottom-left. `wrapS` repeats (the shell's seam is at the back of the head).

| Island | Rectangle (u0, v0, u1, v1) | Mapping |
|---|---|---|
| Head shell | (0, 0.28, 1, 1) | u = column fraction (so the face gets about half the width), v = 1 - 0.72 * row fraction |
| Eye patch, right / left | (0, 0, 0.215, 0.13) / (0.225, 0, 0.44, 0.13) | alpha from -1.45 to +1.35 across, beta from -0.80 to +0.90 up; rim rings mapped just inside the margin curve |
| Ear, right: lateral / medial | (0.455, 0, 0.615, 0.26) / (0.62, 0, 0.70, 0.26) | planar in the ear frame (2.7) |
| Ear, left: lateral / medial | (0.715, 0, 0.875, 0.26) / (0.88, 0, 0.96, 0.26) | same |

At 1024 the face has about 3 texels per mm, lids 5, ears 4. Dilate every island 8 texels. The
left-side islands are baked from their own 3D positions, not mirrored.

### 2.7 Ears

A separate field `earSdf` per side in the **ear frame**: origin at the canal, `(±71, -10, -9)`;
`b` along the ear's long axis `(0, 0.966, -0.259)` (tilted back 15 deg); `a` toward the back of
the head; the whole ear swung out 25 deg about `b` (right ear 28 deg and 2 mm higher).
Coordinates `(a, b)` in mm on the ear plane:

| Part | Shape |
|---|---|
| Plate | flattened ellipsoid, 1.6 mm half-thick, outline from b +31 to -33 and a -8 to +26 |
| Helix | capsule chain r 2.3 to 1.6: (3, 6) to (-6, 18) to (6, 31) to (26, 10) to (22, -14), fading into the lobe at (12, -22) |
| Antihelix | chain r 2.4: (8, -14) to (15, 0) to (13, 12), then two crura to (10, 24) (broad) and (2, 15) (sharp) |
| Scapha | groove 3 wide, 1.5 deep, between helix and antihelix |
| Concha | subtract an ellipsoid at (5, -2), 9 x 11, 12 deep; the canal is a 6 mm dark hole at (0, -3) |
| Tragus | flap at (-3, -5), 7 x 5, standing 5 mm out over the canal |
| Antitragus | bump at (7, -15); notch between it and the tragus at (1, -12) |
| Lobe | pad at (5, -25), 16 x 17 x 5, joined to the cheek at (-4, -28) |

Mesh: a polar grid centred in the concha (48 sectors at level 0, 24 at level 1), projected onto
the field from both sides (a lateral sheet of 14 rings and a medial sheet of 8), sharing the
outer ring on the rim. The ear overlaps the head shell by at least 2 mm along its root; the
junction is hidden in the crease and darkened in both occlusion bakes. Level 2 is a 60-triangle
flap; level 3 has no ear.

### 2.8 Budgets

| Level | Used at (head to camera) | Skin tris | Eyes, lashes, brow cards | Hair tris | Total |
|---|---|---|---|---|---|
| 0 | under 2.2 m | 38,000 | 1,700 | 9,600 | 49,000 |
| 1 | 2.2 to 12 m (the game camera) | 9,600 | 400 | 1,400 | 11,400 |
| 2 | 12 to 45 m | 2,100 | 0 | 500 | 2,600 |
| 3 | beyond 45 m (riding) | 500 (hair included) | 0 | 0 | 500 |

The current head is 34,000 to 42,000 triangles at every distance under 25 m and 26,000 beyond,
so the game camera gets cheaper on every tier.

### 2.9 Fit with the existing rig and costume (nothing may clip)

The costume code is not edited, so the head must stay inside what is already built round it.
Each line is a test (2.11) with the numbers copied from riderMesh.js:

| Neighbour | Rule |
|---|---|
| Face wrap (storm) | Nose tip f <= 120; lips f <= 104; chin f <= 100. |
| Storm hood | Skull inside the hood ellipses by 6 mm or more (breadth <= 154, back f >= -102). |
| Goggles over the eyes | Inside each cup's footprint (centre (+/-32, +6), 43 x 34) no skin in front of f = 104; the brow and nose root may seat up to 3 mm into the cup's back edge. |
| Goggles on the brow, strap | Hair under the strap band at most 10 mm above the scalp; at most 12 mm under the two cups (footprints centred (+/-32, +89)); see 6.5. |
| Cowl, upper turn | For rig y from 1.47 to 1.57: neck half-width <= 60 (the cowl's inner surface is at 65.6), back no further than rig z = +0.060 (cowl at +0.0616; trim the `nape` row if this is tight), front no further than rig z = -0.055. |
| Cowl against the chin | Below rig y = 1.545 the chin and jaw underside may rest in the cowl, but no skin vertex may pass outside the cowl's outer surface, at rest or at full head pitch. Above rig y = 1.55 (lower lip) no cowl vertex is in front of the skin. If this fails, move the chin, not the cowl. |
| Horn at the lips | Lip line within y -68 +/- 4 and f <= 100, so the existing horn pose still meets the mouth. |
| Hands and old neck | The face palette is derived from the body's `COLORS.skin` (3.1), passed in, not redefined. |

### 2.10 Hooks into riderMesh.js (the complete list; each is one line, no reformatting)

1. Import `createCallerFace` from `./face/face.js`.
2. After `const mats = createMaterials();` and the far-shadow block:
   `const face = createCallerFace(ctx, { skeleton, bones: { chest: iChest, neck: iNeck, head: iHead }, headBone: B.head, shared: mats.shared, env: mats.env, riderShader, farShadow, palette: COLORS });`
   It returns `null` when disabled (`?face=legacy`, or any failure to start), and then nothing
   below changes behaviour.
3. The opening brace of the old head block (`{` before "Head surface, denser where the face
   is") becomes `if (!face) {`.
4. The opening brace of the old hair block becomes `if (!face) {`.
5. Before `bakeAO(...)`: `if (face) occluderParts.add(face.occluderGeometry(), { color: COLORS.skin, skin: iHead });`
   so the collar and cowl still receive the head's occlusion.
6. After the skinned meshes are built: `face?.attach(rig);`
7. `meshOf.hair.visible = ...` gains a guard (`if (meshOf.hair)`), followed by
   `face?.setWear(cowlOn, gogOn);`
8. After `const depthMats = new Map([...]);`:
   `if (face) for (const [m, d] of face.depthMaterials) depthMats.set(m, d);`
9. In `update`, after `updateEnv();`: `face?.update(dt, sunVis, preview);`
10. In `dispose`: `face?.dispose();`
11. In `wearState`: `if (preview?.bare) { out.cowl = false; out.goggles = false; }` (captures of
    the bare face in a storm).

`face.attach` adds stable Mesh objects once (placeholder geometry first); later only their
geometry, textures and visibility change, so the list of shadow meshes collected by riderMesh
stays valid. Each face mesh keeps one material object for its lifetime (a tier change edits
defines and textures, it does not replace the object), so the depth-material map of hook 8 stays
correct. The face reads the camera, `ctx.world`, `ctx.quality` and the head bone itself; it
needs nothing else from the rider. For the performance track: `face.forceLod(n | null)` and
`face.setLodBias(k)` let the rider's own level-of-detail logic drive the head.

### 2.11 Tests (`tests/face-*.test.js`, pure modules only)

- `face-landmarks`: every surface landmark of 1.3 within 2 mm of `headSdf` (warp off) and
  within 3.5 mm with the warp on; the proportions listed under the tables.
- `face-mesh`: per level, vertex and triangle counts within 5% of 2.8; no quad whose normal
  disagrees with the SDF gradient; no quad smaller than 0.15 of its neighbours' median area;
  the midline column has x within 1.3 mm of 0; window borders match the patch's outer ring.
- `face-envelope`: every row of 2.9.
- `face-lids`: at blink 0, 0.5 and 1 no lid vertex is nearer the eye centre than the eyeball
  plus corneal bulge plus 0.3 mm, except ring R3; closed lids meet within 0.4 mm.
- `face-anim`: section 8 timings; frozen state never blinks; gaze stays inside its limits;
  the same seed gives the same sequence.
- `face-textures` (at 256): no NaN; nose redder than forehead; lips inside the lip mask; mean
  albedo within 6% of `COLORS.skin`; stubble only where the beard map allows; the hair atlas
  keeps its alpha coverage in every mip (6.3).
- `face-hooks`: the anchor strings that `faceMaterials.js` replaces exist in a shader produced
  by `riderShader` (so an edit to the rider shader fails a test instead of a capture).

## 3. Textures (baked in code)

### 3.1 Palette (sRGB), derived from the body palette passed in

| Zone | Colour | From |
|---|---|---|
| Reference (neck, behind the ear) | `#8d6a54` | `COLORS.skin` |
| Tanned (forehead, cheeks) | `#86624c` | reference x (0.95, 0.92, 0.90) |
| Ruddy (nose, cheekbones, ears) | `#946350` | 60% toward `COLORS.skinRuddy` |
| Under the eye | `#7a584b` | cooler, thinner skin |
| Lids | `#835a49` | |
| Lips / lip line / dry flakes | `#7b4a40` / `#55302b` / `#9a7468` | from `COLORS.lip` |
| Waterline, caruncle | `#9a5e55` | |
| Beard shadow / stubble hair | `#6b5546` / `#2a1f18` | from `COLORS.stubble` |
| Brows / lashes | `#241a13` / `#1a130e` | from `COLORS.brow` |
| Hair root / mid / bleached tip | `#2c221c` / `#3a2c22` / `#5a4636` | `COLORS.hair`, `COLORS.hairTip` |
| Dust | `#b79a6a` | `COLORS.sandDust` |
| Sclera centre / corners / veins | `#cfc5b6` / `#b9a091` / `#a8685c` | from `COLORS.sclera` |
| Iris outer / mid / collar / limbus | `#3b2616` / `#5a3a1f` / `#6e4a26` / `#1c120b` | from `COLORS.iris` |
| Pupil | `#0c0907` | `COLORS.pupil` |

Nothing is pure black or white. Work in linear light while baking; encode once at the end.

### 3.2 Maps

| Map | Channels | Content |
|---|---|---|
| `faceAlbedo` (sRGB) | RGB | see below |
| `faceNormal` (linear) | RG tangent normal, B cavity, A roughness | see below |
| `skinMicro` (linear, tiling every 16 mm) | RG normal, B cavity | pores |
| `eyeMap` (sRGB) | RGB | iris disc and sclera (5.2) |
| `hairAtlas` (linear) | R strand id, G coverage, B root-to-tip, A tangent shift | section 6.3 |
| `skinLut` (linear, 64 x 32) | RGB | pre-integrated diffuse (4.2) |

Every texel finds its 3D point and normal by interpolating the level-0 mesh through the UV
mapping of 2.6; every mask below is a function of that 3D point, so islands agree at their seams.

**Albedo layers, in order:**

1. Zones: the palette above blended with smooth masks built from the landmarks (Gaussian and
   smoothstep falloffs of 8 to 25 mm). Paler under the jaw and on the neck; a tan line where the
   cowl sits.
2. Goggle tan: inside the two goggle footprints and the bridge, 6% lighter and less red, with a
   12 mm soft edge.
3. Mottle: low-contrast red and yellow blotches (3 to 8 mm, +/-3%), finer capillary speckle on
   nose and cheeks.
4. Sun freckles: about 120 spots of 0.4 to 1.6 mm over the nose bridge and upper cheeks, 6 to
   14% darker.
5. Lips: vermilion inside the border curve (Cupid's bow from the landmarks), darker along the
   lip line, paler dry flakes at the centre of the lower lip, a slightly lighter rim just above
   the upper border.
6. Beard shadow and stubble: density 0.7 per mm2 on chin, upper lip and jaw line, 0.3 on the
   lower cheeks fading out by y -35, 0.4 under the jaw; bare patches beside the lower lip.
   Each hair is a stroke 0.8 to 1.4 mm long along the growth direction (down on the cheeks,
   down-and-out on the chin, sideways on the upper lip).
7. Brows: about 420 hairs per side, 5 to 10 mm long. Shape: starts at x 9.5 (9 mm tall, hairs
   pointing up), runs nearly straight to the arch at x 38 (y +23.5), tail to x 53 (y +19.5)
   thinning to 3 mm. Upper-edge hairs lean out and up, lower-edge hairs out and down. An 18%
   soft tint under the hairs so the brow still reads at 6 m.
8. Lash line: a dark line along the upper margin (for levels where lash cards are off).
9. Hairline: a density field from bare skin to full cover across a 14 mm band, jagged by
   +/-5 mm and +/-1.5 mm noise, with single hairs (6 to 12 mm strokes along the groom) thinning
   out toward the skin. Temples recede; sideburns taper to y -12. Full cover is dark with
   strand streaks. No straight edge anywhere.
10. Weathering: crow's feet (3 to 4 lines, 6 to 10 mm, each side), two faint broken forehead
    lines, one faint frown line (right), fine lines under the eyes, the cheekbone scar (paler,
    slightly raised).
11. Dust: ochre at 15 to 25% in the creases beside the nose, round the wings, in the ear's
    concha, along the hairline and in the brows.
12. Painted eye, inside the two eye windows of the head island only: sclera, iris, lid line
    and lashes as seen from the front. Used by levels 2 and 3, which have no eye geometry.

**Normal, cavity, roughness:** build one height field per island (mm) from: wrinkles (valleys
0.05 to 0.25 deep), vertical lip creases (0.15 deep, 0.7 to 1.4 apart, converging on the lip
line), lid creases, sharper philtrum columns and alar creases, stubble and brow hairs as tiny
bumps, hairline hairs, the scar. Normal = its gradient, scaled by the island's metres per texel
(from the 3D positions), so slopes are true to size. Cavity = the high-passed height.
Roughness by zone, with +/-0.05 noise so no area has one flat value:

| Zone | Roughness |
|---|---|
| Nose, forehead centre | 0.46 to 0.50 |
| Cheeks, chin | 0.56 |
| Under the eye, lids | 0.50 |
| Lips (creases glossier) | 0.42 (0.30 in creases) |
| Beard area | 0.62 |
| Ears, neck | 0.60 |
| Scalp under hair | 0.80 |
| Waterline, caruncle | 0.12 to 0.15 |
| Dust | +0.08 |

**Micro tile:** cellular pores 0.15 to 0.3 mm with fine connecting creases; the shader scales
its strength by `aSkin.w` and fades it with distance (4.4).

### 3.3 Sizes, where the bake runs, time budget

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| `faceAlbedo` | 512 | 1024 | 1024 | 2048 |
| `faceNormal` | 512 | 512 | 1024 | 2048 |
| `skinMicro` | none | 128 | 256 | 256 |
| `eyeMap` | 128 | 256 | 256 | 512 |
| `hairAtlas` | 512 x 256 | 512 x 256 | 1024 x 512 | 1024 x 512 |
| `skinLut` | none | yes | yes | yes |

Everything bakes in `faceBake.worker.js` (a module worker, created the way
`world/textures.js` creates its worker), with the same pure functions as the fallback when
workers are unavailable (run in slices of at most 8 ms per frame).

| Stage | Where | Budget on the owner's machine |
|---|---|---|
| Level 3 head with vertex colours (placeholder) | main thread, at creation | 15 ms |
| First bundle: levels 1 to 3, hair level 1, all maps at 256 | worker | 400 ms |
| Level 0 geometry, hair level 0 | worker | 700 ms |
| Full-size maps for the tier | worker | 900 ms (Ultra: + 1.5 s) |
| Uploads | main thread, one resource per frame | 12 ms each |

The main thread never does more than 15 ms of face work in one frame. The placeholder is about
8,000 field samples, so `headSdf` must run without allocating and with the bounding-sphere
skip of 2.2 (about 1 microsecond a sample); if it still misses 15 ms, coarsen level 3. The worker logs each
stage's milliseconds when the debug API is on; record them in `docs/notes/face.md`. On a
quality change the worker bakes the new sizes; nothing is re-baked on the main thread.

## 4. Skin shading

`MeshStandardMaterial` on every tier, patched in `onBeforeCompile`: first by the rider's own
`riderShader(mat, shared, { key })` (own shadow map, far terrain shadow, fog and cascades come
with it), then by `faceMaterials.js`. Fog stays on; no tone mapping or colour encoding in the
material (the post pass does both). No sheen, no clear coat, no emissive.

### 4.1 What replaces the stock direct light

After `#include <lights_physical_pars_fragment>`, define `RE_Direct_Skin` and point `RE_Direct`
at it (`#undef` then `#define`). Inside, for each light:

```
float sh = gCSelf * gCMain;                               // own map x sun cascade, set by riderShader
vec3  Lc = sh > 0.001 ? directLight.color / sh : gCSun;    // the unshadowed light
vec3  shT = pow(vec3(sh), vec3(0.72, 1.18, 1.50));         // red-shifted penumbra
vec3  diff = skinDiffuse(dot(N, L), curvature) * shT;      // 4.2
float aA = pow2(clamp(rough * 1.20, 0.08, 1.0));           // broad lobe
float aB = pow2(clamp(rough * 0.60, 0.06, 1.0));           // tight lobe
float spec = 0.85 * D_GGX(aA, NoH) * V_GGX_SmithCorrelated(aA, NoL, NoV)
           + 0.15 * D_GGX(aB, NoH) * V_GGX_SmithCorrelated(aB, NoL, NoV);
vec3  F = F_Schlick(vec3(0.028), 1.0, VoH);
reflectedLight.directSpecular += Lc * sh * NoL * spec * F * cavity * mix(1.0, ao, 0.7);
reflectedLight.directDiffuse  += Lc * diff * albedo * RECIPROCAL_PI * (1.0 - F) * mix(1.0, ao, 0.35);
```

`albedo` is `material.diffuseContribution`, `N` the mapped normal, `rough` the roughness after
4.3. Point lights (the beacon) run through the same function with `sh = 1`.

### 4.2 Subsurface approximation

- **Pre-integrated diffuse** (Medium and up): `skinDiffuse = texture(skinLut, vec2(NoL * 0.5 + 0.5, curvature))`.
  The table is baked in the worker by integrating a clamped cosine against the six-Gaussian
  skin diffusion profile round a ring of radius r:
  variances (mm2) 0.0064, 0.0484, 0.187, 0.567, 1.99, 7.41 with RGB weights
  (0.233, 0.455, 0.649), (0.100, 0.336, 0.344), (0.118, 0.198, 0), (0.113, 0.007, 0.007),
  (0.358, 0.004, 0), (0.078, 0, 0); row v maps to `1/r = 0.25 v` per mm. Curvature comes from
  `aSkin.x`, times `uSssScale` (1 near, fading to 0 by 12 m, so nothing pops).
- **Low tier**: `skinDiffuse = saturate((NoL + w) / (1.0 + w))` with
  `w = vec3(0.30, 0.12, 0.06) * (0.5 + 2.0 * curvature)`.
- **Red-shifted shadow edge**: `shT` above. The own shadow map's filter is about 13 mm wide on
  the face, which is the right width for the bleed.
- **Coloured occlusion**: ambient light is multiplied by `pow(vec3(ao), vec3(0.55, 0.85, 1.0))`,
  so creases go warm, not grey.
- **Thin-part back-lighting** (ears, nostril wings, lid edges; High and Ultra with the shadow
  test, Medium without, Low off), only where thickness < 12 mm:

```
vec3  T = exp(-thickness_mm * vec3(0.30, 0.75, 1.10));     // 4 mm ear: (0.30, 0.05, 0.01)
float back = saturate(0.35 + dot(-nWorld, uCLightW));
float lit  = callerSelfAt(thickness_m + 0.003, 1.0, 6.0) * gCMain;   // is the far side in the sun?
reflectedLight.directDiffuse += gCSun * T * back * lit * albedo * (0.6 * RECIPROCAL_PI);
```

- **Fuzz** (High and Ultra): `uCSky * 0.035 * pow(1.0 - NoV, 4.0)` added to the diffuse, so a
  cheek against the sky has a soft edge instead of a clay outline.

### 4.3 Normals and roughness

Replace `<roughnessmap_fragment>` and `<normal_fragment_maps>`: read `faceNormal` once
(RG to a unit normal, B cavity, A roughness), add the micro tile's RG scaled by `aSkin.w` and
by a footprint fade (`1 - smoothstep(0.25, 0.6, fwidth(microUv) * tileTexels)`), then widen the
roughness by the normal's screen-space variance
(`rough2 += min(0.5 * (dot(dx, dx) + dot(dy, dy)), 0.18)`) so highlights do not sparkle at range.

### 4.4 Behaviour under the game's lights (what "correct" means)

| Light | Must look like |
|---|---|
| Noon sun | Lit skin at 0.55 to 0.75 of the luminance of lit sand beside it. Shadow side at 0.22 to 0.38 of the lit side, never under 0.15. A warm band 2 to 4 mm wide along the terminator and along cast-shadow edges. Highlights on forehead, nose and cheekbone are broken by pores and at most 1.6 times the lit skin around them. |
| Golden hour | Lit side warm (red at least 1.25 times green). A low sun within 60 deg behind an ear makes its rim glow red-orange. |
| Open shade | Cool from above, warm from the sand below: the underside of nose, chin and brow is warmer than the forehead. Colour stays; nothing goes grey. |
| Night (ring light) | Cool and low, still skin: red not below 0.9 of blue. No part of the head is self-lit. |
| Beacon | The side toward the beacon takes its teal; the far side stays on the ring light; highlights are teal. |
| Storm | Flat ochre light, low contrast, the face (where visible) still modelled. |

Exposure, fog and the far terrain shadow are the game's own; the face only has to stay inside
the same pipeline as the leathers beside it.

## 5. Eyes

Natural dark brown. No emissive term, no rim trick, nothing that makes them brighter than the
skin round them except the catch-light of a real light.

### 5.1 Geometry and placement

Eyeball radius 12.0, centres (+/-31.5, 0, +74), iris 11.8 across, corneal bulge 1.1. Rest gaze:
at a point (0, -40, +1500) in H: 1.2 deg of convergence each and 1.5 deg down. Eyes set this
deep, this size and this far apart are what removes the "stuck on" look; do not enlarge them.

### 5.2 `eyeMap` and shading

The shader works from the eyeball's own object-space position (no UV attribute): angle from the
optical axis, and the direction round it.

- **Sclera**: off-white, warmer and darker toward the corners, 12 to 18 thin branching veins
  from the corners toward the iris at 12 to 20% contrast. Wrapped diffuse (0.3).
- **Limbus**: the iris edge is a 0.5 mm soft gradient with a darker ring (60%) just inside it,
  never a hard circle.
- **Iris**: 180 radial fibres with noise, darker crypts between 0.35 and 0.6 of the radius, a
  lighter ragged collarette at 0.35, a dark pupil edge, two small darker flecks in the right
  iris only. Shaded with a concave normal (tilted about 15 deg toward the axis), so the side
  away from the light is the brighter one.
- **Pupil**: radius `uPupil` of the iris, 0.26 in daylight to 0.46 at night (driven by
  `uNight` and shade); the fibres stretch with it.
- **Cornea**: High and Ultra use `MeshPhysicalMaterial` with a clear coat (roughness 0.04) on
  the smooth bulged normal, reflecting the rider's environment texture, and refract the view ray
  to the iris plane 2.4 mm below the apex (`mix(v, -n, 0.28)`). Medium uses a parallax offset;
  Low paints the iris on the surface with one tight highlight (roughness 0.12).
- **Lid shadow** (all tiers, analytic): darken by the angular distance below the upper margin,
  `0.45` at the margin to `1.0` at 0.30 rad, and a weaker band above the lower margin and at
  the corners, using the margin functions of 2.5 shifted by the current blink and squint.
  This shadow does more against "doll eyes" than any other single term.
- **Wet line**: the waterline ring R2 and the caruncle have roughness 0.12 to 0.15, which
  gives the thin bright line along the lower lid. No extra transparent mesh.
- **Catch-light cap**: the corneal highlight is clamped to four times the radiance of a white
  diffuse surface facing the same light (`4 * lightColor / pi`), so bloom never turns it into
  a halo.

### 5.3 Lashes

Cards on ring R1, rotating with the lid. Upper: 14 cards per eye, 5 wide x 8 long, three
segments curving down-and-out then up; lower (Ultra): 9 cards, 4 x 4.5. Colour `#1a130e`, no
specular. Level 1 keeps the upper lashes as one 6-quad strip; further out the baked lash line
takes over.

## 6. Hair, brows, lashes

### 6.1 Parts

1. **Scalp undercoat**: the hairline and scalp painted into the skin maps (3.2, layer 9). Gaps
   between cards show dark strands, never skin.
2. **Clump cards**: curved strips carrying whole locks from the hair atlas.
3. **Strays**: thin single-strand cards that break the outline at crown, nape and over the ears.
4. **Brow cards** (High and Ultra, level 0): 14 per side, 9 x 5 mm, standing 1 to 1.5 mm off the
   skin, so the brow has an edge in profile.

### 6.2 Groom

- Whorl at the crown, at (+6, on the scalp, f -50). Hair flows away from it: forward over the
  top into a fringe swept 25 deg toward his right, down-and-back at the sides, down at the back.
  Each card's direction is jittered +/-20 deg.
- Length: fringe and top 50 to 70 mm, crown 45 to 60, sides 25 to 35, nape 20 to 30, sideburns
  6 to 10.
- Volume above the scalp: top 22 to 28 mm, back 18 to 22, sides 12 to 16, nape 8 to 10.
- Hairline: trichion at y +72, level to x +/-38, receding at the temples to (+/-52, +66), down
  in front of the ear as a sideburn to y -12, round the ear 6 mm clear of its root, ragged at
  the nape (centre y -60, corners y -70). The fringe falls onto the forehead in three or four
  separate locks, none below y +45, none touching the brows.
- Colour: root to mid to tip from the palette, the bleached tip on the top layer only, each card
  +/-8%; a 5 to 10% ochre dusting on upward-facing cards.

### 6.3 Cards and the atlas

Each card follows a quadratic curve: root 2 mm under the scalp, a control point lifted off the
scalp (6 to 10 mm in the base layer, 12 to 18 in the middle, 18 to 26 on top), a tip that droops
with gravity. Every point is kept at least 1.5 mm outside `headSdf` and 2 mm outside `earSdf`.
Width 12 to 22 mm at the root, 60% at the tip; **three vertices across with the middle raised
12% of the width** (a shallow arch, not a flat strip); up to 25 deg of twist.

| Level | Cards | Segments x quads across | Tris |
|---|---|---|---|
| 0 | 170 base, 150 middle, 100 top, 60 strays | 5 x 2 | 9,600 |
| 1 | 110 base, 110 top (1.4 times wider) | 3 x 1 | 1,400 |
| 2 | far cap (the scalp pushed out by the volume, lumpy, strand-textured) plus 24 outline cards | | 500 |
| 3 | none: the level-3 head carries the hair volume and colour | | 0 |

Atlas: 4 x 2 tiles. Three dense clumps (70 to 90 strands, full at the root, tips splitting into
3 to 5 points), two medium locks (35 to 50), one wispy (15 to 20), one of single strays (4 to 6),
one strip of lashes and brow hairs. Strands are tapered polylines; edges ramp over about three
texels. Channels as in 3.2 (coverage is in G so the same texture works as the `alphaMap` of
the shadow-pass depth material). Build the mip chain by hand and rescale each mip's coverage so
the fraction of texels above 0.5 matches mip 0, or the hair thins with distance.

### 6.4 Shading and transparency

- **Normals**: `normalize(mix(normalize(p - (0, 20, -10)), cardNormal, 0.3))`, the same for
  both faces of a card. The mass shades as one volume; a card never lights as a flat plane.
- **Lighting** (`RE_Direct_Hair`, strand-tangent based): wrapped diffuse (0.35) on that normal;
  two tangent-shifted highlights, `T' = normalize(T + N * (shift + atlas.a - 0.5))`: a weak
  near-white one (shift -0.08, exponent 90, 0.06) and a broad one in the hair's own colour
  (shift +0.12, exponent 22, 0.35 x 1.6 x albedo). Low keeps only the broad one.
- **Depth in the mass**: per-vertex occlusion from 0.45 at the root to 1.0 at the tip (times 0.6,
  0.8, 1.0 for base, middle, top) on both ambient and direct light, in place of card-on-card
  shadowing.
- **Own shadow**: hair reads the Caller's shadow map with a 12 mm bias and a 6-texel filter
  (replace the rider shader's `callerSelf(...)` call for this material), so cards do not stripe
  each other; it still casts its cut-outs onto the forehead and shoulders through its depth
  material (coverage test at 0.4).
- **Rim**: `pow(saturate(dot(V, -L)), 4.0) * (1 - coverage)` in a warm tint, for the halo
  against a low sun.
- **Edges, no blending and no sorting**: High and Ultra use alpha-to-coverage with the
  sharpened alpha `(a - 0.5) / max(fwidth(a), 1e-4) + 0.5` (the scene target is 4x
  multisampled there). Low and Medium have no multisampling: alpha test at 0.5 with the
  threshold dithered by interleaved-gradient noise only inside the 0.25 to 0.75 band. Depth is
  written, so fog, ambient occlusion and shadows all work unchanged.
- **Level change**: High and Ultra cross-dither hair levels over 0.25 s; Low and Medium switch
  at a distance where the difference is under a pixel.

### 6.5 Goggles in the hair

The goggles and strap are existing geometry and do not move; the hair is groomed round them.

- Under the strap band (the existing path, +/-9 mm): hair pressed to at most 10 mm.
- Above and below the band the hair bulges to its full volume, and three or four locks (front
  left, both sides) fall *over* the strap's upper edge, so the strap is bedded in hair, not
  floating on a helmet.
- Under the two cups on the upper forehead: hair at most 12 mm; a 22 to 26 mm fringe round them,
  so the cups sit in a nest; two or three thin locks come out below the cups onto the forehead.
- Behind the ears the strap passes under the side hair.
- The strap and cups are occluders in the hair's and the forehead's occlusion bakes (a dark
  contact line where they press).
- With the goggles over the eyes (riding), the brow copy is hidden by the rider as today; the
  pressed band stays (it reads as hair flattened by the strap). At the back, hair at eye level
  is at most 20 mm so the lowered strap is not buried.
- With the storm hood up the hair is hidden, as today.

## 7. Levels of detail and quality tiers

Distances are head to camera, with 15% hysteresis. Shader terms fade with distance before a
level changes, so the change itself is a sub-pixel move of the outline.

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Level 0 (close-up) | never | under 1.5 m | under 2.2 m | under 2.6 m |
| Level 1 | to 10 m | to 12 m | to 12 m | to 14 m |
| Level 2 | to 35 m | to 45 m | to 45 m | to 55 m |
| Level 3 | beyond | beyond | beyond | beyond |
| Diffuse | wrap | pre-integrated | pre-integrated | pre-integrated |
| Penumbra tint, coloured occlusion | yes | yes | yes | yes |
| Specular lobes | 1 | 2 | 2 | 2 |
| Micro pores | no | under 1.5 m | yes | yes |
| Back-lit ears and wings | no | no shadow test | yes | yes |
| Fuzz, specular anti-alias | no | no | yes | yes |
| Eye | painted iris, lid shadow | + parallax | + cornea coat, refraction, reflection | same |
| Lashes | strip | upper cards | upper cards | upper and lower |
| Brow cards | no | no | yes | yes |
| Hair highlights / edges | 1 / dithered test | 2 / dithered test | 2 / alpha-to-coverage | same |
| Hair level cross-dither | no | no | yes | yes |

Level 3 (the riding distance, 60 to 150 m, a head 3 to 8 pixels tall) is 500 triangles with
vertex colours and Lambert-level lighting: no textures, no eyes.

Cost against today, by tier:

- **Low** draws 11,400 head triangles at the game camera instead of 34,000 or more, with two
  texture reads and no sheen lobe: cheaper than now in every view.
- **Medium** adds the table read, a second lobe and (close up only) the pore tile. At the game
  camera the head covers under 0.1% of the frame, so the cost is noise; in a close-up it must
  stay within the 10% allowance. If the performance track measures more, drop the pore tile on
  Medium first, then level 0.
- **High and Ultra** carry everything.

The tier comes from `ctx.quality.preset`, re-read on `quality:change` (swap defines, textures
and distances; one program per tier, keyed in `customProgramCacheKey`).

## 8. Animation hooks (no bones added, no rig rebuild)

All driven by `faceAnim.js` from `face.update(dt, sunVis, preview)`; the controller reads the
head bone's world rotation, `ctx.world` and the camera itself. Everything stops at level 2 and
beyond.

| Hook | Behaviour |
|---|---|
| Blink | Every 2.2 to 6.5 s (mean 4). Close 70 ms, hold 30 ms, open 130 ms. 12% are doubles (second after 180 ms). Extra blinks: on a head turn faster than 2 rad/s and on the `horn:sound` event. Rate x1.8 in wind above 0.6 or a storm warning, goggles up. |
| Gaze darts | A new target every 0.8 to 3.5 s within +/-6 deg sideways and +/-3 deg up or down, weighted to the centre; 30% are 1 to 2 deg. Travel in 40 to 60 ms. Limits +/-22 deg and +/-14 deg. |
| Look direction and head turn | The existing head yaw and pitch stay as they are. The eyes add the lead: when the head starts to turn, the eyes go first (up to 12 deg in 60 ms), then counter-rotate with the head's measured rotation so the gaze holds its target while the head catches up, then re-centre. |
| Squint | Target = the largest of: sun in the eyes (`smoothstep(0.55, 0.92, dot(gaze, sunDir))`, sun above the horizon, `sunVis`, not at night, goggles up); day glare 0.15 when the sun is above 30 deg and he is not in shade; wind 0.5 at strength 0.95 when facing into it; storm warning up to 0.7. Eased in at 3 per second, out at 1.5. |
| Pupil | 0.26 to 0.46 with night and shade, eased over 1.5 s. |
| Breathing | The body's breath channel already moves chest and head. The face adds, on High and Ultra at level 0, a 0.35 mm flare of the nostril wings on the in-breath (a per-vertex weight along the normal) and, when stamina is under 25%, the lips part by at most 1.2 mm onto the dark groove. Optional; last in the build order. |

Debug: `ctx.debug.face = { set({ blink, squint, gaze: [yawDeg, pitchDeg], pupil, lod, tier, freeze }), state(), ready }`.
`freeze: true` stops random blinks and darts; every capture sets it.

## 9. Captures (`tools/views/look-face.json`)

Every view: the usual key-release and camera-restore prelude from `tools/views/caller.json`;
`ctx.debug.caller.preview({})` (standing idle) unless noted; `ctx.debug.face.set({ freeze: true })`;
then a camera pinned to the **head bone** each frame (`ctx.debug.caller.rider.sockets.head`), so
idle sway never changes the framing: camera = head centre + head rotation x
(`sin(az) cos(el)`, `sin(el)`, `-cos(az) cos(el)`) x distance, looking at the head centre
(the bone's local point (0, 0.095, 0)).

`az` is the camera's angle from straight ahead, positive toward his right. `sun` is the angle
between where he faces and the sun's bearing (`player.yaw = sunYaw + sun`; positive puts the sun
on his right). Place (420, 220) unless noted. Capture at `quality=high` unless noted.

| View | Time | sun | az / el | Dist, fov | Extra |
|---|---|---|---|---|---|
| `face-front` | 0.40 | +35 deg | 0 / 0 | 0.62 m, 30 | |
| `face-34-right` | 0.40 | +35 | +40 / +5 | 0.66, 30 | lit side |
| `face-34-left` | 0.40 | +35 | -40 / +5 | 0.66, 30 | shadow side |
| `face-profile-right` | 0.40 | +50 | +90 / 0 | 0.62, 30 | |
| `face-profile-left` | 0.40 | +50 | -90 / 0 | 0.62, 30 | |
| `face-below` | 0.40 | +35 | +15 / -35 | 0.60, 32 | |
| `face-golden` | 0.70 | +25 | +30 / +3 | 0.75, 30 | |
| `face-golden-backlit` | 0.715 | +185 | +50 / 0 | 0.75, 30 | sun behind him, striking the back of the right ear |
| `face-noon` | 0.50 | +30 | +25 / +3 | 0.75, 30 | |
| `face-shade` | 0.68 | +10 | +30 / +3 | 0.75, 30 | place (120, 0), the butte shade of `caller-shade` |
| `face-night-beacon` | 0.03 | | +30 / +3 | 0.75, 30 | place (-2873, 3067); `ctx.debug.lightBeacon('rib-lantern')`; he faces 25 deg off the spire at (-2880, 3057) |
| `face-night-open` | 0.03 | | +30 / +3 | 0.75, 30 | ring light only |
| `face-storm-wrapped` | 0.60 | +30 | +35 / +3 | 0.80, 30 | `ctx.debug.storm(75, 0)`, settle 12 |
| `face-storm-bare` | 0.60 | +30 | +35 / +3 | 0.80, 30 | the same with `preview({ bare: true })` |
| `face-ride` | 0.66 | +50 | +35 / +5 | 1.2, 32 | `preview({ mode: 'ride', saddle: true })`, goggles down |
| `face-gamecam` | 0.68 | | | | default camera, walking (as `caller-game-cam`) |
| `face-gamecam-front` | 0.68 | +40 | +30 / +8 | 5.0, 50 | the game's distance, from the front |
| `face-30m` | 0.70 | +40 | +30 / +2 | 30, 30 | |
| `face-eyes-macro` | 0.40 | +35 | +12 / 0 | 0.30, 24 | look at the eye line |
| `face-ear-macro` | 0.70 | +140 | +95 / 0 | 0.32, 26 | raking light across the right ear |
| `face-hair-top` | 0.45 | +40 | +160 / +40 | 0.9, 32 | crown, strap, goggles |
| `face-blink` | 0.40 | +35 | +12 / 0 | 0.30, 24 | `set({ blink: 1 })` |
| `face-squint` | 0.70 | 0 | +20 / 0 | 0.45, 26 | facing the low sun |
| `face-lod1-close` | 0.40 | +35 | +25 / +3 | 0.9, 30 | `set({ lod: 1 })` |
| `face-low` | 0.40 | +35 | +25 / +3 | 1.2, 30 | `ctx.settings.set('quality', 'low')` |
| `face-medium` | 0.40 | +35 | +25 / +3 | 0.75, 30 | `ctx.settings.set('quality', 'medium')` |

Capture three or four at a time, never two runs at once. The "before" pictures are the existing
`caller-head-*` captures in the integration worktree's `shots/`.

### Pass / fail (what a reviewer must be able to see)

| View | Pass when |
|---|---|
| `face-front` | One eye-width between the eyes. Iris cut by the upper lid, touching the lower; no white above or below it. A shadow under each upper lid on the eyeball. Nose with a narrow root, a tip, two wings and two dark nostril slivers. Lips with a border, a bow and a darker line between. Brows made of hairs. The two halves are not mirror images (brow height, mouth corner, nose tip). No straight hairline. |
| `face-34-right` | Cheekbone, the hollow under it and the jaw line read as three planes. The far eye sits in its socket behind the nose root. The nose wing has a crease. Highlights are speckled by pores, not smooth bands. |
| `face-34-left` | The shadow side keeps colour and form; a warm band runs along the terminator on cheek and nose. No black areas. |
| `face-profile-*` | Forehead, a dip at the nose root, a bridge with a faint hump, tip, an under-nose that turns back to the lip, upper lip, lower lip, a fold, a chin that comes forward to within 12 mm of the lips' plane. The lid has thickness and lashes that leave the margin. The cornea bulges past the white. The ear shows rim, inner ridge, bowl, tragus and lobe, and spans brow to nose base. Left and right ears differ slightly. |
| `face-below` | Two nostril openings with depth, the columella between; the underside of the jaw is a plane tucked behind the jaw line; nothing pokes through the cowl. |
| `face-golden` | Warm lit side; long soft shadow of the nose; hair shows a broad highlight band and separate locks, with soft tips. |
| `face-golden-backlit` | The ear's rim and the nostril wing glow red-orange; the hair has a thin bright halo with single strands in it; the face in shade is still readable. |
| `face-noon` | Brow shadows fall over the upper lids without turning the sockets into black holes; a small catch-light in each eye with no halo; forehead not shiny. |
| `face-shade` | Cool forehead, warmer under the nose and chin; lips and cheeks still redder than the forehead. |
| `face-night-beacon` | Teal on the beacon side only; eyes have a small teal catch-light and are not brighter than the skin beside them. |
| `face-night-open` | Dim, cool, modelled. Eyes dark with at most a pin-point highlight. Nothing glows. |
| `face-storm-wrapped` | Hood, wrap and goggles with no skin, hair or lash poking through; the strip of skin between them is shaded like skin. |
| `face-storm-bare` | Flat ochre light, face still modelled, eyes narrowed. |
| `face-ride` | Goggles seated on brow and nose root with no skin through the lenses; strap bedded in the hair. |
| `face-gamecam` | From behind: the hair is a soft mass of locks with strays in the outline; ears visible at the sides; no card edges, no flicker when walking. |
| `face-gamecam-front` | At 5 m it reads as a person: eyes, brows, nose shadow, mouth, stubble tone. Nothing sparkles. |
| `face-30m` | Head, hair and face tone read correctly; no dark hole or bright dot where the eyes are. |
| `face-eyes-macro` | Fibres in the iris, a soft dark limbus, veins toward the corners, a wet line on the lower lid, a pink inner corner, lashes as separate hairs, lid edge with visible thickness. No gap and no shimmer between lid and eye. |
| `face-ear-macro` | Every ear part of 2.7 picked out by the raking light; a dark canal; the thin rim warmer than the plate. |
| `face-hair-top` | Whorl and flow visible; the strap pressed into the hair with locks over it; no bald gaps; no parallel strips. |
| `face-blink` | Lids closed along one clean line, lashes together, the cornea's bulge showing through the lid, no eyeball visible through it. |
| `face-squint` | Fissure visibly narrower than in `face-front`, lower lid raised; eyes still read as eyes. |
| `face-lod1-close` | The same person as level 0: proportions, eyes and hairline unchanged, only softer. |
| `face-low`, `face-medium` | The same person on each tier. Low may lose pores, back-light and soft hair edges; it may not lose the lids' shadow, the colour zones or the brows. |

## 10. Build order and traps

### 10.1 Order (largest visible gain first; each step ends with its captures and a commit)

1. **Sculpt and shell.** `faceSpec`, `faceSdf`, the head shell at all levels, the hooks of 2.10,
   the level-3 placeholder, the worker, the envelope and landmark tests. Vertex-colour zones
   only, eye windows filled with closed lids for now. Captures: `face-front`,
   `face-profile-right`, `face-below`, `face-storm-wrapped`, `face-ride`. This alone removes the
   wedge nose, the ball jaw and the sphere skull.
2. **Eyes.** Patches, lids with rims, eyeballs at the right size and depth, lid shadow, a first
   iris. Captures: `face-front`, `face-eyes-macro`, `face-34-right`.
3. **Albedo.** Zones, lips, brows, stubble, hairline, painted far eye, occlusion.
   Captures: `face-front`, `face-gamecam-front`.
4. **Skin shader.** Diffuse table, penumbra tint, two lobes, normal and roughness maps, no
   sheen. Captures: `face-34-left`, `face-noon`, `face-shade`, `face-night-open`.
5. **Hair.** Atlas, cards, normals, highlights, edges, goggles seat, far cap.
   Captures: `face-gamecam`, `face-hair-top`, `face-golden`.
6. **Ears and back-light.** Captures: `face-ear-macro`, `face-golden-backlit`.
7. **Eye finish and motion.** Cornea, refraction, limbus, wet line, lashes, blink, darts, squint.
   Captures: `face-blink`, `face-squint`, `face-eyes-macro`.
8. **Tiers and levels.** Distances, cross-dither, Low and Medium checks.
   Captures: `face-low`, `face-medium`, `face-lod1-close`, `face-30m`.
9. **Finish.** Pores, wrinkles, dust, scar, asymmetry warp, brow cards, fuzz, the tuning list in
   2.2, breathing. Captures: the full list once; `docs/notes/face.md`.

If time runs out, steps 1, 2, 3 and 5 carry most of the read; 4 is what stops it looking like
clay.

### 10.2 Traps

- **Uncanny symmetry.** A mirrored face reads as a mask. Keep the warp of 1.5, seed noise over
  the whole face, never mirror a texture island. But keep it under 1.5 mm: more reads as injury.
- **Doll eyes.** Causes, in order of damage: no lid shadow on the eyeball; white visible all
  round the iris; eyes too large or too far apart; pure white sclera; a hard iris edge;
  parallel, unmoving gaze; a highlight with a bloom halo. Each has a rule above.
- **Plastic or clay skin.** One roughness value, highlights not broken by cavity, no colour
  zones, sheen. Also the opposite error: too much red bleed makes wax. The bleed belongs in the
  terminator and shadow edges only; lit skin keeps its albedo.
- **Lids.** Never two surfaces at the same depth: the rim ends inside the eyeball, the visible
  lid is at least 0.35 mm above it, closed lids ride 0.3 mm over the cornea. Rotate lids about
  the eye (2.5); a straight-line morph cuts through the cornea halfway.
- **Hair cards catching hard light.** Flat card normals, 1-bit edges, equal widths and lengths,
  cards shadowing each other in stripes, a highlight per card. The rules in 6.3 and 6.4 exist
  for each of these. Check mip coverage or the hair thins at 5 m.
- **Sculpt.** Blend radii too large melt the face; too small give a skull (the first scratch
  render was a skull until the soft-tissue rows 5 to 10 went in). Judge in profile and
  three-quarter, not from the front.
- **Wrap.** Rays from one centre cannot see under the brow; that is why the eye patch is
  relaxed onto the field and not shot from the eye. Check for folded quads after every change
  to the table.
- **Seams and mips.** Dilate islands; bake from 3D position so both sides of a seam agree; keep
  wrinkles from crossing an eye-window border.
- **Colour space.** Albedo and eye map are sRGB; everything else is linear. Bake in linear.
- **Captures.** Freeze blinks and darts; pin the camera to the head bone.
- **Main thread.** Create the meshes once with placeholder geometry; swap buffers later. Never
  add a mesh after start-up, never compile a new program mid-game except on a tier change.
- **The mouth.** Closed, no teeth. Do not open it beyond 1.2 mm; there is nothing behind it.
- **The cowl.** The chin rests in it by design. If skin shows through the cloth, the chin is
  wrong, not the cloth.

### 10.3 Originality check (before the last commit)

The face is built from the numbers in this file and procedural noise, with no photograph, scan
or likeness as reference at any stage. Before finishing, look at `face-front`,
`face-34-right` and `face-profile-right` together and ask whether the face calls to mind a
specific actor, public figure or game or film character. If it does, change the features that
cause it (brow shape, nose tip, jaw width, hair fall) until it does not, and say so in
`docs/notes/face.md`. No blue or lit eyes, no nose or mouth apparatus, no moulded suit details
near the neck.
