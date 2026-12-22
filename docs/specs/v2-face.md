# The Caller's face, round 2 (v2/face)

The owner looked at the rebuilt head and was still not satisfied ("the face also"). This spec says
what is wrong in the live face, why (file and function), and how to fix it, in the order that
helps the picture most. It builds on `docs/specs/face-realism.md` (the first spec; its frame,
palette and module layout still hold) and `docs/notes/look-face.md` (what round 1 built).

Hard rules, unchanged: all art is procedural, made in code; the face is an invented individual
and must not resemble a real person, an actor, or a character from any film or game; no nose or
mouth apparatus; no glowing or solid-colour eyes; the costume of `docs/specs/character-direction.md`
stays (goggles on the brow, cowl bunched at the neck).

Ownership: work only in `src/player/head/`, `tests/face-head.test.js`, `tools/views/` and
`docs/`. `src/player/riderMesh.js`, `src/player/body/*` and `cloth.js` belong to v2-motion. The
head attaches through the existing hooks (`head?.attach(rig)`, `head?.update(dt)`,
`head?.dispose()`). Section 7 lists two changes that need riderMesh.js: write them as exact
patches in `docs/notes/v2-face.md` under "For integration", do not make them.

Frame used everywhere below: H, millimetres, origin on the midline at the eye line, x to his
right, y up, f forward (`headSdf.js`).

## 0. What the captures show

Captured on 720669f at High, 1600 x 900: front, three-quarter both sides, profile both sides,
below, eyes macro, ear macro, hair from above, noon, golden hour, backlit, shade, night, storm
wrap, riding, level 1 close, game camera front and back, 30 m. Numbers come from probing the
field and the level 0 and level 1 meshes in Node.

| Feature | What reads as fake | Evidence |
|---|---|---|
| Skull, jaw | Jaw is a V in plan, chin is a 50 mm knob with a cliff each side; reads pointed and long | at y -100 the surface drops from f 83 (x 25) to f 65 (x 30) |
| Brow | Heavy shelf low over the eye; a permanent scowl | brow 7.5 mm in front of the lid only 14 mm above the pupil |
| Eye socket | Hollow above the lid and a trough under it: gaunt | f 82 to 84 above the lid, lid at 87; f 82.9 at (30, -12) |
| Inner corner, nose root | Torn dark shapes under the brow; a long sliver from each inner corner down the nose; a rectangle of different sharpness round each eye | level 0 face: 207 slivers (aspect over 8), 422 triangles facing against their normals, 919 triangle centres more than 0.8 mm off the field (worst 5 mm), clustered at (+-8..16, -8..8) |
| Nose | A tube stuck on the face, not a pyramid: vertical walls, bulb tip, wings too wide; stepped in three-quarter view | 20 mm drop between x 5 and x 10 at y -30; alar width 37 |
| Under the nose | Smeared dark blobs seen from below | rays from the head centre graze the underside |
| Mouth | Pursed "duck" lips standing off the face, a torn dark crack for the lip line, a hole at each corner | lips 7 to 11 mm proud of the cheek at the corners; the groove is 2.8 mm wide on a 1.6 mm (L0) and 3.2 mm (L1) grid |
| Chin, mentolabial | Lower lip is a shelf over a deep groove | groove 10 mm behind the lower lip |
| Cheeks | Flat, then hollow beside the muzzle | cheek apex f 85 |
| Eyes | Small, set wide, staring; bright flat whites; thick red lower rim; no lashes; no blink | fissure 27 mm, 36 mm between the inner corners (1.34 eye widths) |
| Brows | Blocky, stair-stepped hairs | hairs 0.15 mm wide on a map with 4.3 texels per mm |
| Ears | Flat fins swung far out, pointed top, sharp edges | swing 25 and 28 degrees, polygon helix, single sheet |
| Skin | Even orange-brown clay; hard terminator; no highlight breakup; a pale mask round the eyes; pepper-dot stubble | roughness 0.56 flat, one specular lobe, saturated albedo |
| Hair | Flat hard-edged cards with comb-tooth ends, patchwork of card tints, a painted spike for a sideburn, bare notch over the ear, blocky dark paint on the neck | 480 wide cards, alpha test, hairline table |
| Neck, scarf | Chin and a long lit throat stand in front of the cowl while riding; reads as a huge jaw | head pitched 0.5 to 0.75 rad in the ride layer; no under-jaw shadow |
| Game camera | From behind the head is a dark cap: fine. From the front at 6 m the dark mouth notch and brow shelf still read | `face-gamecam-front` |

## 1. The target person

A man of about thirty who lives outdoors: lean but well fed, calm, a little tired round the eyes,
not stern. Soft oval face with a firm but not sharp jaw. Warm brown, weathered skin with real
colour variation. Dark brown eyes under relaxed lids. A straight nose of medium width with a
soft tip that leans 1 mm to his left. Medium-full lips, closed lightly, corners level. Low,
soft, slightly uneven brows. Two days of stubble. Short dark tousled hair. One small scar on his
right cheekbone (kept, quieter). Nothing about him should make a viewer think of a named person;
when a capture does, change the nose tip, brow arch and lip shape first.

### 1.1 Proportions (targets; tolerance 1 mm unless said)

Head: vertex y +116, chin (menton) y -114, height 230; eye line at y 0, so the eyes sit at
50.4% of the head height (pass: 48 to 52%). Breadth 152 at y +30. Cheekbone width 143 at
y -20. Jaw width 110 to 116 at y -88 (0.77 to 0.81 of the cheekbone width). Chin 46 wide at
y -104, running into the jaw without a step.

Thirds of the face: hairline y +70 to brow y +18 (52, partly under the goggles), brow to nose
base y -49.5 (67), nose base to chin y -114 (64.5). The lower two must be within 4 mm of each
other.

Eyes: pupil centres at x +-31 (62 apart). Inner corner at x +-16.3, outer corner at x +-45.8:
eye width 29.5, 32.6 between the inner corners, ratio 1.10 (pass: 1.00 to 1.15). Five eye
widths (147.5) span the face at eye level (145). Outer corner 2 mm higher than the inner.
Opening 10.5 mm high at rest. Upper lid covers 1.5 to 2 mm of the iris, the lower lid just
touches it: no white above or below the iris at rest. Visible iris 11.8 across.

Brow: hair centre line at y +21 at its head (x 12), +24 at the arch (x 38), +20 at the tail
(x 52); the left brow 1 mm lower. Brow surface at the pupil line 5 mm in front of the cornea
(f 92), not 7.5. Glabella 4 mm in front of the nasion (pass: 3 to 5).

Nose: nasion (y +3, f 96.5), tip (y -38, f 118), nose base (y -49.5, f 94.5); length 52,
tip 23.5 in front of the base. Width across the wings 34 (x +-17), equal to the gap between
the inner eye corners within 2 mm. Ridge 12 to 13 wide; side walls slope at 50 to 65 degrees
to the cheek and meet it by x 23 at y -30. Nostrils are slanted ovals seen from below; from
the front only a 1 mm dark sliver each.

