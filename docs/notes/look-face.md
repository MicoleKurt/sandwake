# look/face: the Caller's new head (face realism pass)

Built against `docs/specs/face-realism.md`. The track assignment put new files under
`src/player/head/` (the spec says `src/player/face/`), and these notes are `docs/notes/look-face.md`
(the spec says `docs/notes/face.md`). The module names map one to one; see "Files".

## What was built

- **Sculpt (spec 1, 2.2, 2.3).** `headSdf.js`: the spec's primitive table as an allocation-free
  signed-distance field in millimetres, with the bounding-sphere skip for the local rows and the
  asymmetry warp (max 1.5 mm). Tuning against captures: the malar rows a little fuller, the brow
  ridge 0.4 mm lighter, lips slightly thinner (radii -0.4 mm), the mouth groove shallower and
  rounder (radius 1.4 mm, blend 2.6 to 3), the philtrum shortened so it no longer dents the upper
  lip, a wider palpebral fissure (alpha range -1.36..1.32 instead of -1.25..1.21; the visible
  opening read as about 24 mm, now about 29 mm), lateral hooding, an alar crease, a mouth-corner
  pocket, a caruncle in the inner corner and a laryngeal bump. The tear trough from the
  "to add" list was tried and removed (it read as dark bags). Every landmark of 1.3 stays within
  2 mm (test).
- **Shell (2.4).** `headMesh.js`: the two-part ray grid (cranium and face from C0, then the neck
  from a sliding origin), density warps as specified, the surface relax with Newton projection,
  SDF-gradient normals, per-vertex occlusion (five taps along the normal) and convexity. Levels:
  L0 145 columns (38.1k triangles), L1 73 (9.7k), L2 37 (2.2k, no eye geometry), L3 19 (0.5k,
  start-up placeholder and the collar/cowl occluder).
- **Eyes (2.5, 5).** Each eye window is a grid-aligned rectangle removed from the shell (x 13..56,
  y -17..20 plus one column/row margin) and refilled by a ring patch: ring 0 is the analytic lid
  margin on the lid skin, the outer ring is the shell border (shared positions, no cracks), rings in
  between are blended, projected onto the field and relaxed (24 passes). Sectors are matched to the
  margin by arc length from the outer corner. Three rim rings inside the margin give the lid its
  rounded edge and a wet waterline; the innermost ends inside the eyeball. Eyeballs (radius 12,
  corneal bulge 1.1, rest gaze converging on a point 1.5 m ahead and 40 mm low) are dense polar
  grids in the rider's existing `eye` part: iris with fibres, collarette, crypts, two flecks in the
  right iris only, soft dark limbus, sclera darker and warmer toward the corners with thin veins,
  and the analytic lid shadow baked in. The existing clear-coat eye material gives the catch-light.
- **Ears (2.7).** A relief on the ear plane (helix chain, antihelix and crura, concha and canal,
  tragus, antitragus, lobe) on a polar grid, lateral and medial sheets sharing the rim, swung out
  25 deg (right ear 28 deg and 2 mm higher).
- **Skin maps (3).** `headTexture.js`: every texel of one atlas gets its 3D point by rasterising the
  meshes into UV space (L1 first, then L0, plus the closed lid under the windows for the painted
  eyes of L2). Albedo layers: zones, goggle tan, mottle and capillaries, freckles, lips (border,
  bow, darker line, dry centre), beard shadow and two-day stubble, brows as scattered tapered
  hairs, lids, crease, lash line, wet inner corner, crow's feet, broken forehead lines, one frown
  line, the cheekbone scar, ragged hairline with single hairs, dust in creases and at the
  hairline. A tangent-space detail normal map from a height field in true millimetres, and
  roughness by zone with noise. Nothing is mirrored.
- **Skin shading (4).** `headSkin.js` chains after the rider shader (own shadow, cascades, fog,
  far shadow all kept): curvature-weighted wrap diffuse, red-shifted penumbra on the own and sun
  shadow edges (the spec's `shT`), coloured occlusion on ambient, F0 0.028 (ior 1.4), no sheen.
  High and Ultra add a sky fuzz on grazing edges and a fine pore bump (faded by footprint).
  Normals are made NaN-safe and a final NaN guard keeps bloom clean (a collapsed lid-rim normal
  blacked the whole frame through bloom before the guard).
- **Groom (6).** `headHair.js`: cards walked along the sculpted scalp by a flow field (crown whorl,
  fringe forward and 25 deg to his right, sides down and back, back down), arched across (middle
  vertex raised 12% of the width), height profile per layer, pressed under the goggle strap and
  cups, kept 1.5 mm off the field, root-to-tip occlusion, colour root to tip with the bleached tip
  on the upper layers, ochre dust on upward cards. L0 480 cards (9.8k triangles), L1 220 (1.3k).
  Uses the rider's existing hair material and alpha strands (depth material and visibility rules
  unchanged). Cards that would cross the hairline stop and taper; the sideburns are painted.
