# Beacon realism — direction for the seven Beacon Spires

Owner's bar: "make all super realistic like playing premium game like super realistic". A spire is
the thing the player rides toward for kilometres and then stands under, so it is judged twice: as
architecture (does it look built, old and heavy) and as light (does the beam look like light in
dusty air). This file is the work order for the `look/beacons` track. It adds to
`realism-bible.md` and `target-look.md`; where it is more specific it wins. It replaces the
dimensions, colours and beam maths of `wp2-caller-world-map.md` sections 5.2 and 5.3. It does not
change section 5.1 (sites), 5.4 (interaction, events, timings) or section 8 (objectives, finale).

Written against commit `c7720c7` (integration). The art director writes no game code.

## 0. Scope and standing rules

**Owned by the track** (edit freely): the spire, pedestal, court, ring, beam, glow and waking
*visuals* in `src/world/beacons.js`; new files under `src/world/beaconLook/` (does not exist yet);
`tools/views/beacons.json` (keep every existing view name and camera as it is) and
`tools/views/look-beacons.json` (new); `tests/beacons-spire.test.js` and new
`tests/look-beacons-*.test.js`; `docs/notes/look-beacons.md` (new).

**Frozen inside `beacons.js`** (do not change behaviour or exported values): `BEACON_ORDER`,
`BEACON_TOTAL`, `computeBeaconSites`, `WAKE`, `PED_SIDES`, `stepWakeProgress`, `nextNear`,
`ignition`, `finaleBeam`, `beamHalfWidth`, `beamStorm`, `triangleSdf`, `collide`, `toLocal`,
`light1`, the prompt, every event, the save-restore path (`s.ign = Infinity` shows a lit spire at
once), `spires`, `lightAll`, `lightBeacon`. The pedestal footprint is the collider, so it keeps
its plan.

**Not ours** (read only; section 4 lists what to ask for and what to do if the answer is no):
`heightfield.js` (the plinth mound), `scatter.js` (rock pavement), `sandMaterial.js`,
`rockMaterial.js`, `sky.js`, `fx/*`, `player/*`, `ui/*`, `main.js`, `core/*`.

- All art is generated in code. No downloaded models, textures, fonts, photos or audio. Original
  work only: no names, symbols, scripts or designs from any existing film, book or game. The
  incised marks in 3.5 are abstract tallies, not letters. Leave the Credits line alone.
