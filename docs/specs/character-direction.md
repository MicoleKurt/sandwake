# The Caller — revised character direction

The owner reviewed the first character (pale robes, hood up, goggles on) and asked for a
different feel: a lean, grounded, realistic desert traveller in dark fitted gear with a
long weathered cloak. This file replaces the costume description in PLAN section 1 and
in `wp2-caller-world-map.md` section 1. Everything about rig, animation, cloth solver,
footprints, API and budgets in that spec still applies.

## Originality (strict)

The Caller is Sandwake's own character. Do not reproduce any film, book or game
character or costume, and do not model any real person's face.

Specifically excluded, because they belong to an existing film design:
- a moulded dark body suit built from tubes, pads and ribbed panels;
- a tube running from the collar to the nose, or any nose or mouth apparatus;
- glowing or solid blue eyes;
- a curved crystalline dagger;
- a draped sand-beige shawl worn over a black armoured suit in that same arrangement.

What we take is general and widely shared: realistic proportions, a dark practical
palette, a long cloak that moves, and the look of someone who lives in the desert.

## Design

**Body.** Adult, lean and athletic, about 1.78 m, 7.5 to 8 heads tall. Natural
shoulders and hips, long legs, real hands. Stands and moves with weight.

**Head.** Uncovered by default: short dark tousled hair built from layered hair-card
geometry, a simple understated face (brow, nose, cheek and jaw planes, eyes with dark
irises) with natural skin tone and a little sun wear. Keep the face generic and
original; do not aim at any real person. A soft cowl sits bunched around the neck and
can be raised in storms (`ctx.world.storm > 0.3`), with a cloth wrap drawn across the
lower face while it is up. Brass-rimmed goggles rest on the forehead or hang at the
collar, and are worn over the eyes while riding.

**Core outfit — "Caller's leathers".** Dark, fitted, layered, hand-made:
- A hip-length jerkin of oiled dark leather in umber-black (`#2b2623` to `#3a332d`)
  with visible stitched seams and lacing down one side, over a long-sleeved woven
  undershirt in charcoal (`#34302c`).
- Laced leather bracers and soft gloves; a wide woven belt with two pouches and a
  coiled tether line with its brass hook at the right hip.
- Fitted trousers in dark woven cloth with quilted knee patches; soft knee-high boots
  wrapped at the ankle with cloth strips, pale with dust at the toes.
- All panel edges, seams, laces, buckles and wraps are real geometry or strong normal
  detail, so hard sunlight picks them out. Dust and sand lighten the lower third of
  every garment.

**Cloak.** The defining silhouette: a long, light, weathered travelling cloak in
sun-faded ochre-brown (`#8a6f4f` shading to `#6b563e` in the folds), fastened at the
left shoulder with a bone toggle, open at the front, falling to mid-calf, with a
frayed, uneven hem. Thin enough to lift and stream in the wind and when running.
Simulated with the verlet solver: at least 3 vertical strands per side panel plus the
back panel, colliding with torso, hips and legs. It must never pass through the body.

**Signature accents (what makes it Sandwake's).**
- The crimson sash stays: a narrow band at the waist with one long trailing tail on
  the left. It is the character's read at distance.
- The bone horn hangs across the back on a braided strap, mouthpiece over the right
  shoulder.
- Teal thread stitched along the cloak's shoulder seam, echoing the Waker's seams.

**Palette summary.** Dark umber and charcoal body, ochre-brown cloak, crimson sash,
brass and bone details, teal stitching. Nothing in the costume is pure black or pure
white.

## Quality bar

- Reads as a real person from the default camera 6 m behind, and as a clear human
  silhouette with a moving cloak at 100 m.
- No blocky primitives, no visible seams at joints, no cloth clipping through limbs.
- Fabric and leather have believable material response: leather with soft broad
  highlights and creases at the joints, woven cloth matte with visible weave up close,
  the cloak slightly translucent against a low sun.
- Animation carries weight: heel-to-toe foot plant, hip and shoulder counter-rotation,
  arm swing, cloak and sash reacting a beat late.
- Shot views must include: idle from behind at golden hour, three-quarter front, face
  and collar close-up, mid-run side view with cloak streaming, mid-run from behind,
  silhouette on a crest at 100 m, the riding stance with goggles down.