Mouth: lip line at y -68.5 in the middle and y -69 at the corners; corners at x +-25 (width
50, under the inner edges of the irises). Upper red lip 7 high at the two peaks (x +-5.5),
6 in the dip between; lower red lip 9.5. Nose base to lip line 19, lip line to chin 45.5.
In profile: upper lip f 97.5, lip line f 94.5 to 95, lower lip f 96.3, groove under the lip
f 91 at y -85 (5 behind the lower lip, not 10), chin point f 92.2 at y -100. Corners at f 84
(10.5 behind the middle), and the skin 5 mm outside the corner within 3 mm of it in depth.

Cheeks: apex (x 40, y -24) f 87.5; under the eye (30, -12) f 84 to 85, so the lower lid runs
into the cheek with a dip of at most 1.5 mm; beside the mouth (x 32, y -68) f 82.

Ears: top at y +16, bottom at y -46 (62 long, 33 wide), tilted back 15 degrees, standing 18 to
20 mm off the skull at the helix (swing 20 degrees right, 22 left), right ear 2 mm higher.

## 2. Faults, causes and fixes, worst first

### 2.1 Seams, folds and stretched triangles (blocker)

**Cause A, the grid is shot from one point.** `headMesh.js buildHead` shoots every vertex along a
ray from `C0 = (0, 10, -5)`. Wherever the surface is near parallel to those rays (nose side
walls, nose root beside the inner eye corner, underside of the nose, under the brow, under the
chin) neighbouring rays land far apart or cross, and eight relax passes do not untangle them.
That is the 422 inverted and 207 sliver triangles and the "torn brow", "stepped bridge" and
"smear under the nose". Measured, not inferred.

**Cause B, the eye patch is a second mesh with a second UV island.** `buildEyePatch` cuts a
rectangle out of the grid and fills it with rings whose UVs come from lid angles
(`ISLANDS.eye`, `uvOf`). Positions and normals match on the border (checked: 427 duplicated
positions, normal difference 0), but the two sides sample different texels at different
densities (4.3 per mm on the shell, down to about 1 per mm where the nose wall is seen edge-on
from the eye centre), with different mip levels and separately differenced normal-map borders.
The border runs down the nose wall at x 13. That is the light line down each side of the
bridge and the rectangle of different sharpness round each eye. (The matching positions and
normals are measured; that the island change is what draws the line is inferred from the
texel densities and from where the line sits. Confirm by the fix.) Sectors are matched to the
margin by arc length across a border that is itself folded (cause A), which gives the slivers
fanning from the inner corner.

**Cause C, sub-grid CSG grooves.** The lip line, mouth pocket, alar crease, philtrum and nostril
are subtractive rows 2.8 to 6 mm wide in `headSdf.js ROWS`; the grid samples them as a row of
pits, and `fieldAO` turns each pit into a dark blot (the torn mouth crack).

**Fix: one continuous, conforming grid. No patch, one skin island.**

1. *Shrink-wrap instead of a ray fan.* Add `envelope(x, y, f)` to `headSdf.js`: the 18 global
   rows plus one nose ellipsoid `c (0, -24, 98), r (17, 32, 22)`, all unions with k 30, minus
   12 mm (a smooth shell 12 mm outside the head with no concavity deeper than 3 mm). For grid
   node (theta, elevation): find the envelope point on the ray from C0 (part B: from the
   sliding origin, as now), then march from there along minus the envelope gradient to the
   first hit of `headSdf` (reuse `shootInward` with that origin and direction, start 0, march
   inward up to 40 mm; on a miss fall back to the old ray). Rays now reach the underside of the
   nose and chin and the brow soffit square on.
2. *Relax everything, then project.* Keep the Laplacian relax on the surface (L0 12 passes, L1
   8, L2 3), with nothing excluded except pinned vertices (below), then a final
   `projectToSurface(q, 3, 2)` on every vertex (from the save branch; without it the relaxed
   nose planes sit up to 1 mm off the field).
3. *The eye opening is a hole in the grid whose rim is pinned to the lid margin.* No window, no
   rings. On the level 1 grid choose for each eye a block of M x 2 cells (M = 8 columns; level 0
   uses the same block as 2M x 4 cells, level 2 has no hole). Its boundary loop has 2M + 4
   vertices on level 1. Map the loop onto the lid margin: the two mid-side vertices are the
   inner and outer corners; the M + 1 vertices of the top edge lie on the upper margin at
   equal arc length between the corners, the bottom edge likewise on the lower margin (so the
   four block corners sit one step along the margins from the eye corners). Level 0 uses the
   same curve with twice the samples, so every level 1 loop vertex is a level 0 loop vertex.
   Pin the loop, then run 60 extra relax passes on the vertices within 6 level 1 cells of the
   block (weight falling to 0 at the edge of that sleeve). Rows above the eye now arc over the
   upper lid, rows below arc under the lower lid, and the row through the corners runs on to
   the nose and the temple: the edge flow of a hand-built face, with the blink needing no
   extra geometry. The hole's cells are simply not triangulated.
4. *Lid rim.* From the loop, extrude three rings into the opening as now (`RIM` in
   `buildEyePatch`), ending inside the eyeball. The rim rings get their own small strip island
   (the existing `ISLANDS.eye` rectangle, v across the rim, u along the loop). The margin
   vertices are duplicated for that island with identical position and normal. The only UV
   seam of the face is then the lid margin itself, where the lash line and the wet edge hide it.
   At both corners step the rim along the bisector of the two margins, never along beta alone
   (the fold noted in round 1).
5. *Margin curve.* Keep `marginBeta` for the height, but the corners leave the lid sphere:
   margin point = eye centre + `lidDir(a, b) * R(a)`, `R(a) = 13.9 + 2.8 * smoothstep(-0.85,
   -1.36, a) + 1.2 * smoothstep(1.0, 1.32, a)`, then `projectToSurface(m, 6, 1.5)`. Round the
   inner end with a 1.5 mm radius (a small lake, not a cusp); the outer end stays a point.
   Check the inner corner lands at x 16.3 +-0.7 and the outer at 45.8 +-0.7.
6. *Lip line as a pinned row* (save branch, read and judged sound): bend one grid row onto
   `lipLineY(|x|)` in the mouth columns, pin it during the relax, choose the row on the level 1
   grid so levels 0 and 1 share it. With 2.3 that row is the bottom of a smooth crease, so the
   mouth line is one clean edge loop at every level.
7. *Grooves.* No subtractive row narrower than three level 0 cells (4.5 mm). The lip line and
   alar groove become displacement or blends (2.3, 2.4). Coarse levels build with the remaining
   fine rows off (`setFine(false)` from the save branch: nostril, philtrum).
8. *Winding.* After building, flip any triangle whose face normal opposes the sum of its
   vertex normals (`orientEach`, save branch) and then assert there were none in the face box.
9. *Occlusion.* `fieldAO` stays per vertex, but clamp it to at least 0.75 on the red of the lips
   and smooth it once over the grid neighbours (3 x 3 box) so no single vertex is a blot.

Fallback if step 3 does not converge in a day: the save branch's patch laid out on the
bilinear shell with shell UVs (its `bil`, `locate`, `uvGrid`), which also removes the second
island. It keeps a ring inside a rectangle, so use it only as the fallback.