- Read the tier from `ctx.quality.name` in our own modules. Low must not get slower than now.
  This track may add at most **2% of the Medium frame with a spire in view** (about 0.4 ms of the
  19–21 ms measured on the owner's Intel UHD) and nothing when no spire is within 1.5 km.
- Bakes and geometry builds run once, in slices of at most 8 ms per frame (the current lazy
  `buildStep` pattern). No per-frame allocation. No new lights (see T1).
- `npm test` and `npm run build` pass before every commit. Never commit `shots/`.

**What was checked for this document.** All twelve reference captures in `integration/shots`;
all of `src/world/beacons.js`; `scatter.js` (rock pavement), `heightfield.js` (plinth stamp),
`quality.js`, `post.js`, `sky.js`, `particles.js`, `shadows.js`, `tools/shots.mjs`,
`tools/views/beacons.json`, `tests/beacons-spire.test.js`, `docs/notes/lighting.md`; and two
numeric probes of `heightfield.js` (plinth shape at all seven sites, lines of sight for the far
views). Two attempts to take extra diagnostic captures timed out on the shared GPU, so one
reading below is marked *confirm by capture*. `src/world/beaconLook/`,
`tools/views/look-beacons.json` and `docs/notes/look-beacons.md` do not exist at this commit; the
track creates them. `ad-beam-3km`, `ad-beam-3km-night` and `ad-apron-side` were taken on an older
build (the placeholder Caller is in frame); they are judged for the beam and the rock only.

---

## 1. What is wrong now

### 1.1 Frame by frame

**`spire-day-plinth`** (10 m from the shaft, morning).
- The shaft is a stack of identical wedges. Each course is one block as wide as the whole face
  (5.6 m by about 2 m) with no vertical joint, so nothing says "masonry"; it reads as stacked
  foam board. Each course is turned a few degrees from the one below, so corners overhang in a
  sawtooth: a misaligned stack, not a twisted tower.
- One flat grey-tan from top to bottom. The lowest course is as crisp as the highest: no rounding,
  no undercut, no paler sand-blasted band, no sand against the foot.
- The "cracks" are thin curved pen strokes, the same swoosh on every block. They are noise
  contour lines and are the strongest procedural tell in the frame.
- The seam is a flat dark-teal stripe with green edges, painted on the surface in daylight, and it
  zigzags at every course. It reads as tape.
- The pedestal is a clean cream extrusion, paler than everything round it, with a machined bevel
  and no joints. It reads as cast plaster.
- **The paved court is missing.** The code builds about a hundred flagstones and a sand bed, but the frame
  shows red jointed bedrock right up to the pedestal, a thin pale ring at its foot, a black gap
  at one corner, and a few white low-poly "tents" lying on the red rock (the fallen fragments:
  nine squashed icosahedra). See 1.2 for the cause.
- Three unrelated colours meet with hard edges: red bedrock, grey shaft, yellow sand. Nothing
  shares dust with anything else, so the monument looks dropped on.
- Nothing is human-sized: no step, no door-height opening, nothing at hand height. The Caller
  raises a hand toward nothing.

**`spire-gamecam-golden`** (100 m, golden hour, unlit).
- A pin on a pitcher's mound. The shaft is an antenna, the ring a thin hoop with leopard blotches,
  the brackets hairlines. Nothing has mass.
- The mound is a perfect circle with concentric contour lines, saturated salmon, meeting the sand
  on a clean ellipse. It is the same machined cone at all seven sites (1.2).
- The sunlit and shaded faces of the shaft are almost the same value at the hour when they should
  differ most.
- A turquoise line is visible down the shaft in daylight at 100 m. It pulls the eye and says
  "science-fiction prop", not "ancient".

**`spire-gamecam-lit-dusk`** (100 m, lit).
- The beam is a neon tube: a saturated white-cyan core of constant brightness from the cap to the
  top of the frame, with sawtooth edges where it overlaps the zigzag seams, inside a rectangular
  teal haze with straight vertical sides.
- The whole spire has turned into a pale mint cut-out. Form, joints and material are gone.
- The mound and the sand receive no light at all. Fifty metres from a light that reaches the
  top of the sky, the ground is as dark as in the unlit frame.

**`spire-lit-night-300m`** (300 m, night, lit).
- The beam is a strip light: a soft band about 90 px wide with a 14 px white core, equally bright
  at the ground and at the top of the frame. The glow gets *wider* with height, which is upside
  down: dust is thickest at the ground.
- The spire is burnt into the core. You cannot see the monument at all.
- Dunes stay moonlit grey right up to the foot. No light pool, no lit dune faces.

**`spire-lit-plinth-night`** (10 m, night, lit).
- Marshmallow. Every stone face is the same flat mint white. The light has no direction: tops,
  undersides, near and far faces are equally bright. The ring and brackets are flat pale shapes
  with no shadow side. A wide rectangular bloom sits over the shaft.
- The seams are white strips with jagged pieces. Nothing shows that the light comes *from* them.
- The bedrock under the camera is nearly black: the light does not reach the ground.

**`spire-unlit-dusk`** (10 m, looking up, dusk, unlit). The best frame, and still:
- A full-height turquoise neon stripe on a spire that is supposed to be dormant.
- The ring is a perfect smooth torus with orange highlights and black camouflage blotches: a
  CG doughnut. No segments, no joints, no fixings.
- The stone is one dark purple-grey. The side facing the sunset and the side facing the night
  sky are the same colour.

**`spire-waking-dusk`** (wake progress 0.55).
- A progress bar painted on a tower. The lower half of the stripe is a bright tube with a hard
  flat top edge, the upper half the same dim stripe. No leading edge, no warm-up, no light on the
  stone beside it beyond a thin rim, no dust shaken loose, no change on the ground, nothing
  moving on the ring.

**`beam-3km-dunes`** (3 km, day, lit).
- A ruler line: 4 px wide, one cyan, one brightness, from the dune crest to the top of the frame,
  straight through the planet. It reads as a HUD marker or a debug gizmo.
- The spire is not in the picture at all. From this viewpoint it never can be: the probe puts
  the top of even a 52 m spire 46 m below the sight line. The view judges the beam only.

**`ad-beam-3km`, `ad-beam-3km-night`** (older build, 3 km).
- Same hairline. At night it is a hard saturated vector line that lights nothing: no glow where
  it meets the crest, no dust, no falloff, and it ends square on the dune.

**`ad-apron-side`** (older build, First Camp apron; no spire in frame).
- Faceted, flat-shaded boulders sitting *on* the ground with no burial and no contact shadow.
  Our fallen fragments have exactly this fault today.

**`rocks-spire-base`** (a natural rock spire, for comparison).
- This is the bar for grounding, and the natural rock already beats the monument: a sand drift
  leans on the base, boulders are half buried in it, recesses are dark, the colour changes with
  height. The beacon has none of the four.

### 1.2 Causes in code

| What you see | Cause |
|---|---|
| Court missing, fragments as "tents", black gap at the pedestal | `scatter.js` lays a welded rock pavement 0.06–0.55 m **above** the heightfield wherever the ground is rock (`PAVE.LIFT/DOME/STEP`), and excludes only a 4 m disc at each beacon (`nearExclusion(x, z, 0, 4)`, two call sites), where it tucks 0.45 m *down*. Our flagstones top out at +0.05–0.09 m and the sand bed at +0.04–0.24 m, so both are under the rock everywhere beyond 4 m. The ground-glow decal (+0.07 m) is buried the same way. *Confirm by capture* (`lb-diag-court-top`). |
| Machined circular mound | `plinthRock()` in `heightfield.js`: flat to r = 16 m, then a rotationally symmetric cone at slope 0.4 with 0.5 m terraces. Probe: the top is flat to 0.000 m and the profile is identical at all seven sites (−1.52 m at r 20, −3.52 at 25, −5.5 at 30), standing 6–8 m above the sand. |
| Stack of wedges, sawtooth corners, zigzag seam | `buildMonolithGeometry`: one block per face per course; `rot` is constant within a course and steps between courses (75° over 34 m). |
| Swoosh cracks | `swCrack` = a threshold on `abs(noise − 0.5)`: an iso-contour of smooth 3D noise. |
| Flat sun/shade, mint wash at night | Three self-lighting terms stacked: an emissive "sky fill" (`albedo × sky × 0.24`), a view-dependent rim, and seam spill `0.35 × albedo` reaching half a metre; plus a `PointLight` of intensity 80 parked 7 m up *on the camera's side of the shaft*, so every face the player sees is lit head-on. |
| Daylight turquoise stripe | Seam hum `0.08` (+0.06 at night) of a saturated colour over the full height, not scaled by exposure. |
| Leopard ring | Patina = one smooth-noise threshold at 0.4 m scale, unrelated to the shape. |
| Neon-tube beam | Gaussian core + exponential halo with no physical profile; brightness `exp(−h/1100)` (flat over any normal frame); halo extent grows with the beam width (wider upward); fixed `× 7`, `× 0.4` at night; minimum width 4 px with no energy loss, so far away it is a full-bright line. |
| Glow drawn over the cap | The crown sprite is pushed 3.5 m toward the camera to dodge the cap. Light that ignores the object in front of it. |
| Ground stays dark | The point light has range 70 m and sits beside the camera; the decal and the paving glow are buried (row 1). |

---

## 2. The target

### 2.1 The idea

A beacon spire is a signalling instrument built by people who hauled every stone across the erg.
The **shaft** is foreign stone, dark and hard, cut and fitted. The **base** is the stone of the
place. The **fittings** are bronze, cast in pieces and bolted. It has stood long enough for the
wind to undercut its foot, for sand to drift into its lee, for green run-off from the bronze to
stain the stone, and for blocks from the top to fall and half bury themselves. The names are
voices (Hum, Tooth, Bell, Lantern, Choir, Voice, Reed), so every part looks like part of an
instrument: a sounding hoop, a throat, a lantern.

Lit, it does not glow all over. The stone stays dark. Light comes out of three places — the
slots in the faces, the door-high niches at their foot, the lantern at the top — and you can see
what it hits and what it misses.

### 2.2 Anatomy (standard spire; 3.10 varies it per site)

Heights are above the plinth top. `pedestalTop` stays 1.6 m.

| Part | Dimensions | Notes |
|---|---|---|
| Court | radius 12.4 m, kerb to 13.2 m | Flagstones in a sand bed, ringed by a kerb of dressed blocks 0.45 m high (sitting height), broken on the windward side. |
| Steps (pedestal) | three tiers, sides 9.6 / 8.4 / 7.2 m, risers 0.3 / 0.3 / 1.0 m | Same plan as now (it is the collider). Built of separate blocks 1.2–1.8 m long. One **wake plate** per side: a bronze palm plate 0.5 m square, centre 1.1 m above the court, in the face of the top tier. |
| Shaft | 46 m tall (was 34), side 6.4 m at the foot to 3.0 m at the top, three-sided, **continuous** 60° twist | Five stages of heights 13.2 / 10.8 / 8.8 / 7.3 / 5.9 m, each closed by a string course 0.55 m high that projects 0.18 m; the face steps in 0.10 m above each. |
| Courses | 1.5 m (first), 1.2 m falling to 0.75 m at the top | Running bond: 4 blocks per face in stage 1 down to 2 in stage 5; a vertical joint never sits within 0.25 m of one in the course below. |
| Niche | 2.1 m × 0.9 m × 0.45 m deep, one per face, foot on the pedestal top | A blind door, the height of a person. A bronze grille at its back. The seam starts at its head. |
| Seam | slot 0.24 m wide, 0.30 m deep, up the middle of each face from the niche to the lantern | Lined with dark glass inlay in pieces 0.9–1.4 m long, bronze edged. About one piece in nine is missing; the lowest 2 m is choked with sand on the lee faces. |
| Sounding hoop | radius 7.4 m, centre 32 m up, band 2.2 m tall × 0.5 m thick with 0.9 m flanges top and bottom | Nine cast segments with flanged, riveted joints. Three cast arms rise from a collar at 28.5 m; three stay rods come down from a second collar at 37 m. The collar rides on a fixed bronze race let into the stone. |
| Lantern | 6 m tall on top of the shaft | Three bronze fins continue the arrises, tied by two rings; inside, a faceted glass throat 1.6 m across and 3 m tall, open at the top. One corner of stage 5 has lost three to five blocks. |

Total 52 m above the pedestal. At 3 km on a 1080p frame (62° field of view, 3.3 m per pixel) that
is a 16 px needle with a 4–5 px bar two thirds of the way up and a pronged head: a silhouette no
rock formation has. The Waker rearing beside it reaches the hoop.

### 2.3 Materials

Scene-linear albedo; hex is the sRGB swatch.

| Surface | Colour | Roughness | Where |
|---|---|---|---|
| Shaft stone, fresh | `#5C5148` | 0.78–0.90 | Lee faces, above 8 m. Sunlit at noon: Y 95–130. |
| Shaft stone, sand-blasted | `#94866F` | 0.55–0.65 (smoother, tool marks worn off) | Windward faces below about 7 m, fading out by 10 m; arrises everywhere. Sunlit at noon Y 130–160, always darker than sand. |
| Desert varnish | `#3B342E` | 0.55 | Under string courses and in the lee of the hoop, vertical streaks 0.2–0.6 m wide. |
| Site stone (steps, kerb, flagstones) | the pale bed of the region's rock palette (`paletteForRegion`), fallback `#A08C72` | 0.80–0.92 | The base belongs to the place; the shaft is imported. Never cream, never paler than the sand. |
| Dust | the terrain's sand colour at the site (`sandColorAt`), fallback the existing `REGION_SAND` | 0.95 | On every ledge, in every joint on the lee side, heaped on the hoop's upper flange. |
| Bronze, oxide | `#5A4630`, metalness 0.7 | 0.50–0.60 | Most of the metal. |
| Bronze, bare | `#8E7A45`, metalness 0.95 | 0.25–0.35 | Rubbed edges, rivet heads, the wake plates (polished by hands). 5–15% of the area. |
| Verdigris | `#5F8F7C`, metalness 0.05 | 0.85 | In recesses, under flanges, in streaks below rivets. Never on up-facing faces (those carry dust). |
| Verdigris stain on stone | `#6E9484` at 25–40% | — | Streaks 0.15–0.4 m wide and 1–4 m long below every bronze fixing. |
| Seam glass, unlit | `#0B1A18` | 0.20 | Reads as a dark slot with an occasional glint. |
| Light | `#9CFFE6` (core) to `#3FE0C0` (edge) | — | The game's teal. Do not let it drift toward blue (T9). |

### 2.4 States, in visible terms

**Unlit, day.** Dark stone, pale scoured foot, green-brown metal. The seams are shadow lines. No
teal anywhere in the frame. The hoop hangs 12° out of level with sand heaped on its low side.

**Unlit, dusk and night.** A faint breath of light in the three niche grilles and the lowest 3 m
of each seam only, on the existing 0.2 Hz pulse. At night it lifts the niche about 10–15 Y above
the stone round it; by day it is nothing. The west faces are warm, the east faces cold.

**Waking** (the 2.5 s hold; timings unchanged). The wake plate under the Caller's hand brightens
first. Light climbs the seam piece by piece: each glass piece catches with a short overshoot,
missing pieces stay dark, the leading piece is twice as bright as those below, and the three
pieces behind the head are still warming up. As the head climbs, the light on the Caller, the
steps and the court moves with it. Sand trickles from the low side of the hoop and takes over two
seconds to reach the ground. Let go, and the pieces go out from the top down with a short
afterglow.

**Ignition** (the existing 2.7 s timeline). Seams flood to the top. The hoop levels and dumps its
sand in one curtain, then starts to turn. At 1.2 s the lantern catches with a flash, dust jumps
off every string course and a low dust ring runs out across the court. The beam goes up as a
front of light, lighting the thick ground dust first. Over the next few seconds the flicker
settles.

**Lit, day.** The spire looks as it does unlit, plus thin bright seams, a blazing lantern, a
turning hoop. The beam is a pale thread, brightest just above the horizon haze and fading as it
climbs. No light pool on the ground (the sun wins).

**Lit, dusk.** The shaft is a dark shape against the sky with bright seams. The lower few hundred
metres of the beam sit in a soft glow that narrows with height. The court and the near slope of
the mound carry a faint teal lift.

**Lit, night.** The stone is still dark: you read the shaft as a silhouette inside its own glow,
with razor-bright seams whose side walls shade from bright to dark. The inner face of the hoop
and the undersides of the string courses are lit (the light comes from the seams, below and
inside); their tops are dark. The court is lit most at the foot and falls away; the far sides of
fallen blocks and of the kerb are dark; the Caller is rim-lit on the spire side with a shadow
pointing away from the shaft. Dune faces that look at the spire are lit out to about 150 m; faces
that look away are not. The beam is bright and wide in the ground dust and thins to a faint
thread with height; it has no visible end. Dust motes drift through it and light up as they
cross.

### 2.5 How it sits

`PREVAILING_WIND` is (0.866, 0.5), the direction the wind blows toward: it comes from the west-north-west, so **windward is −x −z and lee is +x +z**.
On the windward side the court is scoured bare and the kerb is undercut. On the lee side a drift
0.6–1.1 m high lies against the steps and trails 6–9 m downwind across the court, and a larger
apron of sand runs down the mound. The lowest metre of everything is 15–40% darker than the stone
3 m up. Fallen blocks are real blocks from the top stage, the same size as the gap they left,
tilted and half buried on the side they fell. A broken causeway and two low marker stones lead
down the mound on the side facing First Camp.

---

## 3. Build list, largest visible gain first

Each item: what and why, how, tier and cost, what done looks like. "Cost" is against today's
frame on the owner's Intel UHD.

### B1. Honest light: stop the wash
*Fixes four of the twelve captures on its own.*

- Delete the emissive sky fill and the rim term from the stone shader. The scene's hemisphere
  light already supplies sky and bounce; the extra term is what flattens sun against shade.
  Check bible item 2 (night shade Y ≥ 35) by capture; if it fails, lift with
  `reflectedLight.indirectDiffuse`, never with emissive.
- Keep exactly one `PointLight` (T1). Put it **on the shaft axis**, not beside the camera:
  height `1.6 + 0.3 × H` when settled, range 180 m, decay 2. Inside the shaft its `N·L` on the
  shaft faces is negative, so the stone stays dark, while the court, steps, hoop underside, the
  Caller, the rock and the dune faces turned toward the spire are lit correctly by three.js.
  Tune intensity by capture to the night numbers in 5.3. By day multiply by the atmosphere's
  night factor so it adds under 3 Y.
- Seam light is local. On the slot's side walls: `albedo × v × 0.5 × (1 − depth01)` (bright at
  the glass, dark at the lip). On the face beside the slot: `albedo × v × 0.06 ×
  exp(−d / 0.35)`. Nothing else on the stone is self-lit.
