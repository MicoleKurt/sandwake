# v2/worm: the Waker as a living animal (build plan)

Branch `v2/worm`, local commits only. Owned: `src/worm/*` (with `mouth/*`), worm tests,
`tools/views/v2-worm.json`, this file. `wormSim.js` speeds and timings belong to another track.
Design of record: `docs/specs/waker-worm-design.md`. The mouth design (`docs/notes/v2-mouth.md`)
stays: four lobes, spiral rows of thick teeth. No source was changed to write this plan.

Line numbers are for commit 31557e9.

## 0. Evidence

Six new captures (this branch, High): `worm-flank-golden`, `worm-front-wide`, `worm-arrival-1km`,
`worm-hide-2m`, `worm-night-surge`, `worm-noon`. Older ones read again: `worm-head-closed-60`,
`mouth-closed-cruise`, `mouth-open-34`, `mouth-noon`, `mouth-pass-front`, `mouth-side`,
`cr-ride-cruise`, `cr-ride-turn-left`, `cr-hook-close`.

Brightness (16 x 16 px averages, linear luminance):

| Capture | Hide | Sand beside it | Hide : sand |
|---|---|---|---|
| ride at cruise, afternoon | 0.05 to 0.07 | 0.12 to 0.21 | about 1 : 3 |
| closed head, golden hour | body 0.07 to 0.08, lips 0.13 | 0.11 to 0.29 | lips twice the body |
| back at 2 m, afternoon | 0.085 to 0.14 | 0.40 | 1 : 3 to 1 : 5 |
| noon from above | top 0.23 to 0.28, flank 0.11 | 0.36 to 0.50 | about 1 : 2 |