Borrow from `save/look/face` (read, not run): `mouthCrease`, `lipLineY`, the pinned lip row,
`setFine`, the final projection, `orientEach`, `headLids.js` (blink in the vertex shader,
`lidAmounts`), the lid weight attribute, the ear medial-sheet winding fix and root, eyeball
AO 0.62 and the darker sclera, `headHairAtlas.js` with hand-built mips, `headSkinMicro.js`. Do
not borrow its extra "noseRoot" relax box (a symptom fix for cause A). Its one failing test
was not identified; rerun the borrowed tests one by one.

Tests to add (`tests/face-head.test.js`), on levels 0 and 1, inside the face box
(|x| < 62, -92 < y < 42, f > 55):
- no triangle faces against the sum of its vertex normals;
- no triangle with aspect (longest edge squared over 2.31 x area) above 6; min angle 12 degrees;
- every triangle centre within 0.35 mm (L0) or 0.9 mm (L1) of the field; every vertex within 0.05;
- longest edge at most 2.5x the median edge of its level;
- the skin has exactly one UV island apart from the rim strips and ears; UV area over 3D area
  varies by less than 3x across the face box;
- levels 0 and 1 share the hole block and the lip row.

### 2.2 Sculpt: a softer, healthier head

All in `headSdf.js ROWS`. The table below was prototyped against the live field in a scratch
copy and measured; it has not been meshed or rendered. Tune the last millimetre against
captures, then update `LANDMARKS_MID` and `LANDMARKS_PAIRED` to section 1.1 (the old
mentolabial point moves 5 mm, brow, cheek, gonion and mouth corner 2 to 3 mm; the other
midline points stay within 2 mm). Do not touch cranium, forehead, occiput, temple, neck or
nape: the hood, goggles and strap fit them.

Replace or add (name, type, mirrored, geometry, op, k):

```
malar        ell 1  c [37,-30,59]       r [22,26,25.5]                +1 20
mandible     cap 1  a [46,-86,12]       b [36,-97,58]     ra 9   rb 10   +1 14
symphysis    cap 1  a [36,-97,58]       b [12,-102,80]    ra 10  rb 10.5 +1 14  (new; U-shaped jaw)
chin         ell 0  c [0,-100,79.5]     r [23,13,11.5]                +1 14
mentalis     ell 0  c [0,-86,77]        r [20,10,14]                  +1 8   (new; fills the groove)
browRidge    cap 1  a [12,20,90]        b [46,22,80.5]    ra 6.5 rb 6.5  +1 16
glabella     ell 0  c [0,17,91.6]       r [12,10,8.5]                 +1 10
infraorbital ell 1  c [30,-15,75]       r [17,10,10.5]                +1 10
orbit        ell 1  c [31,1.5,88]       r [18.5,12.8,11]              -1 12
lidBall      ell 1  c [31,0,74]         r [13.9,13.9,13.9]            +1 5
lidHood      ell 1  c [41,10,81]        r [8,3.5,5]                   +1 4
lidFold      ell 1  c [31,11.5,77.5]    r [13,5,8]                    +1 6   (new; full upper lid)
canthus      ell 1  c [18,-1,86]        r [3,2.6,4.5]                 -1 4   (new; inner-corner lake)
noseBody     cap 0  a [0,-3,88]         b [0,-36.5,103.5] ra 6.5 rb 9.8  +1 7   (new; the pyramid)
dorsum       cap 0  a [0,3,89.5]        b [0,-30,110]     ra 4.2 rb 5.4  +1 5
tip          ell 0  c [0,-38.5,109.5]   r [8.5,7.5,8.5]               +1 6
ala          ell 1  c [9.8,-41.5,96.5]  r [5.6,6,7.6] yaw 25          +1 6
columella    cap 0  a [0,-44.5,109.5]   b [0,-47.5,95.5]  ra 3.2 rb 3.2  +1 3
noseSide     cap 1  a [6.5,0,84.5]      b [13.5,-38,88.5] ra 5.5 rb 6.8  +1 12
nostril      ell 1  c [6.4,-45.2,100.5] r [3.1,3.7,5.0] yaw 28        -1 2
lipPad       ell 0  c [0,-57,78]        r [22,12,17]                  +1 8   (new; skin of the upper lip)
mouthPad     ell 0  c [0,-68.5,74]      r [31,16,17.5]                +1 9   (new; the curve of the teeth)
modiolus     ell 1  c [30,-70,73]       r [7,10,7]                    +1 8   (new; flesh outside the corner)
upperLipA    cap 1  a [0,-64.2,92.0]    b [11,-64.6,89.8] ra 4.0 rb 3.7  +1 6
upperLipB    cap 1  a [11,-64.6,89.8]   b [20,-66.6,85.6] ra 3.7 rb 2.8  +1 5
upperLipC    cap 1  a [20,-66.6,85.6]   b [25,-68.4,81.6] ra 2.8 rb 1.6  +1 4
tubercle     ell 0  c [0,-65,93.4]      r [5.5,3.6,4.2]               +1 4
lowerLipA    cap 1  a [0,-72.6,90.2]    b [10,-72.3,88.4] ra 5.0 rb 4.6  +1 6
lowerLipB    cap 1  a [10,-72.3,88.4]   b [19.5,-70.8,85.0] ra 4.6 rb 2.9 +1 5
lowerLipC    cap 1  a [19.5,-70.8,85.0] b [25,-69.2,81.6] ra 2.9 rb 1.6  +1 4
philtrum     cap 0  a [0,-51,97.2]      b [0,-58.5,99.4]  ra 2.3 rb 2.3  -1 4
mentolabial  cap 1  a [0,-85,99.5]      b [15,-84,92.5]   ra 3.2 rb 3.2  -1 7
```

Remove: `caruncle` (it becomes rim geometry and colour), `alarCrease`, `mouthA`, `mouthB`,
`mouthC`, `mouthPocket`. `EYE.cx` becomes 31. Row order matters (smooth unions are applied in
order): `symphysis` after `mandible`, `mentalis` after `chin`, `lidFold` and `canthus` after
`lidHood`, `noseBody` before `dorsum`, the two pads and `modiolus` after `nostril` and before
the lip rows.

Measured with this table (symmetric sculpt): jaw half-width at y -100 is 25.9 / 29.5 / 34.3 /
42.1 / 49 at f 85 / 80 / 75 / 70 / 60 (a U; was a V); chin point f 92.2; groove under the lip
f 91.3 (was 86.2); cheek apex f 87.5; under the eye (30, -12) f 84.2 (was 82.9); above the lid
(30, 10) f 86.3 (was 83); brow at the pupil line f 91 at y 18; nose wall at y -30 runs 106.9,
98.7, 96.4, 94.5, 92.4, 90.3, 88.9 at x 8, 11, 14, 17, 20, 23, 26 (was a 20 mm cliff); wing
half-width 16.7; nose base at y -50, f 94.4; inner-corner lake f 82 at x 17 to 20; the mouth
section at y -68.5 runs 97.4, 95.3, 92.5, 89.3, 86.4, 84.1, 82.4 at x 0, 11, 17, 23, 26, 29,
32 (no step at the corner; was 7 to 11 mm). Old landmarks against the new field: glabella 2.1
mm, stomion 1.8, mentolabial 5.0, all other midline points 1.0 or less. Still to tune:
glabella is 4.8 in front of the nasion (target 4); the ridge-to-wall turn at x 8 to 11 is 70
degrees (target 65 or less); the lip line (next section) and the inner-corner position were
not prototyped.