- Under-lighting: surfaces that face down or inward near a lit seam (string-course soffits, the
  hoop's inner face) get `albedo × v × 0.25 × baked soffit mask`. This is the cue that says the
  light comes from below and inside.
- **Exposure-compensated emissive.** Every emissive is authored as a display value `v` and written
  as `v / max(uExposure, 0.05)`, reading `ctx.world.atmo.uniforms.uExposure` by reference.
  Targets: unlit hum 0.10 at night, 0.05 at dusk, 0 by day; wake plate 2.0; lit seam glass 4.0;
  lantern throat 12; beam core at the mouth 2.4 at night, 1.1 by day. The bloom threshold is
  1.5 on the same scale, so seams, lantern and night beam bloom and nothing else does. This
  replaces the fixed `× 7` / `× 0.4` and removes both the night blow-out and the noon stripe.
- The shaft-glow card fades in between 400 m and 900 m (it is at 45–160 m now) and shows only
  the seams' combined width. Close up, the real seams carry the look.

Tier: all. Cost: negative (one texture fetch and three terms removed per stone pixel).
Done: `spire-lit-plinth-night` shows dark stone, bright seams with shaded reveals, lit soffits,
and a lit court; `spire-gamecam-golden` shows a sunlit face at least 2.5× the shaded face.

### B2. The beam as light in dusty air
New file `beaconLook/beam.js` (shaders and the pure maths below, unit-tested), replacing
`BEAM_FRAG`, `CROWN_*` and the halo. `beamHalfWidth` and its test stay: it is the column radius
`r(h)`.

- **Lateral profile: a lit cylinder, not a Gaussian.** `c = sqrt(max(1 − x², 0))`, `x = lateral /
  r(h)`, edge softened over one pixel. Bright through the middle, finite soft edges.
- **Falloff with height: two dust layers.** `D(h) = 0.65 exp(−h / 60) + 0.35 exp(−h / 500)`. The
  ground layer makes the first 150 m visibly brighter in any frame; the high layer thins to a
  thread. Multiply by `1 − smoothstep(0.6, 1, v)` so the last kilometre fades out. No visible
  top.
- **Aureole** (light scattered twice): a Gaussian of sigma `4 r` at the ground shrinking to
  `1.5 r` by 200 m, intensity `0.25 × exp(−h / 60) × (1 + 3 × storm)`. Widest at the ground,
  gone by 250 m. This replaces the halo that widens upward.
- **View angle.** With `mu` = cosine between the view ray and straight up: path length through
  the column `1 / max(sqrt(1 − mu²), 0.3)` and a forward lobe `1 + 1.8 × max(mu, 0)⁴`. Standing
  under the beam and looking up, it pours overhead up to three times brighter than from the side.
- **Distance.** `T = exp(−d / 9000 × (0.4 + 0.6 exp(−h / 250))) × (1 − 0.85 × storm)`: the foot
  sinks into horizon haze first, so from 3 km the brightest part is a little above the horizon.
- **Energy-conserving minimum width.** When the 2 px clamp is wider than `r(h)`, multiply by
  `clamp(r / rClamped, floor, 1)` with floor 0.30 by day and 0.45 at night, and shape the clamped
  profile as a Gaussian of 1.6 px full width at half maximum. Far away it is a soft thread that
  never vanishes, not a full-bright ruler.
- **Strata.** One fetch of the existing 32³ noise texture at `(h / 140, time × 0.01 along the
  wind)`, ±22%: the beam brightens where it crosses haze layers. At night add ±4% scintillation
  beyond 1.5 km.
- **Day colour.** Mix the core toward white by `0.55 × (1 − night)` and bias it toward green so
  additive over a blue sky it still reads teal-white, not cyan.
- **Quad extent per row.** The mesh spans `±6 r` below 250 m and `±1.5 r` above (vertex shader),
  not `±10 r` everywhere. At the plinth the current quad covers about half the screen with
  additive blending; this cuts it to a strip.
- **Lantern glow** replaces the crown sprite: a camera-facing sprite centred in the glass throat,
  **depth-tested with no push toward the camera**, so the bronze fins cut it. Dark fins against
  a bright throat is the first occlusion cue. Minimum size 3 px at night, 2 px by day.
- **Ignition front.** During `ignition().grow`, light the column up to `hFront = grow × length`
  with a bright head 80 m long (× 2.5, decaying with the existing `pulse`). The ground layer
  lights first because `D(h)` is large there.
- `finaleBeam` width and band still multiply `r(h)` and add the travelling band; check
  `finale-sky`.

| Tier | What runs | Cost |
|---|---|---|
| Low | cylinder profile, falloff, distance, minimum width; no aureole, no noise | cheaper than now (no hash noise, quad a tenth of the area) |
| Medium | + aureole, + strata (1 fetch) | under 0.1 ms at the plinth, 0 beyond 300 m |
| High | + scintillation, + motes (B11) | under 0.2 ms |
| Ultra | + three soft shadow wedges from the lantern fins in the aureole within 40 m | under 0.3 ms |

Done: `spire-lit-night-300m` shows a column that is wide and bright in the ground dust and thins
upward, a dark spire inside it, and a dune crest hiding its foot; `beam-3km-dunes` shows a pale
thread that fades with height and is brightest just above the haze.

### B3. The shaft: form, scale and masonry
New file `beaconLook/shaft.js` exporting a pure, seeded `planShaft(params)` (courses, joints,
stages: plain data, unit-tested) and `buildShaftGeometry(plan, lod)`. `buildMonolithGeometry`
stays exported and calls them, so the existing test still runs.

- **Continuous twist.** Rotation is a function of height: the bottom ring of a block uses
  `rot(y0)`, the top ring `rot(y1)`. Arrises become three unbroken helical lines; the seam is a
  smooth helix. No sawtooth. Total twist 60°.
- **Stages and string courses** per 2.2. A string course has a sloped top (sheds sand; dust sits
  on it), a square face and a drip undercut 6 cm deep that throws a hard shadow line onto the
  wall below. These five shadow lines are what you read at 300 m.
- **Ashlar.** Every block is its own outer face plus a 3 cm chamfer on all four edges, flat
  shaded, with vertex AO 0.45 in the joint and 1.0 on the face. Joints are therefore geometry
  and AO: they survive any distance without aliasing and need no texture. Per-block attributes:
  tone, a hash, block size (for B5's drafted margin), and block-local UV in metres.
- **Base erosion (lowest three courses).** Chamfers grow from 3 cm to 18 cm. One lower corner
  in four is spalled (a diagonal cut 10–25 cm). Joints open to 2–5 cm with deeper AO. On the two
  windward faces the profile is pulled in 6–10 cm along a wandering line between 0.3 and 1.2 m
  above the pedestal: the sand-blast undercut. One block per face has lost a flake 3–5 cm deep.
- **Niche, seam slot, glass pieces** per 2.2. The slot floor carries the seam mask as now
  (`aFace.x = 1`), plus a per-piece id and a present/missing flag so B7 can light pieces one by
  one. The side walls carry `depth01`.
- **Built details** (near LOD only): lifting bosses, 12 cm square knobs left on one block in
  nine; square sockets 15 cm across at 2.4 m centres along each string course; bronze cramps
  across one joint in twelve.
- **Top damage.** Three to five blocks missing from one corner of stage 5; the same blocks lie
  in the court (B4), on the lee side.
- **Three LODs**, cross-faded by dithered discard over 100 m (T7). Near (under 300 m): at most
  14 000 triangles. Mid (300–1500 m): stages, string courses, niches, seam slot, hoop and
  lantern as plain surfaces, at most 900 triangles for the whole spire in one draw. Far (beyond
  1500 m): at most 150 triangles, one draw for all seven, with the shaft never thinner than
  1.5 px and the hoop never thinner than 1 px (widen in the vertex shader and scale alpha by
  true width over drawn width), fogged with the atmosphere's uniforms and using the same far-
  plane clamp as the beam.
- The near LOD is built lazily in slices (one stage per frame). The mid and far LODs for all
  seven are built at start.

Tier: geometry is the same on every tier; Low and Medium switch to the mid LOD at 200 m instead
of 300 m. Cost: 0 on Low (fewer draws than now beyond 1.5 km), under 0.05 ms elsewhere.
Done: `lb-foot-noon` shows fitted blocks with staggered joints, a rounded and undercut foot and a
door-high niche; `lb-300m-day` shows five stages with shadow lines; `lb-sil-3km-day` shows the
needle, the bar and the head against the sky.

### B4. The court and the base: visible, built, eroded, drifted
New file `beaconLook/court.js`. `buildPedestalGeometry` and `buildPavementGeometry` stay exported
(tests) and delegate.

- **Get the court above the rock.** Use the ground the player actually stands on:
  `ctx.systems.scatter.groundAt(x, z)` (created before us), not `world.heightAt`. If interface
  I-1 is granted (4.1), that ground is flat and the court is laid as designed. If not, lay it
  **heaved**: seat each flagstone on the highest of its corner samples plus 2 cm, tilt it to the
  best plane through them (limit 6°), and fill between with the sand bed at the lowest corner
  plus 1 cm. Paving that has settled over bedrock for an age looks exactly like that. Every
  walkable top stays within 5 cm of the player's ground, so boots neither float nor sink.
- **Kerb.** Dressed blocks 0.45 m high, 0.5 m thick, 1.1–1.7 m long, round r = 12.4–13.2 m. Intact
  on the lee side; on the windward third, two or three are missing and two lean outward. The
  rock pavement runs under it.
- **Steps as blocks.** The three tiers keep their plan and heights. Build each from separate
  blocks with 3 cm chamfers and open joints. Treads on the side facing First Camp are worn
  hollow 2–3 cm in the middle. One corner block of the lowest tier is displaced 8–15 cm. Site
  stone, not cream.
- **Wake plates** per 2.2, with a bronze conduit strip running up the tier face into the niche.
- **Drift and scour** by `PREVAILING_WIND`. Lee side: a drift mesh 0.6–1.1 m high against the
  steps, tailing 6–9 m downwind, with a soft crest and ripples in the normal. Windward: bare
  flagstones, sand only in joints. The drift uses the sand-bed branch of the stone material with
  the site's `sandColorAt` colour, receives cascades and the far shadow like the terrain, and
  its outer 0.6 m is cut by a noise-thresholded discard so it has a ragged edge, not an outline.
- **Fallen blocks.** Five to nine real ashlar blocks (the dimensions of stage-5 blocks, chamfers
  on five faces, one broken face) in the lee half of the court at r = 5–11 m, tilted 10–35°,
  buried to between a third and two thirds, each with a small drift on its lee side. Plus
  12–20 spall flakes 5–20 cm. No icosahedra.
- **Contact.** Vertex AO: the lowest 1 m of steps, shaft and blocks is 15–40% darker than 3 m up;
  0.42 where stone meets the court.
- **Night shadows.** In the same mesh, flat dark fans on the court behind the kerb blocks and
  fallen blocks, pointing away from the axis, length 1.5× the object's height, multiply blended,
  strength `0.5 × lit × night`. They are static because the light is fixed on the axis.

Tier: all (geometry only). Cost: 0 at run time; build under 8 ms per slice.
Done: `spire-day-plinth` shows flagstones and sand between the Caller and the steps, a kerb, a
drift on one side and bare stone on the other, and blocks you could measure against the gap at
the top.

### B5. The stone surface
New file `beaconLook/stoneMaterial.js` (replaces `createStoneMaterial`; same uniforms the system
drives: `uFill`, `uLit`, `uSeamI`, `uHum`, `uGlow`, `uGlowCenter`).

- **Bake one tileable "dressed stone" map** at load, 512², 2 m per tile, in slices: RG = slope,
  B = height, A = cavity. Content: a pecked field (overlapping point-chisel pits 1–2 cm, denser
  along diagonal passes), sparse pits, fine grain. Sample with the block-local UV plus a
  per-block offset and a flip, so no two blocks show the same marks and nothing tiles (blocks
  are smaller than the tile and joints break it).
- **Drafted margin.** From the block-local UV and block size: a smooth band 6 cm wide round each
  block face, 3 mm lower than the pecked field. In raking light this is the clearest "cut by a
  mason" signal there is. Analytic, no texture.
- **Cracks follow the structure**: delete `swCrack`. Hairlines come from the bake (three or four
  per tile, straight-ish, starting at an edge) and are masked to one block in five by the
  block hash. No contour lines of smooth noise anywhere (T4).
- **Weathering by height and facing.** `windward = dot(N.xz, −wind)`. Sand-blast mask
  `(1 − smoothstep(4, 10, y)) × smoothstep(−0.2, 0.5, windward)` plus arrises: paler colour
  (2.3), lower roughness, and the detail normal faded to 30% (the tool marks have been worn
  off). Varnish under string courses and on lee faces: streak noise stretched 12:1 vertically,
  starting at the drip, never on the sand-blasted zone. Dust on up-facing ledges and in lee
  joints (keep the existing dust terms).
- **Verdigris stains** below bronze: a per-vertex stain value set by the geometry (it knows
  where the cramps, collar and race are), drawn as streaks with the same stretched noise.
- **Large-scale tone**: keep one 3D noise fetch for metre-scale mottling and per-block tone.
- **Tally marks** (High+): a 256² baked atlas of eight abstract mark groups (strokes and dots),
  stamped near a joint on one block in six of stages 1–2, 4 mm deep.
- Fade every detail term by `fwidth` as now, so nothing shimmers at range.

| Tier | Fetches per stone pixel (now 4, or 5 with detail) | Content |
|---|---|---|
| Low | 2 (3D tone, dressed map) | margin, weathering, AO, dust |
| Medium | 3 (+ streak) | + varnish and stain streaks |
| High / Ultra | 4 / 5 (+ second dressed-map scale, + tally atlas) | + fine grain, tally marks |

Cost: Low and Medium cheaper than now; High equal.
Done: `lb-macro-stone` holds up at 2 m (no texel wider than 4 px at 1 m); `lb-foot-raking` shows
pecked fields inside smooth margins on the lee side and worn, paler, smoother stone on the
windward side.

### B6. Bronze: hoop, lantern, fittings
New file `beaconLook/bronze.js` (geometry and material). `buildRingGeometry` stays exported and
delegates.

- **Hoop** per 2.2 as nine segments: a web plate with top and bottom flanges (an I-section, so
  it has a lit top, a shadowed web and a lit lower flange at any sun angle), 4 cm gaps at the
  joints, a doubled flange plate and eight rivet heads per joint, a shallow notched band along
  the web. Sand heaped on the upper flange (dust colour, by `N.y`), thicker on the low side.
- **Arms, stays, collars, race** per 2.2. The fixed race is part of the shaft geometry; the
  turning collar is part of the ring group, so turning is believable.
- **Lantern** per 2.2. The glass throat is its own small mesh with an emissive driven by the
  ignition (`v` = 12 when lit, dark glass otherwise).
- **Patina from shape, not blobs.** Bake a cavity value per vertex at build (concave corners,
  under flanges, round rivets = 1; convex edges = 0). Verdigris where cavity is high and the
  normal does not face up; bare metal where cavity is low and on the wake plates; oxide
  elsewhere; fine noise only breaks the borders. Vertical green streaks below each rivet row.
- **Reflection.** There is no environment map, so metal needs a cheap one: from the reflection
  vector `R`, blend sand bounce (`uBounceCol`) below the horizon, `uFogHorizon` at it and
  `uSkyCol` above, with the blend width growing with roughness, times Fresnel. Replace the
  current `N.y` sky term. Zero texture cost.
- The hoop's inner face and the arms take the seam under-light of B1.
- Triangles: hoop, arms, stays, collars and lantern together at most 9 000 near, inside the mid
  and far LODs of B3 beyond 300 m.

Tier: all. Cost: equal to now.
Done: `spire-unlit-dusk` shows a segmented, riveted band with green in the recesses, brown on
the faces, bright rubbed edges and sand on top; no blotches.

### B7. Waking and ignition staging
New file `beaconLook/staging.js`: pure functions of `(progress, ignitionAge, pieceId, y)` that
return per-piece brightness and the particle cues. The tested timelines are inputs, never
changed. Every function must return finite values at `age = Infinity` (restored saves).

- **Piece-by-piece seam.** A piece is lit when the fill passes its lower end. Brightness:
  overshoot to 1.6 for 60 ms, then 1.0; the head piece × 2.0; the three pieces behind the head
  ramp 0.25 → 1.0 (warming up); missing pieces 0. On release, pieces go out top-down with a
  0.4 s afterglow at 0.15.
- **Wake plate** leads: `v` from 0 to 2.0 over the first 0.2 s of the hold, on the side nearest
  the Caller, and the conduit strip lights toward the niche.
- **The light climbs.** While waking, the point light sits at the head's height (`1.6 +
  progress × H × 0.5`) with intensity proportional to progress; on ignition it eases to the
  settled height of B1.
- **Sand from the hoop** (Medium+). While held: a thin stream from the low side, 12 particles a
  second, falling under real gravity (32 m takes 2.5 s), sun- and sky-lit by the particle
  system. At ring levelling (0.4–1.6 s of ignition): one curtain of 60. Low: none.
- **Dust off the string courses** at 1.2 s (Medium+): three small puffs per course, settling over
  3–4 s. Keep the existing ground ring, started at the kerb's inner edge.
- **Settle.** Lantern and beam flicker ±20% easing to ±3% between 2.7 s and 6 s, then the slow
  0.2 Hz breath at ±5%.
- **Debug hook** (in `beacons.js`, beside `wakeProgress`): `ctx.debug.igniteAt(id, seconds)`
  lights the beacon if needed and holds its ignition clock at `seconds`; `wakeProgress(id, −1)`
  also releases it (the existing view prelude already calls that for every beacon). Without
  this the harness cannot capture ignition frames.

Tier: shader staging on all tiers (Low included, no extra fetch); particles Medium+.
Cost: under 0.05 ms; at most 120 live particles, for a few seconds.
Done: `spire-waking-dusk` shows separate glass pieces with dark gaps, a bright head, warming
pieces behind it, lit reveals, and sand falling from the hoop.

### B8. Light on the ground and on the Caller
- **Court and steps**: replace the radial `exp(−r / 6.5)` glow with the point light of B1 (it now
  does this properly, with `N·L`). Keep a small emissive floor on the court only
  (`albedo × v × 0.05`) so the paving next to the steps never goes black.
- **Remove the ground-glow decal.** It is buried (1.2) and the point light replaces it.
- **Bounce onto the lower shaft**: `albedo × teal × 0.12 × lit × night × exp(−y / 6)` on faces
  below 10 m. The lit court throws light back up; without it the foot of a dark shaft floats.
- **The Caller's shadow** (Medium+): one multiply-blended quad on the ground at the Caller's
  feet, pointing away from the nearest lit spire, length `1.8 × dist / lightHeight` clamped to
  0.6–9 m, soft ends, strength `0.45 × lit × night × (1 − dist / 60)`, placed on
  `scatter.groundAt`. One draw, visible only within 60 m of a lit spire at night. Remove it if
  the Caller track later adds a real one (note it in `look-beacons.md`).

Tier: light on all tiers (no added cost); shadow quad Medium+. Cost: under 0.02 ms.
Done: `lb-lit-night-caller` shows the Caller rim-lit on the spire side with a shadow pointing
away, and dark far sides on the blocks and kerb.

### B9. Siting on the mound
The mound is not ours (I-3 asks for a better one). Inside our files:

- **Lee apron.** A sand mesh on the downwind third of the mound, from the sand up to 60% of the
  mound's height, 25–40 m wide, built on `scatter.groundAt` + 0.25–0.9 m with a soft crest; same
  material and ragged edge as the court drift. It hides the contour lines and breaks the ellipse.
- **Causeway** on the side facing First Camp: two broken lines of kerb stones 3 m apart running
  down the slope, with sunk paving slabs between them at irregular intervals, each seated on the
  ground like the heaved court. Ruinous, not a clean stair.
- **Marker stones**: two stelae 2.2 m tall (a head taller than the Caller) of shaft stone where
  the causeway meets the sand, one leaning 6°, each with a drift on its lee side. Readable from
  150 m as a human-scale pair.
- **Debris skirt**: 10–16 site-stone blocks and slabs 0.4–1.2 m on the windward slope where
  kerb stones have slid.
- Target: at least 35% of the mound's outline in `spire-gamecam-golden` is interrupted.

Tier: all (static geometry, one extra draw per built spire). Cost: under 0.03 ms.

### B10. Seven identities
One generator, seven parameter sets (in `beaconLook/sites.js`, a frozen table keyed by id, unit
tested for bounds). The pedestal plan, `WAKE` and the collider never vary.

| Id | Shaft | Hoop | Head | Site touches |
|---|---|---|---|---|
| `low-hum` | 44 m, thickest (foot 6.4 m, top 3.4 m), twist 40° | largest (r 8.0 m), deepest band (3.0 m), low (0.62) | short, wide throat | damp streaks, darkest stone |
| `quiet-tooth` | 50 m, leans 2.5°, the top stage sheared on a diagonal | r 7.0 m | lantern exposed in the break | most fallen blocks (9) |
| `salt-bell` | 48 m | band flares outward at the bottom like a bell rim | standard | white salt crust on the lowest 3 m and the court; bleached stone |
| `rib-lantern` | 52 m | r 7.4 m (the standard) | tallest lantern, fins curved | bone-pale dust |
| `ash-choir` | 50 m | nine bronze tubes hang from the hoop, 2–5 m long | standard | soot-dark varnish, basalt-grey site stone |
| `narrow-voice` | 60 m, slimmest (top 2.4 m), twist 70° | smallest (r 6.2 m), high (0.74) | a tall open slot through stage 5 | drift on both sides (canyon wind) |
| `ember-reed` | 56 m, slim | r 6.6 m, thin band (1.2 m) | a long finial, 7 m | red dust heavy on every ledge |

Tier: all. Cost: memory only (about 1.6 MB per near LOD, built only within 4.5 km).
Done: the seven `lb-site-*` captures cannot be mistaken for one another in silhouette.

### B11. Motes, storm, finale
- **Motes** (High+), `beaconLook/motes.js`: 48 additive point sprites per lit spire within 80 m,
  positions computed in the vertex shader from a seed and time (slow rise, wind drift, wrap),
  brightness = the beam's cylinder profile at the mote's distance from the axis, so a mote lights
  as it crosses and goes dark as it leaves. No CPU, one draw.
- **Storm**: the aureole grows (B2) while the core dims with the existing `beamStorm`; the point
  light's range drops to 90 m. A lit spire in a storm is a wide soft glow with a faint core.
- **Finale**: check `finaleBeam` width 2.5, the travelling band and the triple ring speed with
  the new shaders (`finale-sky`, `lb-finale-300m`).

### B12. Notes, tests, views
- `docs/notes/look-beacons.md`: what other tracks can rely on, the interfaces asked for and their
  state, measured cost per tier, the fallbacks in force.
- Tests (pure functions only): `planShaft` (stage heights sum to the height; no vertical joint
  within 0.25 m of one below; deterministic per seed); LOD triangle budgets; `sites` bounds and a
  snapshot proving `PED_SIDES` and `WAKE` are untouched; beam maths (`D(h)` monotonic, minimum-
  width scale within its floor, no NaN at zero distance or `Infinity` age); staging totals;
  heaved-court tops within 5 cm of the ground function they were given.
- Views: section 5.

### Budget summary

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Stone fetches per pixel (now 4 / 4 / 5 / 5) | 2 | 3 | 4 | 5 |
| Beam | core only | + aureole, strata | + scintillation, motes | + fin wedges |
| Particles (waking only) | 0 | ≤ 120 | ≤ 200 | ≤ 200 |
| Draws per near spire (now 6 + 3 shared) | 5 + 3 | 6 + 4 | 6 + 5 | 6 + 5 |
| Draws for all spires beyond 1.5 km (now 14 + 3) | 1 + 3 | 1 + 3 | 1 + 3 | 1 + 3 |
| Lights | 1 (as now) | 1 | 1 | 1 |
| Frame time against now, spire in view | ≤ 0 | ≤ +0.4 ms | ≤ +1.0 ms | ≤ +1.5 ms |

---

## 4. Interfaces outside our files, and the fallback for each

| | Ask (owner) | Fallback, in force until granted |
|---|---|---|
| I-1 | `scatter.js` (rocks and props): no rock pavement inside the court. Replace the literal `4` in the two `nearExclusion(x, z, 0, 4)` calls (`pavementTopAt` and the tile builder) with an exported `BEACON_COURT_R = 16.5`. Two lines. | The heaved court of B4, seated on `scatter.groundAt`. Detect at build: if `groundAt(base.x + 10, base.z) − base.y < 0.03` the exclusion is live and the flat court is used. |
| I-2 | `player.js`, `camera.js` (Caller): take `ctx.systems.beacons.groundAt?.(x, z)` into the ground maximum, so the Caller can stand on raised paving. One line each. | Keep every walkable top within 5 cm of the ground the player already gets. The steps are inside the collider, so nobody walks on them. |
| I-3 | `heightfield.js` (terrain): give each plinth its own outline (radius ±3 m by low-frequency noise per site, slope 0.3–0.5 round the perimeter, a lee ramp), keeping `y` and a flat top to r = 13.5 m. | B9: apron, causeway, markers, skirt. |
| I-4 | none: read `ctx.world.atmo.uniforms` (`uExposure`, `uNight`, `uSkyCol`, `uBounceCol`, `uFogHorizon`) by reference. | If `ctx.world.atmo` is missing: the current night factor from `world.sunDir.y`, and display values 1.0 by day and 0.35 at night. |
| I-5 | none: import `sandColorAt` and `paletteForRegion` from `rockMaterial.js`, `PREVAILING_WIND` from `heightfield.js`. | The existing `REGION_SAND` table and `#A08C72`; wind (0.866, 0.5). Wrap the imports so a rename there fails a test, not the game. |
| I-6 | none: `ctx.systems.particles.register` / `emit` for sun-lit sand and dust. The particle type has no emissive, so lit motes are our own sprites (B11). | Low and any build without the particle system: no particles; shader staging only. |
| I-7 | none in `main.js`: everything hangs off `createBeaconSystem`. | — |
| I-8 | `ui` (HUD): the region and beacon title card covers the beam in several captures. Not ours. | Give lit views a settle of at least 6 s, or judge round the card. |

---

## 5. Captures

Capture at most four views a run; never two runs at once. All views are High unless named.
Bible times: Morning 0.33, Noon 0.5, Golden 0.725, Dusk 0.765, Night 0.0.

### 5.1 Before and after (existing names in `tools/views/beacons.json`; do not rename or move)
`spire-day-plinth`, `spire-gamecam-golden`, `spire-gamecam-lit-dusk`, `spire-lit-night-300m`,
`spire-lit-plinth-night`, `spire-unlit-dusk`, `spire-waking-dusk`, `beam-3km-dunes`,
`finale-sky`. Save the current versions as the "before" set before changing anything. Their
cameras were aimed at a 34 m spire: after the height change, add the `lb-` twin where the head
leaves the frame; do not re-aim the originals.

### 5.2 New views (`tools/views/look-beacons.json`, all prefixed `lb-`)
Use the same `js` prelude as `beacons.json` (`__swCam(ctx, X, H, Z, TX, TY, TZ, fov)`, camera
height `H` above the ground at X, Z). Rib Lantern stands at (−2880, 9.7, 3057). View names must
be unique across every file in `tools/views/`.

| Name | Teleport x, z | Time | Camera → target, fov | State |
|---|---|---|---|---|
| `lb-diag-court-top` | −2873, 3067 | 0.40 | (−2872, 34, 3065) → (−2880, 9.7, 3057), 60 | unlit |
| `lb-foot-noon` | −2873, 3067 | 0.50 | (−2874.5, 1.6, 3062.5) → (−2880, 13, 3057), 60 | unlit |
| `lb-foot-raking` | −2873, 3067 | 0.725 | (−2885.5, 1.6, 3064) → (−2880, 12.5, 3057), 55 | unlit |
| `lb-macro-stone` | −2873, 3067 | 0.33 | (−2875.6, 1.5, 3061.4) → (−2880, 11.8, 3057), 30 | unlit |
| `lb-hoop-under-day` | −2873, 3067 | 0.45 | (−2870, 2, 3068.5) → (−2880, 43, 3057), 60 | unlit |
| `lb-100m-day` | −2880, 3150 | 0.36 | game camera, yaw 0, pitch 0.16 (`game:start`) | unlit |
| `lb-mound-side-golden` | −2880, 3197 | 0.725 | (−2880, 4, 3197) → (−2880, 32, 3057), 50 | unlit |
| `lb-300m-day` | −2880, 3357 | 0.36 | (−2880, 2.5, 3357) → (−2880, 36, 3057), 50 | unlit |
| `lb-300m-dusk-unlit` | −2880, 3357 | 0.765 | same | unlit |
| `lb-300m-dusk-lit` | −2880, 3357 | 0.765 | same | lit, settle 6 |
| `lb-sil-1km-golden` | −3580, 3757 | 0.725 | (−3580, 3, 3757) → (−2880, 36, 3057), 62 | unlit |
| `lb-sil-3km-day` | −4980, 5157 | 0.40 | (−4980, 6, 5157) → (−2880, 40, 3057), 62 | unlit |
| `lb-sil-3km-dusk` | −4980, 5157 | 0.765 | same | unlit |
| `lb-beam-3km-day` | −4980, 5157 | 0.40 | (−4980, 6, 5157) → (−2880, 200, 3057), 62 | lit, settle 6 |
| `lb-beam-3km-dusk` | −4980, 5157 | 0.765 | same | lit, settle 6 |
| `lb-beam-3km-night` | −4980, 5157 | 0.0 | same | lit, settle 6 |
| `lb-beam-6km-day` | 2000, −1000 | 0.50 | (2000, 8, −1000) → (−2880, 300, 3057), 62 | lit, settle 6 |
| `lb-beam-6km-night` | 2000, −1000 | 0.02 | same | lit, settle 6 |
| `lb-beam-under-night` | −2873, 3067 | 0.02 | (−2873, 1.7, 3064) → (−2880, 120, 3057), 62 | lit, settle 6 |
| `lb-lit-day-gamecam` | −2880, 3150 | 0.50 | game camera, yaw 0, pitch 0.16 | lit, settle 6 |
| `lb-lit-night-gamecam` | −2880, 3150 | 0.02 | game camera, yaw 0, pitch 0.16 | lit, settle 6 |
| `lb-lit-night-caller` | −2880, 3069 | 0.02 | game camera, yaw 0, pitch 0.3 | lit, settle 6 |
| `lb-gamecam-unlit-dusk` | −2880, 3150 | 0.758 | game camera, yaw 0, pitch 0.1 | unlit (twin of `spire-gamecam-lit-dusk`) |
| `lb-wake-015-dusk` | −2873, 3067 | 0.766 | (−2870, 2, 3068.5) → (−2880, 21, 3057), 74 | `wakeProgress` 0.15 |
| `lb-wake-095-night` | −2873, 3067 | 0.02 | same | `wakeProgress` 0.95 |
| `lb-wake-caller-night` | −2875, 3063.5 | 0.02 | game camera, yaw 0, pitch 0.35 | `wakeProgress` 0.6 |
| `lb-ignite-t05`, `-t13`, `-t20`, `-t35` | −2880, 3117 | 0.02 | (−2880, 2.5, 3117) → (−2880, 40, 3057), 62 | `igniteAt` 0.5 / 1.3 / 2.0 / 3.5 |
| `lb-storm-lit-300m` | −2880, 3357 | 0.50 | as `lb-300m-day` | lit, `ctx.debug.storm()`, settle 12 |
| `lb-finale-300m` | −2880, 3357 | 0.97 | as `lb-300m-day` | `lightAll()`, settle 8 |
| `lb-low-foot-noon`, `lb-medium-foot-noon` | as `lb-foot-noon` | 0.50 | same | quality low / medium |
| `lb-low-lit-night-300m`, `lb-medium-lit-night-300m` | −2880, 3357 | 0.02 | as `spire-lit-night-300m` | lit, quality low / medium |
| `lb-perf-low`, `-medium`, `-high` | −2880, 3150 | 0.02 | game camera, yaw 0, pitch 0.16 | lit; after 5 s `console.warn` the overlay's first line and `renderer.info.render.calls` / `.triangles` (pattern of `lt-perf-*`), settle 6 |
| `lb-site-<id>` × 7 | site x, z + 130 | 0.725 | (x, 4, z + 130) → (x, y + 30, z), 50 | unlit |

Site coordinates (x, y, z): `low-hum` (3208, −74.4, −3570), `quiet-tooth` (−1636, 34.5, −4085),
`salt-bell` (−4183, 2.0, 382), `rib-lantern` (−2880, 9.7, 3057), `ash-choir` (4061, 15.7, −1073),
`narrow-voice` (24, 19.3, 4200), `ember-reed` (2948, 9.6, 2991). The probe confirms a clear line
of sight for the 300 m, 1 km and 3 km Rib Lantern views above.

### 5.3 Pass / fail, visible to a reviewer
A "pick" is a 16 × 16 px average; `Y` is sRGB luminance 0–255; ratios are on linearised values.

**Architecture**

| View | Passes when |
|---|---|
| `lb-diag-court-top` | Flagstones and sand bed cover at least 85% of the disc inside the kerb; no red bedrock inside it except through gaps left by missing slabs; a drift on the +x +z side and bare paving opposite; the kerb reads as separate blocks. |
| `spire-day-plinth` | Between the Caller and the first step the ground is paving and sand, not bedrock. No cream or white object: every stone pick is at least 15 Y below sunlit sand. No saturated teal pixel (hue 150–185°, S > 0.4) in the frame. |
| `lb-foot-noon` | At least three vertical joints per face per course in stage 1, none aligned with the course below. The lowest three courses are visibly rounder than the fourth. An undercut shows on the windward face. The niche is the Caller's height plus a head. Lowest 1 m is 15–40% darker than 3 m up. |
| `lb-foot-raking` | Pecked fields inside smooth margins are visible on at least six blocks; windward blocks are paler and smoother than lee blocks at the same height; no mark pattern repeats between any two blocks. |
| `lb-macro-stone` | No texel wider than 4 px; no contour-line "swoosh"; hairlines start at block edges; at least one built detail in frame (cramp, boss, socket or tally). |
| `lb-hoop-under-day`, `spire-unlit-dusk` | Segment joints with rivets are visible (at least four); green only in recesses and streaks, brown on faces, bright metal on edges; sand on the upper flange; no blotch pattern. In `spire-unlit-dusk`: teal area at most 0.3% of the frame, confined to the niche and the lowest 3 m of the seams; west faces warmer than east faces by at least 25% in R/B. |
| `spire-gamecam-golden`, `lb-100m-day` | Sunlit face at least 2.5× the shaded face. The spire's shadow runs at least 100 m across the mound and sand at Golden. At least 35% of the mound's outline is broken by apron, causeway or debris. Five stage lines readable. No teal by day. |
| `lb-mound-side-golden` | Markers, causeway and apron readable; the base does not end on a clean line anywhere. |
| `lb-300m-day` | Five stages, the hoop as a band with a lit top and shadowed web, the lantern prongs, the door-dark niches. |
| `lb-sil-1km-golden` | Shaft, hoop and head are separate shapes; the spire is the darkest thing on the skyline. |
| `lb-sil-3km-day`, `-dusk` | Shaft at least 1.5 px wide and 12 px tall, at least 12 Y darker than the sky behind it; hoop bar at least 3 px wide; no flicker between two captures. |
| `lb-site-*` | Seven different silhouettes; each base coloured by its region; drift on the same compass side at every site except Narrow Voice. |

**Light**

| View | Passes when |
|---|---|
| `spire-lit-plinth-night` | Stone between the seams reads Y ≤ 90 beyond 0.5 m from a seam. Slot walls shade from bright at the glass to dark at the lip. Soffits and the hoop's inner face are brighter than their tops. Court brightest at the steps, falling away; far sides of blocks dark. Under 1% of non-emissive pixels at 255. No rectangular bloom. |
| `spire-lit-night-300m`, `lb-lit-night-gamecam` | The spire is visible as a dark shape with bright seams, not burnt out. Beam core 8–16 px wide at the lantern (300 m view); brightness at the top of the frame at most 60% of that just above the lantern; the glow is widest at the ground and gone by about 250 m up. Sand 40 m from the foot is at least 1.5× the sand at 250 m. A dune face turned to the spire is brighter than one turned away. Where a crest stands in front, it hides the foot. |
| `lb-lit-night-caller` | The Caller is brighter on the spire side than the far side; a soft shadow points away from the shaft; the wake plates and niches are the nearest bright things. |
| `spire-gamecam-lit-dusk` against `lb-gamecam-unlit-dusk` | At least 70% of the shaft is darker than the sky behind it. Beam edges are smooth (no sawtooth, no step over 4 Y across the profile). Mound within 40 m is 10–25 Y brighter than in the unlit twin. |
| `lb-lit-day-gamecam` | Stone and ground match `lb-100m-day` within 5 Y (no pool by day). Seams and lantern bright. Beam visible, S ≤ 0.35, fading upward. |
| `lb-beam-under-night` | The column converges overhead and is brighter there than at eye level; motes visible inside it and none lit outside it (High). No hard quad edge. |
| `beam-3km-dunes`, `lb-beam-3km-day` | No constant line: peak brightness between 1° and 4° above the horizon, under 35% of peak at the top of the frame; pale (S ≤ 0.35); soft-edged; the lantern a 2–3 px glint. |
| `lb-beam-3km-night`, `-dusk`, `lb-beam-6km-*` | Lantern glint 3–5 px with a small bloom; beam readable to at least 25° elevation, then fading with no end; never absent at 6 km; hue stays teal (150–175°), not cyan. |
| `spire-waking-dusk`, `lb-wake-*` | At least eight separate glass pieces with dark gaps and at least two missing; the head piece about twice as bright as the body; the pieces behind it dimmer; lit reveals beside lit pieces only; the wake plate lit; in `lb-wake-caller-night` the Caller is lit from the plate side; sand visibly falling from the hoop (Medium+). |
| `lb-ignite-t05` … `-t35` | t05: seams part filled, hoop still tilted, no beam. t13: seams full, hoop levelling, lantern flash, dust at the string courses. t20: beam front part way up with a bright head; ground dust lit first. t35: settled column, hoop level. |
| `lb-storm-lit-300m` | A wide soft glow with a faint core; the spire a shadow in it; no hard line. |
| `finale-sky`, `lb-finale-300m` | Wider beams and travelling bands still read; nothing clips to a white bar. |

**Tiers and cost**

| View | Passes when |
|---|---|
| `lb-low-foot-noon` | Same forms, joints, drift and colour as High; only fine tool marks and tally marks are missing. Still passes the `lb-foot-noon` joint and erosion checks. |
| `lb-low-lit-night-300m` | Same picture as High without the wide glow near the ground; falloff and dark spire still pass. |
| `lb-perf-*` | Draw calls and triangles no higher than the "before" run on Low; overlay frame time (median of three runs, GPU otherwise idle) not above "before" on Low, within +0.4 ms on Medium. Record the numbers in `look-beacons.md`. |

---

## 6. Traps

- **T1. Lights.** Do not add a light, toggle a light's `visible`, or turn on point-light shadows.
  Each changes the light count in every lit program in the game: a recompile hitch and a cost on
  every pixel of terrain. One `PointLight`, always in the scene, intensity 0 when idle.
- **T2. No self-lighting to fix dark stone.** Emissive fill and rim are how it became plastic.
  If a face is too dark, the light is wrong.
- **T3. Tone and colour.** The pipeline tone-maps once, in post. Write linear HDR. Do not add an
  `OutputPass`, and do not rely on the `tonemapping_fragment` / `colorspace_fragment` includes in
  the old beam shaders (they do nothing in the HDR target; leave them out of new shaders). Do
  not ask for more bloom: design to threshold 1.5 and the existing strength.
- **T4. Contours of smooth noise are not cracks.** Any `abs(noise − 0.5) < e` draws swooshes.
  Cracks belong to blocks and come from the bake.
- **T5. Additive overdraw.** On the Intel UHD a transparent quad over half the screen costs most
  of this track's budget. Keep every additive quad as narrow as its content.
- **T6. Minimum pixel width without energy loss is a HUD line.** Whenever a width is clamped up,
  scale brightness down by the same ratio, with a floor.
- **T7. LOD and fog.** Cross-fade LODs with dithered discard, never alpha. The far impostor is a
  custom shader, so it must apply the atmosphere itself and match the fogged mesh at the switch
  (compare a pick either side of 1500 m). On Low the far plane is 3680 m: the impostor must use
  the beam's far-plane clamp, or a lit beam will stand over nothing.
- **T8. Depth hacks.** No pushing sprites toward the camera, no `depthTest: false`. Light that
  ignores what is in front of it is the tell we are removing.
- **T9. Hue.** Additive teal over a blue sky reads cyan-blue (see `ad-beam-3km-night`). Bias the
  day and far-field colour toward green-white and check the hue numerically.
- **T10. Coplanar ground.** Never rely on `polygonOffset` against the terrain or the rock
  pavement; keep at least 2 cm of real separation and seat things on `scatter.groundAt`.
- **T11. Joints are not in the shadow map.** The outer cascade has 31 cm texels. Joint darkness
  comes from baked vertex AO; do not expect or tune cascade shadows for it, and check the
  chamfers for acne at t = 0.26.
- **T12. Stepped twist.** Any per-course constant rotation brings back the sawtooth. Rotation is
  a function of height at every vertex.
- **T13. Symmetry and repeats.** No aligned joints, no evenly spaced rubble, no identical
  blocks, no ring of anything at equal angles. Seven spires must not be one spire seven times.
- **T14. Build cost.** The owner's CPU is weak too. Slice every build; nothing over 8 ms in a
  frame, nothing built on the teleport frame. Dispose every geometry and material on `dispose`
  and on rebuild; the program cache key must include the tier.
- **T15. Restore and finale.** A restored lit spire shows the settled state at once: every
  staging function is total at `Infinity`. The finale's width, band and ring speed still apply.
- **T16. Frozen logic.** Do not touch the collider, reach, events, prompt, save or the tested
  timelines to make a picture work. If a picture needs it, write it in `look-beacons.md` as a
  request.
- **T17. Views.** Do not rename, re-aim or delete existing views (other tracks compare against
  them). `beam-3km-dunes` can never show the spire (terrain blocks it): judge silhouettes on the
  `lb-sil-*` views.
- **T18. Originality.** Tally marks are abstract. No real script, no emblem, no eye, horn, crown
  or sigil shapes, nothing floating without support, nothing borrowed.
- **T19. Edits in `beacons.js`.** Small and local: replace bodies, keep exports, order and names.
  New code goes in `beaconLook/`.

## 7. Order of work

1. Capture the "before" set (5.1) and `lb-diag-court-top`. Add `igniteAt`. Commit views.
2. B1, then B2. Re-capture the five lit views. Commit.
3. B3 (plan and tests first, then geometry, then LODs). Commit.
4. B4, then B5. Re-capture the plinth views on Low, Medium and High. Commit.
5. B6, B7, B8. Commit each.
6. B9, B10, B11. Commit each.
7. `lb-perf-*` on all three tiers, numbers into `docs/notes/look-beacons.md`, final full
   re-capture of sections 5.1 and 5.2, four views a run.