Cost (Intel UHD, 1920 x 1080, 4 to 8 other headless browsers running, so upper bounds; "best
second" in brackets): Low ride 37 ms (26.5), High ride 131 ms (91.8). An earlier quiet-ish run in
`v2-callride.md` had High on foot 29 to 36 ms and High riding 103 ms. On Low the ride frame is
limited by the CPU, and **the worm system alone takes 9 to 11 ms of JavaScript per frame** (measured
on Low, same busy machine). These two facts shape the plan: High must get cheaper per hide pixel
before it gets richer, and Low can be paid for by removing CPU work.

Triangles per 16-ring chunk today (near / mid / far): Low 10.8k / 2.6k / 1.0k, Medium 16.2k /
3.7k / 1.1k, High 21.6k / 4.8k / 1.4k, Ultra 27.0k / 5.8k / 1.6k. 119 rings, 8 chunks. Trunk rings
average 3.77 m with a spread of only 0.45 m.

## 1. What breaks realism, worst first

1. **The body reads as masonry or armour.** In `worm-noon`, `worm-front-wide`, `worm-flank-golden`
   and `mouth-side` each ring is cut into rectangular slabs with staggered joints. This is the look
   the owner rejected. Cause, `wormMaterial.js` 567 to 573: the long furrows are offset per ring
   (`+ wkH1 * 5.0`), so every furrow stops dead at every groove. Lines 559, 560 and 595 do the same
   to the noise and the hide texture (`wkRuv = vWkUV + vec2(wkH1, wkH2) * 37.0`). Skin never
   crosses a groove, so the rings are separate objects. The jump in UV also breaks the mip choice
   on that pixel row.
2. **The hide has almost no depth.** The bake's height unit works out at 7 cm
   (8 x `uNormalStrength` x texel size), then the shader takes 75% of it: "deep" cracks are 1.6 cm
   on an animal 38 m across. Dust then paints the cracks *paler* than the skin (632, 633), so in
   `worm-hide-2m` and `cr-hook-close` they read as raised cords or veins, not cracks.
3. **It does not meet the sand.** The flank ends on the sand in a clean curve; the lips have no
   contact at all. `wormFx.js` 630 to 677: the skirt is four flat points per side, a dark gradient
   with no height, and it starts at node 0, so nothing runs round the lips. The trail (569 to 628)
   is a flat ribbon 6 cm over the terrain with a normal map: in `worm-front-wide` it is a pale
   stripe. The terrain bulge is 16 wide Gaussians capped at 0.6 m on the flank, so it can only
   make soft swells. In `worm-noon` the skirt edge is jagged with a dark slot behind it.
4. **Dust is cotton balls.** `emitPlume` (1046) makes a few isolated 26 to 38 m puffs that float
   above and away from the body, all round and all the same size. The bow puffs end in horizontal
   cut lines (stacked slabs left of the head in `worm-front-wide`): each puff fades against one
   ground height, `PUFF_FRAG` line 257.
5. **Rings are too regular.** `ringLayout` (123): one length distribution, one bulge, every groove
   the full way round at full depth, waver at most 0.3 m. The forks (580 to 586) are shading only
   and rare.
6. **Too dark, too grey, and the head is a different material.** `PALETTE.hide` is 0.09 linear and
   `ochre` 0.15: a third of the sand. At noon it turns blue-grey beside warm sand. The closed lips
   carry a flat full coat of `uSandColor` (710, `uLipSand` = 1), so they are twice as bright as
   ring one and read as a leather cap with a hard edge.
7. **Closed lips look like polished leather.** Wrinkles are one sine (`sin(wkAc * 31.0 ...)`, 645),
   the UVs `[a * 7, v * 15]` pinch at the seam, there is no mid-scale relief, and the four lobes
   are copies of each other.
8. **Open lobes look thin and cut out.** `lipThick` is a straight ramp 4.4 to 2.8 m with a perfect
   half-round rim; the rim line is smooth, and at 16 columns (High) it shows as straight facets with
   chopped corners (`mouth-pass-front`). The outer face is a plain sheet (`mouth-side`).
9. **Night glow is neon piping.** `worm-night-surge`: crisp even teal lines down every groove. The
   design says "a glow from within the groove, never a bright stripe". Lines 677 to 684.
10. **Bright wires at noon.** Sand on the groove floors is flat `uSandColor` with AO forced up to
    0.8 (671 to 675), so grooves are the brightest lines on the body instead of the darkest.
11. **Groove walls are smeared.** UV follows arc length `s` only, so a wall 0.9 m deep over 0.2 m
    of `s` stretches the texture 3 to 6 times (vertical streaks in `cr-hook-close`).
12. **Close up there is one uniform orange-peel.** `tDetail` is a single 0.9 m tile of even bumps
    at full strength everywhere: no pores, grit or stones, and no difference between crown and groove.
13. **Little life in the motion.** One 3% sine swell (`SWELL`) with no movement along the body, no
    folding inside a turn beyond a groove depth factor, perfect left-right symmetry.

Also seen: `worm-arrival-1km` now shows only a dust devil and dunes. The terrain has changed since
the view was written and a dune hides the approach. The view needs a new site before the arrival
can be judged; this is not proof that the swell is broken.

## 2. Rules for the build

- **One continuous skin.** No feature may be keyed on ring index except the groove itself, its age
  and its width. Every crack, furrow and stain is a function of (angle, s) across the whole body.
- **No closed cells.** Nothing may form a repeated closed outline between 1 m and 6 m (that is a
  plate). Furrows run along the body for 8 to 40 m, wander, and die out; they never meet a groove
  at a right angle with a matching partner across it.
- **Relief only goes inward** from today's crown surface (offset <= 0). The rider's feet, hooks,
  reins and the simulation all assume that crown.
- **Protected saddle window:** grooves with s in 58 to 96 m keep today's values bit for bit, and new
  geometric relief is zero within 14 m of s = 76 for angles under 0.55 rad. `hookPlacement.js`
  derives `HOOK_S` = 70.105 from `ringLayout()` and has a test on it.
- Colour variation is by value and warmth only: no orange, no red, no pattern.
- Every layer fades by pixel footprint, and what it loses goes into roughness.
- No allocation per frame. New tables follow the presets inside `src/worm`; `quality.js` is untouched.

## 3. Build plan, in order of visible impact

### Step 1. Whole-body skin maps and one skin (fixes 1, 5 in part, 10; makes hide pixels cheaper)

New `src/worm/hide/bodyMap.js`: two textures baked once on the GPU that cover the **entire** body,
long axis = s / 424 m, short axis = angle / 2 pi. Nothing in them repeats.

| Map | R | G | B | A |
|---|---|---|---|---|
| `tBodyA` | signed distance to long furrows and folds, +-1 m | sand holding (0 bare .. 1 deep) | age and wear | colour zone |
| `tBodyB` | relief slope around | relief slope along | relief height, 0 to 0.6 m inward | signed distance to scars |

| | Low | Medium | High, Ultra |
|---|---|---|---|
| Size (along x around) | 1024 x 256 | 2048 x 512 | 4096 x 1024 |
| Texel on the trunk | 0.41 x 0.49 m | 0.21 x 0.24 m | 0.10 x 0.12 m |
| GPU memory with mips, both maps | 2.8 MB | 11 MB | 45 MB |

Distances, not masks, are stored, so a 0.3 m furrow keeps a crisp edge from a 0.2 m texel.

What goes in:
- **Furrows and folds:** three families of warped ridged noise, stretched 6 : 1 along the body.
  Spacing 1.5 to 7 m, width 0.15 to 0.6 m, depth 0.15 to 0.45 m, running 8 to 40 m through the
  rings, forking at 15 to 40 degrees. Density varies by patch from none to crowded.
- **Muscle:** broad swells 8 to 25 m long, 0.3 m high, different on the two flanks.
- **Scars:** 24 on the whole body, placed by hand-tuned seed: long healed slashes 6 to 22 m,
  puckered pits 1.5 to 3 m, two scraped patches of 15 x 8 m on the left flank. Pale smooth middle,
  raised rim. At most two in any 40 m.
- **Sand holding:** high on the back, behind folds, in pits; zero on scar centres and polished
  crowns.
- **Belly fold:** one ragged ventral crease on the seam at angle pi, so the texture seam is hidden
  under a real feature when it rears over the Caller.

Shader: delete `wkFx .. wkFurWall`, the `wkFw`, `wkFw2`, `wkMacro` and `wkDn` reads and the
per-ring UV offset. Hide texture reads go from 8 to 5 (two body, two skin, one detail). Sample skin
with continuous UVs; High and Ultra add a second skin read at 0.37 scale, turned 23 degrees, mixed
by `tBodyA.b` (7 reads), which removes the 8 m tile.

Groove sand: albedo `uSandColor * 0.62`, AO 0.45 at the floor rising to 1 at the lip, fill level by
`tBodyA.g`: 25% of groove length empty and dark, 50% part filled, 25% full to the lip and spilling
onto the crown.

### Step 2. Contact: the ploughed furrow (fixes 3)

New `src/worm/wormFurrow.js` replaces the skirt and the trail ribbon with one mesh with real height.

- **Fixed to the ground, not to the animal.** Every 3 m of travel one station is laid: centre,
  direction, path distance, and terrain height at 2 x 11 points (inner edge under the hull out to
  14 m past the flank). A ring buffer of 280 stations = 840 m. Only new stations are uploaded
  (`addUpdateRange`).
- **The vertex shader raises it.** Path distance minus head distance gives s; `wkSpineAt(s)` gives
  the hull's centre and half-width at the sand line, so the inner edge stays tucked 1.5 m under the
  flank while the body slithers (3 m each way). It adds the same `uWakePoints` sum as the terrain
  by sharing that uniform. Profile, from the hull outward:
  - slump wedge leaning on the flank, up to 1.4 m, at 30 to 33 degrees;
  - berm crest 4 to 6 m out, 1.2 to 2.2 m high at cruise, 0.5 m at a crawl;
  - outer face 22 to 28 degrees, ragged toe at 9 to 13 m that fades into the ripples over 2 m.
  Crest height, distance and toe carry noise at 3, 9 and 31 m with slump scallops, so no two metres
  match and it is never a rail.
- **Bow heap:** a crescent of 48 x 9 vertices round the lips from s = 18 to 9 m ahead, 2.6 m high at
  cruise, 3.6 m at surge, 0.7 m of slumped sand at rest, with lumps moving outward. It hides the
  clean cut under the mouth.
- **Behind the tail:** berms on both sides, a churned floor at terrain level, walls slumping: height
  x 0.55 after 20 s, 0.25 after 60 s, gone at 120 s.
- **Round the Caller** the berm eases to 0.25 m within 5 m, because the player walks on `heightAt`,
  which knows nothing of the berm.
- Shading: fresh sand has no ripples; clods at 0.3 to 1.2 m, damp and 20% darker for the first 6 s
  on the inner face, pale grain flow on the outer face. First try
  `terrain.look.createSandPropMaterial` with `placeAt` refreshed every 40 m, because it matches the
  ground exactly. If it costs over 1.5 ms at High or needs edits in `sandMaterial.js`, use the
  present standard material tinted by the terrain's own colour uniforms.
- Casts shadow on High and Ultra in cascades 0 and 1 only.

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Points across, per side | 6 | 8 | 11 | 11 |
| Triangles (furrow + bow) | 6k | 8.5k | 12k | 12k |
| Draws | 1 (was 2) | 1 | 1 + 2 shadow | 1 + 2 shadow |

**This also pays for Low.** The skirt calls `heightAt` about 640 times a frame and the far-shadow ribbon
about 1150 more. World-fixed stations need about 11 x 22 calls a *second* at cruise. Also move the
far-shadow ribbon to every third frame when the head moved under 3 m, and skip it when the outer
cascade covers the whole body. Target: worm JavaScript from 9 to 11 ms down to 5 ms or less.

Hide side of the contact, in `skin()` for body and lips: a film of clinging sand from the line up to
0.8 to 3 m, ragged by `tBodyA.g`, with runs sliding down; under it a damp dark band 0.5 to 1.2 m
wide. This replaces the even 2.5 m gradient (791 to 795).

### Step 3. Deep hide and right values (fixes 2, 6, 11)

- Bake in metres: `HIDE_RELIEF_M = 0.22`. Main cracks 8 to 20 cm deep and 3 to 9 cm wide, second
  cracks 2 to 5 cm, wrinkles 1 to 3 cm, pores 0.5 cm. Bark-like plates of dry skin are long,
  lens-shaped and joined at the ends (furrows along the body, 5 : 1), never closed polygons: drop
  both Worley crack layers (1057 to 1061) for ridged, warped line noise that forks and dies out.
- Store slopes, not normals, so mips average correctly; add slope variance to roughness.
- Sizes stay 512 / 1024 / 2048 / 2048 over 8 m (0.39 cm a texel on High).
- Crack colour: core always darker than the skin (x 0.45), a pale worn edge 2 cm wide on the crown
  side, sand only in cracks wider than 5 cm and only where `tBodyA.g` is high.
- Relief march within a footprint of 2.5 cm a pixel: High 6 steps plus one refinement, Ultra 10 plus
  a 3-step sun shadow, Medium one offset step, Low none. The ring-groove march stays for mid chunks.
- UV along the body becomes arc length over the ring profile (new attribute, computed by one
  function for all tiers), so groove walls stop smearing.
- Roughness is the story: worn crowns 0.50 to 0.62, skin 0.80, cracks and sand 0.95, belly 0.70.
  Wear needs three things at once: crown, `tBodyA.b`, and a high spot in the skin.

Palette (sRGB, then tune by the numbers below): hide `#74634d`, ochre `#94795a`, umber `#33281f`,
dust `#b39a78`, belly `#ab987c`, crack `#2a211a`. Dust on upward faces blends 60% toward the local
sand. Targets, linear luminance against lit sand beside it: dusty back 0.60 to 0.80, bare lit flank
0.40 to 0.55, groove floor under 0.20, lips within 15% of ring one.

One GLSL function `skin()` serves body and lips, so the head cannot drift from the body again.

### Step 4. Rings with age (fixes 5)

`ringLayout` keeps its random sequence, then a second pass edits grooves outside the protected
window:

| Kind | Share | Length | Groove depth |
|---|---|---|---|
| Broad old ring (a groove removed) | 20% | 5 to 6.5 m | 0.7 to 1.1 m |
| Ordinary | 50% | 3 to 4.5 m | 0.4 to 0.9 m |
| Tight pair (a groove added) | 30% | 1.5 to 2.6 m | 0.25 to 0.6 m |

- Kinds come in runs of 2 to 5, so there are crowded and open stretches.
- 35% of grooves fade to 15% depth over a third of the way round and a neighbour deepens there:
  real forks in the outline. `ringOffset(R, i, x, th)` gains an optional angle; without it the
  result is as today, so the ride rig needs no edit.
- Waver up to 0.8 m outside the window, bulge 0.15 to 0.6 m, low-order out-of-round of 2%.
- Rows per ring near: 14 (was 12).

The design spec says 3 to 4.5 m. This plan widens that on purpose, because the brief asks for
varied ring width; the ordinary ring is still the scale cue.

### Step 5. Real folds in the outline, and motion (fixes 13)

- Chunks of 8 rings (was 16): 15 chunks. New `close` tier on High and Ultra for at most the two
  nearest chunks within 30 / 45 m: 160 / 192 segments round, 16 rows a ring, vertices pushed inward
  by `tBodyB.b` (one texture read per vertex). Near keeps 64 / 80 segments and uses the same push.
  The push fades out over the last 30% of the near range, so the switch to mid does not pop.
- **Muscle wave:** the swell gains movement along the body: rings slide up to 1.1 m, bunch 12% ahead
  of the swell and stretch behind it, grooves deepen up to 1.5x where they bunch. Wavelength 60 m,
  same clock (`uPeri`). It fades at the saddle, head and tail exactly as `wkSwell` does.
- **Turns:** inside a bend grooves reach 1.8x depth, two extra creases per ring open up and skin
  slope doubles; outside, creases flatten and the skin pales a little.
- Shed: `uShed` (from `wormFx`) draws sand runs down the flanks in the shader for 6 s after it
  surfaces, falling away from the back at 3 to 6 m/s.

### Step 6. Lips (fixes 7, 8)

- `lipThick` for half and open poses gains flesh: root 4.4 m unchanged (the gullet and tooth rows
  depend on it), +1.2 m belly at mid-lobe, rim 3.4 m (was 2.8). Closed thickness unchanged.
- **Torn rim:** rim line moved in or out by up to 0.9 m by noise at 1 to 4 m, two or three healed
  tears 1.2 m deep per lobe, thickness x 0.75 to 1.25, different on each lobe. Closed pose uses 20%
  of it so the seam stays tight (gone since, section 11). Joined corners below the web are not touched.
- Outer face: three to five muscle cords per lobe, 0.4 to 0.7 m, fanning from the root.
- `LIP_GRID`: Low 10 x 10 x 3, Medium 16 x 16 x 4, High 28 x 24 x 6, Ultra 36 x 28 x 7 (High about
  12k triangles, was 5.7k; the lobes are one draw).
- New `tLip`, 1024 x 512 (Low and Medium 512 x 256), all four lobes side by side: folds converging on
  the seam with uneven spacing, cracks, scars, tears. Outer UV is cylindrical near the root and
  planar at the seam, mixed over 15% of the lobe.
- Wetness only inside and only below v = 0.8. The outer 1.2 m of the rim is dry, cracked, with a
  dark damp line where it turns in. Closed lips: roughness 0.78 or more, specular 0.35.
- `uLipSand` lies only where the skin holds sand and faces up, through `skin()`.

### Step 7. Dust that hugs the ground, sand that pours (fixes 4)

Pool sizes and draws are unchanged. Overdraw may not rise.

- **Flat puffs:** a per-puff height ratio (0.35 to 0.5 for ground dust) in a spare slot of the puff
  data, lying along the ground. Bow and flank puffs become 10 to 18 m long and 4 to 7 m high, twice
  as many at half the opacity, spawned from the berm crest.
- **No slab edges:** replace the fade against one height with one that also uses the noise, over
  60% of the puff's height.
- **Plume:** stays within 25 m of the ground at cruise, 60 m only at surge, breach and rear; puffs
  stretched 1.8x downwind, opacity 0.12 to 0.22, broken by a second noise read.
- **Sand from the grooves:** `emitShed` picks a groove, not a random s, and pours from its lower lip
  at 50 to 85 degrees round. Sheets 2 to 5 m wide on High, falling at real speed.
- Noise texture 128 to 256 px with one more octave.

### Step 8. Close-up scale cues and glow (fixes 9, 12)

- `tDetail` becomes `tGrit`, 1024 (Low 512) over 1.3 m: pores in loose clusters, hair cracks, and in
  the alpha channel small stones. Skin uses pores; sand uses grains. Strength 0.3 on worn crowns, 1 in
  sand.
- Stones caught in grooves: 180 on High, 300 on Ultra, 60 on Medium, none on Low, 8 to 30 cm, between
  s 50 and 105 m, 20 triangles each, merged into the rig mesh as a new part number. No new draw.
  None within 1 m of a hook, rope, pad or foot position.
- Glow: 35% of grooves, in broken lengths of 1 to 4 m from `tBodyA`, soft over 0.8 m of the wall,
  brightest at the floor, peak 45% of today's. No unbroken line over 5 m. The Vigor and surge
  drivers stay.

## 4. Order of work and checks

One commit each, captures after every step: 1, 2, 3, 4, 5, 6, 7, 8. Steps 1 and 2 are the largest
visible gain; stop and compare after them. Steps 1, 3, 4 share the shader and should be one person.
Step 2 and step 7 share `wormFx.js` and should be one person.

If time runs out, ship 1, 2, 3 and 6.

## 5. Cost budget

Targets to be measured, not results. "ms" is on the reference Intel UHD at 1080p, riding.

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Limit | +5% | +5% | +10% (about 9 ms of 92) | as High |
| Hide texture reads (now 8) | 4 | 5 | 7, + 7 inside 2.5 cm a pixel | 7, + 14 |
| Hide and lips, GPU | 0 or less | 0 | +5 ms | +7 ms |
| Furrow and bow | +0.4 | +0.6 | +2.0 | +2.0 |
| Dust | 0 | 0 | 0 | +0.5 |
| Worm JavaScript | -4 ms | -4 ms | -4 ms | -4 ms |
| Body triangles in view | 45k | 60k | 160k (now about 90k, estimated) | 220k |
| New GPU memory | 3 MB | 13 MB | 53 MB | 53 MB |
| Extra load time | 0.1 s | 0.2 s | 0.4 s | 0.4 s |

Low reads: body A, skin A, skin B, detail; it drops scars and relief from `tBodyB` in the pixel.

Order of cuts if High is over: relief march 6 to 4 steps, second skin read only within 60 m, close
tier one chunk, furrow shadow off.

Measure with `npm run perf -- --presets low,medium,high --scenes ride --no-attrib --repeat 3`
and `--cpu --presets low --scenes ride`, before and after, back to back against the base commit with
`--root`. Compare "best". The ride camera follows live terrain, so also pin a still pose
(`vw-saddle-default` below) for a like-for-like GPU number.

LOD distances:

| Tier | Low | Medium | High | Ultra |
|---|---|---|---|---|
| close (new) | none | none | 30 m, 2 chunks | 45 m, 2 chunks |
| near | 35 m | 70 m | 110 m | 160 m |
| mid | to 520 m | to 520 m | to 520 m | to 520 m |
| relief march ends | none | none | 2.5 cm a pixel (about 25 m) | same |
| furrow drawn to | 600 m | 900 m | 1500 m | 1500 m |

## 6. Capture views (`tools/views/v2-worm.json`)

All through `mountDevWaker`, High unless named.

| View | Time | Camera | Must show |
|---|---|---|---|
| `vw-hide-1m` | 0.66 | 1 m over the back at s 90 | cracks sunk, pores, grit, a stone in a groove |
| `vw-saddle-default` | 0.60 | rider camera, still pose | no slabs, sand in some grooves, rider small |
| `vw-saddle-noon`, `vw-saddle-night` | 0.50, 0.02 | same | no bright wires; glow in broken patches |
| `vw-flank-45` | 0.715 | eye height, 45 m, flat ground | berm, clinging sand, uneven rings |
| `vw-flank-noon` | 0.50 | same | grooves darker than crowns |
| `vw-contact-12` | 0.68 | eye height, 12 m from the flank | slump wedge, no clean line, no gap |
| `vw-bow-40` | 0.69 | three-quarter front, 40 m, cruise | bow heap, lips meet sand |
| `vw-head-closed-60` | 0.69 | as `worm-head-closed-60` | the name is old, there is no closed head: a parted maw (section 11) |
| `vw-lobe-side`, `vw-lobe-rim-15` | 0.60 | 70 m side; 15 m from a rim | thick flesh, torn dry rim, wet only inside |
| `vw-turn-inside` | 0.62 | inside of a 95 m bend, 60 m | folds bunched, outside smooth |
| `vw-wide-wake` | 0.69 | as `worm-front-wide` | trench and berms, low dust, no balls |
| `vw-top-noon` | 0.50 | as `worm-noon` | no masonry from above |
| `vw-300`, `vw-1km` | 0.70 | flat site, 300 m and 1 km | ring rhythm uneven, dust front visible |
| `vw-dusk-outline` | 0.75 | side, black | smooth uneven tube, nothing sticks out |
| `vw-low`, `vw-medium` | 0.60 | as `vw-saddle-default` | same animal, fewer layers |

Four consecutive frames of `vw-saddle-default` at 0.1 s check for swimming texture and shimmer.

Pass for every view: someone shown it without a caption says "giant worm", and nobody says scales,
plates, bricks, tyre or leather bag.

Harness note: with several browsers running, `npm run shots` failed twice (30 s screenshot limit,
120 s load limit). Holding the page's animation frames while the picture is taken fixed it: six views
in under six minutes. That was done in a scratch copy, not in `tools/shots.mjs`, which is not this
track's file.

## 7. Tests

`tests/worm-hide.test.js` (new):
1. Skin continuity: the shader source has no hide or furrow coordinate that uses the ring hash;
   the JS twin of the furrow distance is continuous across every groove (step under 2 cm).
2. No cells: on the CPU twin at 0.25 m, under 2% of the body lies in closed regions 1 to 6 m across.
3. Relief twin is <= 0 everywhere, >= -0.6 m, and exactly 0 in the saddle window.
4. Body map specification wraps at angle pi within the belly fold; at most two scars in any 40 m.
5. Palette: linear luminance hide 0.11 to 0.16, dust above hide, crack below 0.03, hue 25 to 40.

`tests/worm-visual-mesh.test.js` (edited): rings 1.5 to 6.5 m; length spread at least 0.9 m; no more
than four alike in a row; every groove from 58 to 96 m equal to a stored copy of today's; `ringOffset`
without an angle unchanged; close tier finite, unit normals, triangle limits; chunk edges sealed.

`tests/worm-furrow.test.js` (new): slopes never over 34 degrees; inner edge always under the hull for
a slithering spine; crest 1.2 to 2.2 m at cruise and under 0.6 m at a crawl; decays with age, never
negative; under 0.3 m at the Caller; no arrays made in 600 updates; `heightAt` calls under 30 a frame
at surge; a jump over 9 m starts a new strip.

`tests/worm-visual-fx.test.js` (edited): trail and skirt tests move to the furrow; puff ratio in range;
pool sizes unchanged; shed grains start within 0.6 m of a groove.

`tests/worm-mouth.test.js`: all stay green without looser limits (rim 44 to 48 m, no open edges, no
tooth through the hide at jaw 0.12 to 0.35). Add: rim thickness 2.5 to 4.3 m, no two lobes alike.
(The closed pose and its seam are gone, see section 11.)

Must stay green untouched: `callride-rig`, `worm-sim-*`, `perf-lod`. Then `npm run build`,
`npm run check-release`, and one `npm run playtest` for mount, ride and dismount.

## 8. Not achievable on this hardware, and the substitute

| Wanted | Why not | Substitute |
|---|---|---|
| Truly deforming sand | needs a live height grid and terrain re-tiling; terrain is another track's | a raised mesh over the terrain. The trench is an illusion: berms rise, the floor stays at ground level |
| Footing on the berms | the player walks on `heightAt` | the berm eases down round the Caller |
| Unique centimetre detail over 420 m | about 3 billion texels | unique 10 cm map plus a repeating skin tile and grit, mixed so the repeat cannot be found |
| Millions of triangles or tessellation | WebGL2 has none; Intel UHD vertex cost | folds in geometry only near the camera, relief march within about 25 m, slopes beyond |
| Volumetric dust with real light | far over budget | flat sorted puffs with the present self-shadow |
| Soft dust edges against the body | no depth texture in the forward pass | fade by height, noise and distance to the spine, as now but softer |
| Light bouncing in the grooves | no ray tracing | baked cavity, darker floors, the present warm bounce |
| Real muscle and skin simulation | CPU is already the limit on Low | travelling swell, sliding rings and bend folds in the vertex shader |
| 60 fps at High on Intel UHD | it runs near 10 fps there while riding, before this work | Auto already picks Low or Medium; High is for a real graphics card |

## 9. Risks

- The furrow's colour may not match the sand in every region. Check red shelf, salt pan and grey sand
  before going on to step 3.
- Brighter hide at golden hour can come close to the sand and lose the outline. Keep the bare flank
  under 0.55 of the sand.
- Long furrows at too even a spacing would read as a tyre or corduroy: keep the empty patches.
- `ringLayout` is shared with the ride rig: run `callride-rig` after every change to it.
- Shader cache keys (`waker7-*`) must be raised, or an old program is reused.

## 10. Hooks outside `src/worm`

None planned. If one is needed: under 15 lines, marked `// realism hook`, listed here.

## 11. The head without a closed pose (branch v2/worm-head)

Owner review: the closed, domed head is rejected. This applies to `vw-head-closed-60`, `vw-wide-wake`,
`vw-bow-40`, `vw-lobe-side` and `worm-front-wide`, and every cause was shape: a taper to 8.7 m, lips
curled into a smooth dome, a collar groove round it, a puckered slit, a mouth shut at cruise with its
teeth not drawn, and round finger-like lobes when open. **Nobody restores the dome.**

### Layouts tried (flat black outlines from front, side, three-quarter and above)

| Layout | Verdict |
|---|---|
| **A. Long heavy upper jaw, scoop below, short uneven sides** | **chosen**: reads as jaws from all four sides, uneven by nature, and the best part (the upper jaw) stays above the sand at cruise |
| B. An X of four near-equal jaws | too regular from the front, and one cleft lies along the crown like a slit |
| C. Two big side mandibles | rounded bulges at three-quarter |
| D. Long shovel lower jaw, short upper | strong, but its best part is under the sand whenever it ploughs |
| E. A, twisted round the axis | the clefts vanish from above |

First tries of A failed and are worth knowing. A flare at the hinge read as a swollen end on a shaft,
so the trunk runs straight into the jaws and only the torn rims stand out. An unsplit upper jaw was one
rounded end from the saddle and from above, so it is split deep, off centre, with a trough along the
crown. Broken teeth drawn as short round pegs repeated the complaint in small, so stumps are hollow and
splintered.

### Where it lives

- `mouth/jawShape.js`: the layout and its reasons (pure). `wormMesh.js`: `lipPoint`, `lipRimAt`,
  `lipSideAt`, `buildLipGeometry`, `layHead` (head rings at trunk size; the harness grooves are
  untouched). `wormSim.js`: `BODY.R_TIP` 20.4, `NECK_S` 58.
- `mouth/toothLayout.js`: `FRONT` teeth lead the instance list. `mouth/mouthLod.js`: they are always
  drawn. A tooth that would come out through the hide of a jaw is turned, shortened or left out
  (`hidePiercing` in `wormMesh.js`). At rest the inner teeth are a share (`REST`) that rises to all of them by jaw 0.35.
- `wormMaterial.js`: rings and skin run on over the jaws; torn rim and gum take the skin tile flat on
  along the nearest axis (the hide's own coordinates smeared there like wood grain).
- `wormSystem.js`: at cruise the existing lip spill runs at half strength, so sand pours from between
  the teeth. `wormFx.js` and `wormFurrow.js` are not touched.

### After the blind viewing (round 2)

People who saw the pictures without knowing the game still named a body part in the ride view, the
breach and the wide mouth from the front. All three causes were shape:

- **Ride view.** The jaws carried on the line of the trunk, so the rider saw a rounded end. They now
  bow out from the web on (`bow` and `turn` in `JAWS`): from the saddle the outline is a split upper
  jaw and two side jaws clear of the trunk, each with teeth against the sky. A raster test in
  `tests/worm-head.test.js` holds this from the ride camera.
- **Round hole with rings.** The gullet was a round pipe with even ribs. `gulletWall` is lopsided,
  bends down and to one side, and its ribs wander; the throat teeth follow it.
- **Straight-cut slabs.** The rim is a torn polyline with its own notches (`RIM`).

Also:

- **Front teeth are placed foot first.** `lipDeepAt` gives a point in the flesh, `footing` asks the
  drawn jaws of three presets in the three key poses whether the foot is inside, and the tooth runs
  from there out through the gum. Before, 24 to 39 of 67 had their foot in the air and looked like
  loose teeth. A tooth that finds no place is left out. The big ones (`TUSKS`) are placed by hand.
- **Mind the curve.** A tooth bends, so its point can stand up although its root lies flat: `STAND`
  limits the direction foot to point. Without it the upper jaw grew a crest.
- **The crack at the root of the jaws.** Tube and jaws have different corners, so their edges cannot
  meet. The jaws carry a skirt under the end of the body (`LIP.SKIRT`), the body a front flange.
- **The sunlit striped band in the head's shadow.** Only faces turned from the sun cast, and the
  shadow proxy was open in front, so low sun came in through the near flank and out of the mouth. The
  proxy has a lid now (`lid` in `buildBodyGeometry`).
- **Teeth under the sand** shrink to their root, so no points stick out of the sand by themselves.
- Making the tooth layout takes 0.3 to 0.8 s once at load on a busy PC (was about 0.15 s).

The thin stream of sand in `wh-14` was no part of the worm: it is a dust devil of `fx/ambient.js` that
stood behind the tip by chance.

### Side effects of the true head radius

`AI.COLLIDE` is the head radius + 1.8 m: 22.2 m (was 10.5, when the tip was thin). The glassbloom
shatter radius and pickup margin (27.6 m and 20 m, were 15.2 m and 9 m) follow the same number.
A wider worm fits through fewer gaps. On a 10 m grid over 12 x 12 km the free share falls from 85.9 %
to 84.2 % and the part of it that hangs together from 99.5 % to 98.6 %; all seven beacons stay in reach
(nearest rideable point 44 to 52 m away, was 36 to 45 m).
`PROP_BODY` counted the head radius a second time (the clearance from built pieces came to 43 m); it is
1 m now, so 23.2 m in all. The collision holds the trunk: the side jaws and their teeth reach 33 to
40 m from the axis and can brush a rock.

### Cost

Old head and new head in one browser, in turn (old, new, new, old), Intel UHD on a busy PC, so every
timing is an upper bound. Worm triangles, main pass, at the same body detail:

| | Old | New |
|---|---|---|
| Low, rest / open | 22,666 / 39,878 | 28,014 / 38,314 |
| Medium, rest / open | 48,462 / 75,790 | 59,610 / 73,470 |
| High, rest / open | 89,112 / 147,808 | 129,928 / 146,920 |
| Shadow passes, Low / Medium / High | 9,826 / 32,348 / 117,600 | 9,106 / 29,372 / 112,344 |

The open mouth and the shadows got lighter. **At rest the head draws more than the old one on every
tier**, because the old one was shut and drew neither teeth nor gullet. Those two are about 1 % of all
triangles in the frame on Low and Medium and about 2 % on High. GPU time on Low, fastest tenth of the
frames: rest 11.2 and 10.1 ms old, 10.6 and 10.4 ms new (an earlier run had the new head about 1.2 ms
dearer); open 13.2 and 11.6 ms old, 12.1 and 10.9 ms new. On Medium and High the readings swing by a
factor of two between equal runs and many are missing, and on Medium the new ones were mostly the
higher: **the +5 % budget there is not proven.** If it has to come down, lower `REST` in
`mouth/mouthLod.js` first; the front teeth stay.