### 2.3 Mouth

Cause of the pursed look: the red lips are capsules sitting on a narrow `muzzle` ellipsoid with
nothing beside the corners, so they stand off the face like a tube; the line between them is a
1.4 mm CSG groove; `mouthPocket` punches a hole at each corner.

Fix:
- Volume from 2.2: the pads carry the lips on the curve of the teeth, the red lips rise 2 to 4
  mm from the pads and taper to 1.6 mm at the corners, `modiolus` fills outside the corner.
- The line: `mouthCrease(x, y, f)` added to the field (save branch form): an inward
  displacement `depth(ax) * exp(-(dy / 1.3)^2)`, `dy = y - lipLineY(ax)`,
  `lipLineY(ax) = -68.5 - 0.5 * (ax / 25)^2`, `depth = 2.6 - 1.2 * (ax / 25)`, faded with a
  smoothstep from ax 23.5 to 27.5. It has no rim and no pit. Expected profile: upper lip 98.3
  at y -64.5, line 94.8 at -68.5, lower lip 96.3 at -72.5.
- The corner tucks in: at ax 24 to 27 add a second, wider displacement, depth 1.2, sigma 3
  in both x and y, centred on (25.5, -69): a shallow dimple that turns the corner into the
  cheek instead of ending it.
- Closed softly, not pressed: the upper lip overlaps the lower by 0.5 mm in f at the middle;
  the painted line (`headTexture.js shadeSkin`, layer 5) is 0.9 mm wide, mixes 35% toward
  `lipLine` (was 50%), and has no height term (the geometry carries it).
- Lip colour: the red lip edge fades over 1.5 mm (was 0.6), strongest in the middle third,
  nearly skin-coloured for the last 4 mm before the corner. Men's lips are close to skin
  colour: mix 45% toward `lip` (was 70%).
- Cupid's bow: peaks at x +-5.5, dip 1 mm; his right peak 0.4 mm higher (asymmetry).
- Life (section 3): the lower lip moves 0.3 mm with the breath.

### 2.4 Nose

Cause: `dorsum` and `noseSide` are thin capsules with k 8 to 10 (a ridge tube with vertical
walls), `tip` is a ball, `ala` centres at x 11.5 with radius 6 (37 wide), `alarCrease` and
`nostril` are sub-grid cuts.

Fix: the 2.2 table (pyramid body, thin ridge on top, wings blended into the body, no crease
row). In addition:
- The alar groove is the blend valley between `ala` and `noseBody`; deepen it with paint only
  (occlusion 0.8, width 2 mm) if captures need it.
- Nostrils: geometry on level 0 only; on all levels paint the opening dark (`NOSTRIL` constant
  shared by field and maps, save branch) with a soft edge, colour 0x2a1612, never black.
- Tip: the warp row `[0, -38, 115, 14, -1.2, 0, 0]` stays (tip leans to his left).
- Soft specular on the tip and ridge comes from the maps (section 5), not from sharper shape.

### 2.5 Eye size and lid shape

Cause: `EYE.alphaM / alphaL` on a 13.9 mm sphere cannot be wider than 27 mm; the margins end
in cusps on the sphere; `orbit` cuts a deep socket (k 8) under a 7.6 mm brow capsule; the
`upper`/`lower` amplitudes leave a round opening.

Fix: margin curve of 2.1 step 5 (29.5 wide, corners off the sphere); `marginBeta` upper
amplitude 0.31 to 0.30 (right) and 0.295 to 0.285 (left), exponent 0.62 to 0.7 so the upper
lid's high point sits over the inner edge of the iris (a relaxed lid, not a round stare);
lower amplitude 0.43 to 0.36 and 0.41 to 0.345 with the low point under the outer edge of
the iris. Upper lid crease 4.5 mm above the margin at the middle, as geometry: a displacement
0.7 mm deep, sigma 1.0 mm, along `beta = up + 0.33` between the corners, fading before each
corner, plus `lidFold` above it. Lower lid: a 0.5 mm high, 3 mm wide roll just under the
margin (displacement, sigma 1.5) so the lid has an edge that catches light. Lid margin
thickness 1.6 mm (rim ring 1), skin-coloured, with the wet line only on rings 2 and 3 and no
wider than 0.8 mm: the thick red rim goes.

### 2.6 Brow softness

Cause: `browRidge` radius 7.6 at y 17 to 19, k 12; `glabella` ellipsoid proud of the nasion
by 5 mm; one painted frown line with a hard height step (a bright tick in the macro); brow
hairs painted at 0.65 texel width.

Fix: 2.2 table (ridge 3 mm higher, 1 mm thinner, softer blend). Drop the frown line's height
term to a third and widen it to 1.4 mm. Forehead lines: height 0.12 to 0.05, width 0.9 to 1.6.
Brows become hair cards over a soft painted under-layer (section 6).

### 2.7 Ears

Cause (`headMesh.js buildEar`, `earRelief`, `earFrame`): a single lateral sheet with a tube
relief, a six-point polygon helix (pointed top), swing 25 and 28 degrees, no thickness, hard
join to the head.

Fix: helix path as a Catmull-Rom through 10 points (round top); swing 20 and 22; helix rim
rolled (tube radius 2.6, with the lateral sheet curling 180 degrees round it into the medial
sheet so the edge has thickness); medial sheet wound outward and sunk 3 mm into the skull at
the root (save branch); at the front root, give the ear's first ring the normals and colour of
the nearest shell vertices and blend to the ear's own over 4 mm; occlusion in the concha 0.45,
colour redder by 8% on the helix top and lobe. Thin-part light: section 5.

## 3. Life

A new module `headAnim.js` (pure state machine, no allocation per frame), stepped from
`head.update(dt)`; it writes a few small uniforms in place. `ctx.debug.face.set({ freeze,
blink, squint, gaze: [yaw, pitch], pupil })` forces any of them; `freeze: true` (already
passed by every face view) holds blink 0, gaze rest, breath 0 so captures are repeatable.

- **Blink.** Interval drawn from 3 to 6 s (uniform), 12% chance of a double blink 180 ms
  later. A blink may start a large gaze shift, never interrupt one. Close 70 ms, hold 20 ms,
  open 110 ms (ease-out): 120 ms to and from closed around the hold, 200 ms in all. Upper lid
  does 86% of the travel, lower 14% (`lidAmounts`). The motion is the vertex shader of
  `headLids.js`: vertices carry `aLid = (signed weight, opening at this alpha)` and turn about
  the eye centre along their own meridian. Weights: 1 on the margin and rim, falling to 0
  over 0.36 rad above the upper margin and 0.22 below the lower. The eyeball's lid shadow is a
  shader term driven by the same uniform (section 4). Lashes carry the same attribute.
