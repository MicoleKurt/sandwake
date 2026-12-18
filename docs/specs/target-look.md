# Target look — "full 3D" bar

The owner reviewed the first foundation captures and rejected them as "not 3D enough
and not realistic". This file states the bar every visual package must now hit. It
overrides softer wording elsewhere. Sandwake stays an original game: we match the
*fidelity* of a modern third-person desert game, never anyone's characters, creatures,
props, HUD or scenes (PLAN section 1 still applies in full).

## What was wrong in the first captures

1. The figure was a cone with a ball on top. It must be a person.
2. Rock ground was a flat plane with a blurry blotchy texture. Rock must be geometry.
3. Light was flat and hazy at every hour. No visible sun, weak shadows, no contrast
   between lit and shadowed sand, golden hour not golden.
4. Dune crests showed stair-steps; ripples showed zigzag artefacts from mesh
   triangulation.
5. Nothing in the foreground to sell scale. Far terrain read as low-poly.
6. The whole frame was low in saturation and washed towards white.

## The bar

### Light
- Clear desert air by default: a deep saturated blue zenith, paler horizon, a visible
  sun disc with a restrained glare. Haze belongs to distance and to storms, not to
  everything.
- The sun is hard. Lit sand is pale gold; shadowed sand is a clearly darker, cooler
  brown. A dune crest shows a crisp terminator: bright windward face, dark slip face.
- Shadows are deep, sharp near the caster and long at low sun. Dunes shadow other
  dunes at distance (not only within a small shadow map near the camera): combine a
  cascaded or camera-following shadow map for near detail with a terrain horizon /
  height-ray shadow term in the terrain shader for far self-shadowing.
- Ambient occlusion grounds every object: contact darkening under the character, at
  rock bases, in creases (screen-space AO on High and above, baked cues below).
- Tone: filmic, mid-contrast, blacks not crushed, whites not blown, saturation
  natural. Golden hour is actually amber with long blue-violet shadows.

### Sand
- Crests are knife-sharp in silhouette at any distance: enough vertices near the
  camera, and crest-preserving sampling so LOD never rounds or stair-steps a ridge.
- Ripples are real relief up close: parallax or displaced, shadowed by the sun at low
  angles, 8–15 cm wavelength, perpendicular to wind, absent on slip faces. No
  triangulation patterns, ever.
- Near the camera: individual grain sparkle, footprints with raised rims, small
  pebbles and drift lines. Sand streams off crests in wind.

### Rock
- Towering eroded sandstone: buttes, fins and spires 80–300 m tall as real meshes
  with silhouette detail: stacked strata ledges, vertical fluting, overhangs, talus
  skirts of fallen blocks, sand drifted against the base. Deep reds and ochres with
  crisp horizontal banding, desert varnish streaks, strong AO in crevices.
- Rock ground (shelves, pavements) has cracks, steps and loose stones in geometry or
  strong parallax, never a smooth plane with a soft texture.
- Rock formations must be visible from the dune sea as landmarks on the horizon.

### The Caller (player character)
- A correctly proportioned, articulated human, about 1.8 m: head, neck, torso, upper
  and lower arms, hands, thighs, shins, boots, built as a skinned or segmented mesh
  with smooth joints. Layered cloth with folds: hooded mantle, robe, wraps, sash,
  pack. Reads as a person from behind at 6 m and in silhouette at 100 m.
- Animated: idle breathing and weight shift, walk and run cycles with arm swing,
  foot plant, torso lean and bob, jump, slope-aware foot placement, cloth and sash
  moving with speed and wind. Casts and receives shadows.
- Original costume per PLAN section 1 (pale layered robes, crimson sash, brass
  goggles, woven pack frame with bone horn).

### The Waker (creature)
- Massive and solid: thick body with chunky geometric plate relief that catches hard
  light and casts shadow on itself, deep fissures, heavy self-occlusion. Its own
  design per PLAN 3.2: four-petal beaked jaw, bone ram-crest, sail-spines, teal seams.
- When it surfaces or rears, a towering, lit, volumetric-looking dust cloud boils
  around its base and trails behind; sand sheets pour off the body. The cloud has
  depth, self-shadow shading and soft edges, not flat sprites.
- It can rear its front third 40–60 m above the dunes so it towers over the player.

### Composition and scale
- Typical frame: character in the foreground on rippled sand, a sharp crest leading
  the eye, rock landmarks mid-distance, the creature or the ringed planet beyond.
- Scale cues everywhere: footprints, pebbles, cairns, distant birds or dust devils,
  atmospheric depth between layers.

## Method (mandatory)

Coders can now see their work. `npm run shots` renders named views headlessly to
`shots/*.png` and prints page errors, including GLSL compile errors. Every visual
package must:

1. Capture before changing anything.
2. Work in short loops: change, capture, open the PNG, judge it against this file.
3. Add views for its own feature to `tools/shots.mjs` (`VIEWS`) so reviewers can
   reproduce them.
4. Finish only when its captures would pass as a screenshot from a current
   third-person desert game. "Compiles" is not done; "looks right" is done.
5. Hold 60 fps at Medium. Expensive effects go behind quality presets.