- **Bake and levels (3.3, 7).** `headBake.worker.js` / `headBake.js`: a module worker builds, in
  order, L2 and L1 with the L1 groom and 256 maps (about 1.5 to 2 s), then L0 and its groom, then
  the full maps for the tier. Falls back to the main thread if workers fail. `head.js` swaps
  geometry and textures on stable mesh objects (one upload per frame), picks the level by head to
  camera distance with 15% hysteresis, and exposes `ctx.debug.face`.

## Files

New: `src/player/head/head.js`, `headSdf.js`, `headMesh.js`, `headHair.js`, `headTexture.js`,
`headSkin.js`, `headBake.js`, `headBake.worker.js`; `tests/face-head.test.js`;
`tools/views/look-face.json` (23 views from spec 9 plus `face-gamecam`).

## Edits to shared files (for the merge)

Only `src/player/riderMesh.js`, six one-line hooks, no reformatting:

1. Import: `import { createCallerHead } from './head/head.js';` after the cloth import.
2. Before the old head block: `const head = createCallerHead(ctx, { parts, occluderParts, skeleton, bones: { chest: iChest, neck: iNeck, head: iHead }, riderShader, shared: mats.shared, env: mats.env, farShadow });`
   and that block's opening `{` became `if (!head) {` (the old head, eyes, lids and ears).
3. The old hair block's opening `{` became `if (!head) {`.
4. After `meshOf.hood.visible = false;`: `head?.attach(rig);`
5. In `update`, after `updateEnv();`: `head?.update(dt);`
6. In `dispose`, after `clothRig.dispose();`: `head?.dispose();`

`facePoint`, `HC`, `HR` and the lid helpers stay defined (the goggles and hood still use them), so
the costume code is untouched. `?face=legacy` (or any error while starting) returns `null` and
the old head is built exactly as before. The new head adds its own skinned meshes named
`caller-face-l0..l3` to the rig before the rider collects its shadow meshes; for the performance
track's character LOD: `head.forceLod(n | null)` and `head.level`.

## Quality gating and cost

| | Low | Medium | High / Ultra |
|---|---|---|---|
| Skin levels used | L1 (to 10 m), L2, never L0 | L0 under 1.5 m, L1 to 12 m, L2 | L0 under 2.2 m (2.6 Ultra), L1 to 12 m (14), L2 |
| Maps | 512 (no L0 bake) | 1024 | 1024 |
| Skin shader | wrap, penumbra tint, coloured AO | same | + fuzz, + pores |
| Groom | L1 | L0 close, L1 otherwise | same |

Triangles at the game camera (5 m, L1): skin 9.7k + groom 1.3k + eyeballs 11.3k = 22k, against
34k to 42k for the old head at every distance under 25 m (the eyeballs are hidden beyond 25 m by
the rider's existing rule). Low is therefore cheaper than before; Medium adds one table-free
wrap term and two map reads (no measured perf run, as instructed; estimated well under 10% of
frame time because the head covers under 0.1% of the frame at the game camera).
Main thread: the L3 placeholder costs about 35 ms warm, 55 ms cold in Node (once at start-up);
the eyeballs about 5 ms. Everything else is in the worker (on this machine under heavy load the
L0 mesh and full maps arrived about 10 s after load; 2 s for the game-camera level).

Measured bake stages are in `ctx.debug.face.state().stages` (milliseconds since the worker
started).

## Not finished (plainly)

- **Patch seams.** A faint light line runs down each side of the nose bridge where the eye patch
  meets the shell, and close up (`face-eyes-macro`) a few stretched triangles fan from the inner
  corner toward the nose. The inner-corner rim rings fold slightly (hidden by the caruncle).
- **Lips** still read a little pursed in three-quarter and profile; the mouth groove shows as a dark
  notch in profile.
- **Not built:** blink, gaze darts, squint and pupil animation (`faceAnim`, spec 8); lashes as cards
  (the lash line is painted); brow cards; cornea refraction and parallax (spec 5.2; the existing
  clear coat gives the highlight); thin-part back-lighting of ears and nostrils; hair tangent
  highlights, alpha-to-coverage sharpening, hand-built hair mips and level cross-dither (the
  rider's hair material is used as it is); the separate pore micro tile (a procedural pore bump
  in the shader instead); the dual-lobe specular; `preview({ bare: true })` (hook 11), so
  `face-storm-bare` shows the wrap like `face-storm-wrapped`; per-tier re-bake on a runtime
  quality change (the maps baked for the start-up tier stay).
- **Not verified:** the cowl rule at full head pitch while riding (`face-ride` shows the chin in
  front of the scarf; no skin pokes through cloth in the captures checked), the beacon view.
- The face was built only from the numbers in the spec and procedural noise; looking at the
  front, three-quarter and profile captures it does not call to mind any specific person or
  character.