- **Gaze.** Rest: both eyes converge on a point 4 m ahead and 60 mm below the eye line (not
  1.5 m, which reads crossed from the game camera). Every 0.8 to 3.5 s a small shift: 2 to 6
  degrees, mostly horizontal, 40 ms move then hold, back toward rest with the next. When the
  camera is in front of the face within 3 m (photo mode, title, orbit), the gaze target is
  the camera for 2 to 5 s at a time, then away 8 to 15 degrees for 1 to 2 s, then back: he
  notices the viewer and does not stare. Limits: 30 degrees yaw, 20 up, 25 down. Both eyes
  aim at one world point (true vergence). Upper lids follow vertical gaze: add 0.5 x the
  pitch to the upper lid's travel (looking down lowers the lid).
- **Head-follow.** The rider already turns the head toward the camera heading on foot
  (`headYaw`, riderMesh.js). The eyes lead it: gaze yaw target = 1.6 x the difference between
  the camera heading and the head's current yaw, clamped, so the eyes arrive first and the
  head catches up. This uses only the head bone's world quaternion and the camera, read in
  `head.update`.
- **Pupils.** Radius from light: 1.6 mm facing the noon sun, 2.0 in shade, 2.9 at night
  (`ctx.world.sunDir`, facing, `ctx.world.storm` darkens); a 0.5 Hz hippus of 3%; 0.4 s time
  constant. Done in the eye shader by remapping the iris radius (fibres stretch), no geometry.
- **Breathing.** 0.25 Hz at rest, 0.45 after sprinting (own clock, sped up from the player's
  stamina). Nostril wings move out 0.25 mm on the in-breath, the lower lip 0.3 mm down: two
  displacement lobes in the same vertex shader (`aBreath`, two Gaussian masks baked per
  vertex). Invisible beyond 1.5 m: level 0 only.
- **Squint.** Target = max(sun in the eyes: smoothstep(0.55, 0.92, facing . sunDir) when the
  sun is up; 0.15 in any bright daylight; 0.6 x storm above 0.3; 0.25 when `ctx.world.wind`
  blows over 12 m/s into the face). Rise 3 per s, fall 1.5 per s. Squint moves the upper lid
  22% and the lower lid 30% of the opening, and lowers the brow cards and brow skin 0.6 mm
  (third lobe).
- **Micro-motion.** None on the head itself (the body's idle sway owns it).

Low tier: blink and squint only (one uniform), gaze fixed at rest, no breath.

## 4. Eyes

The eyeballs leave the rider's `eye` part and become one head-owned mesh (both eyes, one draw
call, attribute `aEye` = +-1) with its own material in a new `headEye.js`; if the rider's
`eye` part cannot be empty, keep a degenerate placeholder triangle there as is done for hair.
The mesh follows the rider's rules for the old part: hidden beyond 25 m and when the storm
hood hides the face.

- **Geometry.** Level 0: 24 rings x 64 sectors each (3k triangles an eye, was 5.7k). Level 1:
  10 x 24 (0.5k). Hidden on levels 2 and 3 (painted eyes in the skin map, as now). Sclera
  radius 12, cornea bulge 1.1 over radius 6.2.
- **Rotation.** Each eye turns about its own centre in the vertex shader from a per-eye
  quaternion uniform (`uGaze[2]`); normals turn with it. No bones, no CPU skinning.
- **Iris and pupil.** Procedural in the fragment shader from the eye-local direction (not
  vertex colours, so level 1 is as sharp as level 0): fibres, collarette, crypts, the two
  flecks in the right iris, limbus soft over 0.6 mm, pupil radius uniform. Colours from `PAL`.
- **Refraction.** The cornea is clear and the iris sits 2.2 mm behind it: offset the iris
  lookup by the view vector refracted at the cornea normal (ior 1.376), flattened to the iris
  plane. Side views then show the iris recede under the dome; without this the eye is a
  painted ball.
- **Wet highlight.** Specular on the cornea and sclera with roughness 0.03, F0 0.025, from the
  sun and from the sky colour, plus one soft sky reflection (a broad 25 degree lobe toward
  the zenith, strength from `uCSky`). The catch-light must be visible in every daytime view,
  about 0.8 mm across at noon, and break slightly on the tear line. At night a faint
  reflection of the sky only, never brighter than 0.2 of the day value: no glow.
- **Lid shadow on the eyeball.** Analytic in the fragment shader: from the eye-local direction
  compute beta and the two margins (`marginBeta`, ported to GLSL as two fitted polynomials in
  alpha, coefficients written by `headEye.js` from the JS function so they never drift), minus
  the current lid travel (blink, squint). Shadow = 0.45 under the upper margin fading over
  2.5 mm, 0.8 over 1 mm above the lower, 0.85 into each corner; multiply diffuse and ambient,
  not the highlight. With the sun high, lengthen the upper shadow by 1.5 mm.
- **Sclera.** Not white: 0xcfc5b6 x 0.8, warmer and darker toward the corners, fine veins from
  the corners only, ambient occlusion 0.62. In shade and at night the whites must be no
  brighter than the brightest skin next to them.
- **Tear line.** A thin strip mesh along the lower margin and round the inner corner (in the
  rim island): 0.5 mm high meniscus, roughness 0.05, clear, drawn after the eyeball with
  normal blending; it carries the second, smaller highlight. Level 0 only.
- **Caruncle.** Rim geometry at the inner corner: a 2.5 mm pink bump, roughness 0.2, colour
  `wet` mixed 60% with skin.
- **Lashes as cards** (in `headHair.js`, drawn with the hair material). Upper: 34 cards an eye
  along the margin from 8% to 96% of its length, each 2.2 mm wide, 6.5 to 8.5 mm long (longest
  at two thirds toward the outer corner), three segments, leaving the margin outward and
  slightly down for 2 mm then curling up 25 degrees; each card shows 3 to 5 tapered lashes
  from the strand atlas' lash tile; fanned 10 degrees inward at the inner end, 25 outward at
  the outer. Lower: 18 cards, 3 to 4 mm long, pointing down and out. Colour 0x1a130e, alpha
  to coverage, no shadow casting. They move with `aLid`. Level 0: as stated; level 1: 12
  upper cards an eye with a denser tile, no lower; none beyond. Keep the painted lash line
  under them at 50% strength so the root reads solid.

## 5. Skin

Cause of the clay look: `headTexture.js shadeSkin` paints a narrow range of saturated
orange-brown (`ref`, `tan`, `ruddy`), `headSkin.js` has one specular lobe at roughness 0.56
with `envMapIntensity` 0.22, wrap lighting that only softens the terminator, a pore bump only on
High and at a single scale, and a "goggle tan" lobe with a fourth-power edge that reads as a
mask.

- **Albedo.** Shift the base toward real skin: `ref` 0x8d6a54 to 0x9b7862, `tan` 0x86624c to
  0x8f6a52, `ruddy` 0x946350 to 0x9c6455; overall saturation of the baked face 12% lower,
  value 6% higher (update the "mean skin tone stays near the body palette" test with the
  hands' colour in mind: face and hands must still match). Colour zones by temperature:
  forehead and temples slightly yellow-olive (+2% green), mid-face (nose, cheeks, ears) red
  (+6% red where `ruddy`), jaw and upper lip cooler and greyer under the beard, eye sockets a
  little darker and more violet (mix 12% toward 0x6f5a58), under the jaw and neck 6% paler.
  Goggle tan: replace the fourth-power lobe by a 12 mm soft falloff following the goggle cup
  outline, strength halved, with the sunburn band just outside it (nose bridge, cheek tops,
  forehead below the strap). Mottle at three scales (20, 6, 1.5 mm), amplitude 4, 3, 2%.
  Freckles kept, 30% fewer.
- **Subsurface look.** Keep the curvature wrap and red-shifted shadow edge. Add, in
  `faceSkinIrr`: (1) instead of one linear wrap, three wrapped lobes with widths (0.50, 0.22,
  0.12) x (0.5 + 2 x curvature) for red, green, blue, normalised so lit skin keeps its
  albedo; (2) blur the normal for the diffuse term only: the geometric normal for red, a 50%
  blend for green and the mapped normal for blue (pores stay crisp in highlights but do not
  darken the diffuse into sandpaper); (3) back-light for thin parts: a baked per-vertex
  thickness (`aThin`: 1 on the ear helix and lobe, 0.6 on the nostril wings, 0.3 on the lid
  edges, else 0) times max(0, -n . l wrapped 0.4) times sun colour times (1.0, 0.25, 0.12)
  times 0.5; the ears must glow red against a low sun in `face-golden-backlit`. In shade:
  ambient uses the same coloured occlusion as now plus a bounce term from the sand (the rider
  shader's bounce colour) from below, strength 0.35, so the under-planes of brow, nose and
  chin are warm, not grey.
- **Specular that breaks up.** Two lobes: 85% at the map roughness, 15% at 0.55 x that
  roughness (sharper sheen). F0 0.028. Roughness by zone (map): forehead 0.42, nose ridge and
  tip 0.36, cheek tops 0.44, cheeks 0.52, beard zone 0.6, lips 0.34, lid 0.4, neck 0.58;
  modulated by +-0.06 noise at 3 mm and by the pore map (pores rougher, ridges smoother).
  `envMapIntensity` 0.22 to 0.35. Under a noon sun the forehead, nose ridge, cheek tops and
  lower lip must each show a soft, grainy highlight.
- **Pores and fine wrinkles at true scale.** A tiling micro map `headSkinMicro.js` (256 px,
  repeats every 16 mm; save branch), baked in the worker: pores as 0.08 to 0.15 mm pits
  0.25 to 0.5 mm apart joined by a faint cross-hatch of 0.05 mm lines; channels: normal xy,
  cavity. Weighted per region by a detail weight in the roughness map's blue channel: nose
  and cheeks 1.0 (larger pores on the nose: sample at 0.7 scale there), forehead 0.8 with the
  hatch stretched horizontally, lips 0 (their own vertical creases), lids 0.4 finer, neck 0.5.
  Medium and up; fades with its own mips by 2 m. Wrinkles in the baked map: crow's feet,
  under-eye lines, forehead lines and the nasolabial hint all at heights of 0.03 to 0.06 mm
  and widths of 1.2 to 2 mm (they were 0.12 to 0.18 mm high and 0.6 to 0.9 wide: scored
  lines). He is thirty: the lines are hints that appear in raking light only.
- **Sweat and dust.** Sweat: in daylight a second roughness target, 0.22, on the forehead
  below the strap, nose and upper lip, blended in by `uSweat` (0 at night, 0.35 by day, 0.6
  after sprinting, falling over 20 s) through a 2 mm blotchy mask, never a uniform gloss.
  Dust: the existing baked crease dust, plus a runtime `uDust` (0.15 normally, to 0.6 after a
  storm, falling over 60 s) that mixes `dust` colour into upward-facing skin through a fine
  mask, raises roughness there to 0.7 and is absent inside the goggle outline when the
  goggles were down.
- **Stubble.** Replace the cell dots: hairs as short strokes (0.35 mm long, 0.09 wide) along a
  growth field (down the cheeks, out from the chin midline, down the neck), density 55 per
  cm2 on the chin and upper lip, 35 on the cheeks fading out by the cheekbone, none in the
  two bare patches; a soft blue-grey under-shadow 14% (was 32% brown). Needs the resolution
  below; on 512 and 1024 maps draw the under-shadow and a fine speckle only.
- **Resolution.** 4.3 texels per mm cannot draw hairs or lash roots. Keep the atlas layout but
  give the face its texels: change the grid's density warps so the face box gets 62% of the
  shell island (now about 45%), and on High and Ultra bake 2048 (worker, after the 1024 maps
  are up; `TEX_SIZE.high = 2048`). Medium 1024, Low 512.
- **Not plastic, not wax.** No clearcoat, no sheen, no fresnel rim beyond the existing 0.035
  sky fuzz. Subsurface terms must not lift shadows above 1.3x their plain value.

## 6. Hair, brows and stubble

Cause of the card look (`headHair.js buildHair`, the rider's `hairTexture`): 480 cards 12 to 22
mm wide with a solid root block and a straight tip row in the alpha tile; one tint per card;
alpha test at 0.38 on one tile; a volume normal with no strand highlight; `HAIRLINE` has a
spike in front of the ear and a notch above it; the scalp under the cards is painted to the
same ragged line at 4 texels per mm.

- **Strand atlas** (`headHairAtlas.js`, worker; save branch as a start): 512 x 1024, four
  columns of tiles (dense lock, medium lock, wispy lock, lash and brow tile), each a set of 20
  to 60 individual tapered strands with different lengths so both the tip and the two side
  edges are ragged; no solid root block (the scalp paint and layering give the mass).
  Channels: alpha, strand id (for per-strand tint), root-to-tip. Mips built by hand so
  coverage holds (scale alpha per mip to keep the share above the test level constant).
- **Cards.** Narrower and more: level 0 has 1,400 cards 5 to 11 mm wide, 6 segments, 2 across
  (about 34k triangles, close-up only); level 1 has 420 cards 9 to 16 mm, 3 segments, 1
  across (2.5k, was 1.3k); level 2 the 80-card shell as now. Four layers: under (dense tile,
  flat, dark), body (medium), top (medium and wispy, lifted), flyaways (wispy, 3 to 5 mm
  wide, 60 on level 0, 20 on level 1) that break the outline. Each card bends across its
  width (12% arch) and twists up to 25 degrees tip to root so no two cards are coplanar.
  Sort triangles inner layers first once at build.
- **Shading** (`headHairShade.js`, chained on the rider's hair material; save branch): strand
  tangent attribute, two shifted anisotropic highlights (primary sun-coloured, narrow, shift
  -0.08; secondary hair-coloured and warmer, wide, shift +0.12), per-strand tint +-10% from the
  atlas id, root darkening 35% over the first fifth, tips 15% lighter and warmer (sun
  bleached), light wrap 0.3, back-light through the outer cards against a low sun. Alpha to
  coverage with the test level sharpened by the derivative (alpha = (a - 0.38) / fwidth(a) +
  0.5) so edges are soft with MSAA and never a hard polygon edge; where MSAA is off (Low)
  dither the alpha with a 4 x 4 pattern. The shadow-pass depth material takes the same atlas.
- **Hairline.** New `HAIRLINE` table: front 72 across the forehead with a slight widow's peak
  (74 at the middle, 70 at theta 0.3), temple recess to 60 at theta 0.7, straight down the
  temple edge to a sideburn that ends square at y -8 between theta 1.02 and 1.22 (10 mm wide,
  no spike), a clean arc over and behind the ear with no bare notch (25 mm above the ear
  top at theta 1.45), nape at y -62 with two soft points. The boundary is a 12 mm zone, not a
  line: card density falls through it, the last cards are the wispy tile at half length
  pointing with the growth, and the scalp paint fades from 85% to 0 across the same zone with
  individual painted hairs at its outer edge. No painted hair colour on the neck below y -66.
- **Scalp.** Under the cards the skin is painted 85% toward a dark hair colour with a parting
  of lighter scalp at the whorl, so thin places show skin, not a hole.
- **Brows as cards.** 70 cards a brow on level 0 (2 x 7 mm, 2 segments, lash and brow tile, 2
  to 4 hairs each), following the growth field of `browField` (up at the head, out along the
  body, down at the tail), lying 15 degrees off the skin; 24 cards on level 1; the painted brow
  stays under them as a soft 40% shadow with no single painted hairs. Left brow 1 mm lower
  and 6% thinner. They carry a brow weight so the squint lowers them.
- **Wind.** In the hair vertex shader: tip displacement = card-free length squared x (0.6 mm
  per m/s of `ctx.world.wind` speed in the wind direction, plus a flutter of 30% at 3 to 5 Hz
  with a per-card phase), roots fixed, top and flyaway layers 1x, body 0.4x, under 0. Running
  adds the player's speed as head wind. While riding the fringe blows back. Lashes and brows
  do not move.
- **Under the strap.** Cards under the goggle strap stay pressed (as now) and the first 8 mm
  of the cards that spill over it are lifted 3 mm so hair sits on the strap, not through it.

## 7. Neck, scarf, goggles, and the chin while riding

Cause: the ride layer pitches the head back 0.5 + 0.45 x lean radians (`riderMesh.js`,
`layer[CH.hdPitch]`), which swings the chin up and forward while the cowl's upper turn is
weighted 60% to the neck at most and sits 30 mm lower at the front; the skin weights in
`head.js weights` blend chest to neck to head in two 60 mm bands by height only, so the throat
stretches into a long lit column; nothing darkens the underside of the jaw. (Read from the
code and the two riding captures; the numbers in the integration patches below are proposals
to try, not measured.)

In the head (ours):
- Under-jaw shading: bake `aAO` no higher than 0.55 on vertices with normal y below -0.45
  between y -95 and -135 and f above 10, fading out over 15 mm; paint that zone 6% paler
  and cooler; it must read as the underside in every view.
- Skin weights: blend by height and depth. Neck to head over rig y 1.49 to 1.58 at the front
  (f above 40) and 1.52 to 1.60 at the back, with a smootherstep, so the throat rolls and the
  nape does not pinch. The lowest two rows stay 100% chest (they sit inside the collar).
- The neck surface below y -150 is inside the cowl at rest: keep it, it is the occluder.
- Goggles on the brow: hair pressed under strap and cups (as now); add a 5 mm soft contact
  shadow on the forehead skin under each cup rim and under the strap at the temples
  (baked occlusion 0.7 following the strap path, `strapY`).
- Goggles down (riding, storm): a uniform `uGoggle` darkens skin ambient inside the cup
  outline to 0.5 and under the rim to 0.7, so the eye area sits in shadow behind the lenses.
  The head reads the wear state from `ctx.state.mode` and `ctx.world.storm` with the rider's
  exported `wearState`.
- Storm wrap: `aAO` of the lower face is multiplied by 0.6 while the wrap is up (uniform), so
  no bright skin shows at its edge.

For integration (riderMesh.js, v2-motion; write as patches in `docs/notes/v2-face.md`):
1. Cowl follows the chin. Upper turn (`T.y = 1.543`): front drop 0.03 to 0.012, and its skin
   weights to the neck 0.6 to 0.85 with 0.25 to the head bone on the front half. Pass: in
   `face-ride` and `caller-ride` the chin point is at or behind the front edge of the cowl in
   profile and no more than 25 mm of throat shows.
2. Ride head pitch: `0.5 + lean2 * 0.45` to `0.34 + lean2 * 0.4` (he looks along the worm from
   under his brow instead of throwing the head back). Only if v2-motion agrees.
If neither lands, the chin stays in front of the cowl while riding: `head.update` cannot move
bones or the cowl. Record that as a known limit; do not work round it in the head.

## 8. Levels of detail and cost

| | Level 0 (under 1.5 to 2.6 m) | Level 1 (game camera, to 12 m) | Level 2 | Level 3 |
|---|---|---|---|---|
| Skin | 145 x 113 grid, about 37k triangles (was 38.1k) | 73 x 57, about 9.4k (was 9.7k) | 2.2k, no eye holes | 0.5k |
| Eyes | 6k (was 11.3k) | 1k (was 11.3k) | painted | painted |
| Lashes, brows | 0.9k + 0.6k | 0.1k + 0.2k | painted | painted |
| Hair | 34k (was 9.8k) | 2.5k (was 1.3k) | 80 cards | 80 cards |
| Tear line, rim | 0.6k | rim only | none | none |
| Total | about 79k (was 59k) | about 13.2k (was 22.3k) | as now | as now |

The game-camera level gets lighter (the eyeballs were the cost). Level 0 is close-up only and
may grow; cap it at 85k. These are estimates from the counts above, to be replaced by measured
numbers in the notes.

| | Low | Medium | High, Ultra |
|---|---|---|---|
| Skin levels | 1, 2 (never 0) | 0 under 1.5 m | 0 under 2.2 m (2.6 Ultra) |
| Maps | 512 | 1024 | 2048 (1024 first) |
| Skin shader | wrap, penumbra tint, coloured AO, one lobe | + second lobe, micro map, sweat, dust | + thin-part back-light, sky fuzz |
| Eyes | iris shader, lid shadow, one highlight; no refraction | + refraction | + tear line, sky reflection |
| Hair | level 1 cards, dithered alpha, no highlights | level 0 close, one highlight | two highlights, back-light |
| Life | blink, squint | + gaze, pupils | + breathing, eyes lead the head |

Rules: all meshes, the atlas, the micro map and the maps are built in `headBake.worker.js` in
the order level 2, level 1 with groom and 256 maps (target under 2 s), level 0, full maps;
nothing in `head.update` allocates (reuse vectors and typed arrays; uniforms updated in
place); one geometry or texture upload a frame at most; no new render passes and no new
render targets; the fragment cost at the game camera (level 1, head under 0.1% of the frame)
must not rise on Low: the micro map, second lobe and refraction are compiled out by defines.
Program count: skin 3 variants, eye 3, hair 3. Run `npm run perf` before and after at Low and
Medium; frame time within 2%.

## 9. Views and pass or fail

Add `tools/views/v2-face.json` (reuse the camera rig of `look-face.json`; head-relative
azimuth, elevation, distance). Every view waits for `ctx.debug.face.ready`, sets
`freeze: true`, High unless named.

Angles at 0.6 m, mid-morning (time 0.4), sun 35 degrees off the face: front; three-quarter
right and left (40 degrees); profile right and left; 35 degrees below; 35 degrees above;
back three-quarter (150 degrees). The same front and three-quarter right at 1.5 m and at the
game camera (5 m behind-right, and 6 m front). Light: noon front and three-quarter; golden
hour three-quarter lit and backlit; shade (inside a dune shadow); night. States: riding with
goggles down (profile and three-quarter), storm wrap, goggles down bare. Macros at 0.25 m:
eyes, mouth, nose from below, ear, hairline at the temple, hair from above. Life (freeze off):
blink at 0, 0.5 and 1 forced; squint 1; gaze 20 degrees left and right; pupil small and
large. Tiers: Low and Medium front at 0.6 m; level 1 forced at 0.6 m.

A reviewer passes or fails each line by looking:

1. **Strict.** No seam, light or dark line, tear, notch, crack, fold, spike, hole or stretched
   triangle on the skin at any angle, distance, light or level, including level 1 forced at
   0.6 m and the eye macro. One such mark anywhere fails the build. The automated tests of
   2.1 must also pass.
2. Proportions: on the front view measure in pixels: eye line at 48 to 52% of head height;
   gap between the eyes 1.00 to 1.15 eye widths; wings of the nose within the inner eye
   corners plus 2 mm; mouth corners under the inner iris edges; lower two thirds within 6%.
3. Profile: the mouth line is a soft closed line with no dark slot; lips do not stand out
   beyond a line from nose tip to chin; the groove under the lower lip is shallow; the nose
   has a straight ridge and a soft tip, no bulb, no upturn.
4. Three-quarter: the far cheek, brow and nose bridge are smooth unbroken curves; the brow
   does not overhang the eye as a shelf; no hollow above or below the eye.
5. Mouth: reads as relaxed, closed, not pursed and not pressed, corners turned into the
   cheek, from the front, three-quarter and below.
6. Eyes: no white above or below the iris at rest; a catch-light in every daytime view; lid
   shadow on the top of the eyeball; lashes visible at 0.6 m and as a dark soft edge at 1.5 m;
   whites never brighter than the skin beside them in shade or at night; no glow at night.
7. Life (video or the forced frames): a blink closes on one clean line with no gap and no
   skin passing through the eyeball; gaze shifts move both eyes together; he never holds the
   camera's eye longer than 5 s.
8. Skin at noon: at least three separate soft, grainy highlights (forehead, nose, cheek top
   or lower lip); the terminator is soft and warm, not a hard edge; colour clearly varies
   between forehead, cheeks and jaw. In shade: under-planes warm, not grey; face still reads
   as skin, not brown paint. Backlit at golden hour: ear rims glow red.
9. Hair: no straight polygon edge, no visible rectangle, no comb-tooth row at any angle; the
   hairline is a soft graded edge with single hairs; a highlight band moves across the hair;
   from above no scalp-coloured gap; sideburns are short and square; nothing dark painted on
   the neck.
10. Brows: read as hairs at 0.6 m, soft shapes at 1.5 m; left and right differ slightly.
11. Ears: rounded rim with thickness, joined to the head without a hard line, not standing
    out like fins from the front.
12. Riding and storm: the chin is not in front of the cowl (needs integration item 1); no
    long bright throat; the skin behind the lenses is in shadow; no skin through cloth.
13. Game camera: at 5 to 6 m the face reads as a calm human face (two eyes, brow shadow, nose
    shadow, mouth line), with no dark notch at the mouth and no pop when crossing the
    level 0 to 1 distance (capture both sides of the switch at the same pose).
14. Originality: three people shown front, three-quarter and profile name no real person or
    existing character. If one is named twice, change the nose tip, brow arch and lips.
15. Cost: level 1 total at or under 13.5k triangles; perf run within 2% at Low and Medium;
    bake of the game-camera level under 2 s on the test laptop; no console errors or shader
    warnings from the head's programs.

## 10. Traps

- **Uncanny stare.** Round, fully open lids with white above the iris, eyes fixed on the
  camera, perfectly parallel gaze, no blink. Keep the relaxed upper lid, the vergence, the
  look-away rule and the default 0.15 squint in daylight. Never let both the blink and the
  gaze freeze outside captures.
- **Over-sharp wrinkles.** Any line taller than 0.06 mm or narrower than 1.2 mm in the baked
  height reads as a scratch and sparkles. Check lines in raking golden light, not at noon.
- **Symmetric face.** Never mirror a texture or a noise. Keep the warp (nose tip, left brow,
  his right mouth corner, jaw, chin, left cheek), the 5% lower left eye opening, the higher
  right ear, the uneven brows, the two iris flecks, the scar. But asymmetry above 1.5 mm
  reads as injury: keep the warp test.
- **Waxy skin.** Comes from too much wrap, a blurred normal in the specular, and one smooth
  highlight. Subsurface terms touch diffuse only; the highlight always uses the full detail
  normal and broken roughness.
- **Clay skin.** The opposite: no specular at all and one albedo. Check the three highlights
  of pass line 8.
- **Hair cards showing edges.** A card seen edge-on, a straight tip row, a solid root block,
  alpha test without coverage, mips that thin the strands away at 5 m (hair goes bald and
  pale at the game camera), cards all parallel. Check the hand-built mips' coverage test and
  the silhouette against the sky at 1.5 m and 5 m.
- **Lashes as a black bar.** Too many, too long, too opaque: 34 upper cards, alpha no higher
  than 0.85, never longer than 8.5 mm.
- **Lips as a sticker.** A hard lip outline or lip colour far from the skin. Fade the border,
  keep the colour close, let shape carry the mouth.
- **A mouth that opens.** The closed mouth must never show a gap when the head pitches; the
  pinned lip row is one row of vertices shared by both lips.
- **Eyes that glow.** Emissive or over-bright whites at night break the originality rule and
  read as a monster. Whites follow the scene light.
- **Looking like someone.** A strong single feature (heavy brow, cleft chin, hooked nose,
  very full lips) pulls toward a known face. Keep every feature near the middle of its range
  and let the asymmetries and skin carry the individuality.
- **Level pop.** Levels 0 and 1 must share the eye holes, the lip row and the silhouette
  (level 1 within 1 mm of level 0 over nose and mouth); otherwise the face twitches at 2 m.
- **Fixing symptoms.** A local relax box, a clamp on one vertex or a painted patch over a
  seam hides the fault at one angle and leaves it at the next. Fix causes A, B and C of 2.1.

## Order of work

1. 2.1 steps 1, 2, 7, 8, 9 with the mesh tests (the grid stops folding).
2. 2.2 sculpt table, landmarks, 2.3 mouth crease and pinned row, 2.4 nose.
3. 2.1 steps 3 to 5 (eye holes, rim, margin curve), 2.5 lids, blink shader.
4. Section 4 eyes, lashes; section 3 life.
5. Section 5 skin; section 6 hair, brows, stubble.
6. 2.7 ears; section 7 neck and the integration notes.
7. Section 8 budgets and perf; section 9 views and the review pass.

Capture after each step and open every picture; `npm test` and `npm run build` before every
commit.
