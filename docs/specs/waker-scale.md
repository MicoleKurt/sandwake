# Waker scale: colossal

Owner direction (18 Dec 2026): the creature you ride must be enormous, on the scale of the
largest sandworms in desert science fiction. Today it is 160 m long and 12 m across, which reads
as a large animal. It must read as a moving landform.

Size is the change. The design stays ours (PLAN section 1): four-petal beaked jaw, bone
ram-crest, overlapping keratin plates, sail-spines, teal seams. No circular maw, no ring of
needle teeth.

## 1. Target numbers

| | Now | Target |
|---|---|---|
| Length | 160 m | **420 m** |
| Trunk radius | 6 m | **19 m** (38 m across) |
| Head | 11 m long | about 30 m long, crest 14 m radius, jaw petals open to about 46 m |
| Tail tip radius | 1.2 m | 3.5 m |
| Saddle | s = 29 m | s about 76 m, bone boss about 2 m high |
| Cruise / surge / min speed | 28 / 55 / 6 m/s | **32 / 62 / 8 m/s** |
| Minimum turn radius | 32 m | **95 m** (the circle, 597 m, stays longer than the body) |
| Breach apex (head) | 30 to 44 m | about 95 m, front 150 m of body airborne |
| Rear height (head) | about 45 m | about 110 m |

The Caller is 1.78 m: about one twentieth of the body's width. That ratio is the point.

Speed rises only slightly on purpose. A body this long covering its own length in 13 seconds
reads as mass; tripling the speed would make it read as a toy.

## 2. What has to change with it (do not just multiply by a factor)

**Surface detail must not scale with the body.** If plates, cracks and sails grow three times,
it is the same animal seen closer. Keep plates 3 to 4.5 m long, so there are roughly three times
as many rings and about two and a half times as many plates per ring. Keep crack, pit and
scratch detail at its present physical size. Sails: peak about 22 m, with visible membrane
structure. Add a third detail tier a rider sees at 2 m: plate edges with thickness, grit in the
seams, wear on the saddle boss.

**Budget.** The whole creature stays inside its present frame cost at Medium. Use instancing and
level of detail along the body: full plate geometry near the camera and the head, merged or
impostor rings beyond about 150 m of body from the camera, quality tiers for parallax steps.
Report triangles and draw calls per tier.

**Simulation.** More spine nodes (at least 121; choose by capture) and a spine texture sized to
match. Path buffer covering at least 900 m. Terrain smoothing length, emergence, peristalsis
wavelength, saddle maths, frustum sphere (about 450 m), rock feelers, stun and push-out
distances all re-derived for the new radius. Typical cruise emergence: back about 22 m above the
sand.

**Arrival.** Spawn 900 to 1400 m out. The approach must be visible for at least 20 s as a
travelling swell and dust front before the body shows. It passes about 45 m beside the player,
then circles at about 150 m radius at 12 m/s. Never within 140 m of rock on approach. The
summon softlock fixes (candidate search, watchdog, failure toast) must keep working at the new
distances; test at every beacon and at First Camp.

**Mount and dismount.** Tether range up to 70 m from the saddle; flight about 2.2 s with an arc
about 20 m above the chord. Dismount lands at `saddle + right * (R + 6)` on sand, never on rock
or inside the body.

**Ride camera.** Three framings on the mouse wheel:
1. Saddle view: about 14 m behind and 5 m above the rider, looking down the body toward the
   head, so the back fills the lower half of the frame.
2. Default: 60 to 75 m behind the saddle, 26 to 32 m above it, field of view 62 at cruise to 80
   at surge. The rider stays at least 18 px tall at 900p.
3. Wide: 120 to 150 m, the whole front half and the furrow in frame.
On foot, within 150 m of the body the camera tips up and widens so the flank towers.

**Wake and effects.** Bow swell about 30 m radius and 4 m high in `uWakePoints`, a trough
behind, a furrow about 40 m wide that persists for at least 400 m, dust plume to about 60 m at
cruise and far more at surge, breach and rear. Sand must pour off the back when it surfaces.

**Shadow.** The body's shadow must be continuous across every cascade and beyond the shadow box
(far-shadow term or a blob term), since it now spans several hundred metres.

**World.** Keep-out radii around First Camp, beacons, the Ribs and rock scale with the new
radius. The Waker cannot enter passages narrower than about 120 m; riding into one slows and
turns it, with a toast. Check that each of the seven beacons has a legal dismount point within
400 m on foot; list any that do not.

**Audio and interface.** Lower, longer rumble audible from 1.2 km; sub-bass and camera shake
scaled by distance to the body, not only to the head. Map and minimap marker drawn at true
length.

**Docs and tests.** Update `docs/PLAN.md` (pillar 1, section 5 numbers, section 6 contracts),
`docs/specs/wp1-waker.md` constants, and every test that pins the old numbers.

## 3. Acceptance captures

1. On foot, Caller in frame, the flank passing 45 m away at golden hour: the body fills the
   frame top to bottom and the Caller is small against it.
2. Saddle view at cruise.
3. Default ride view at cruise and at surge.
4. Wide ride view showing the furrow.
5. Breach from the side at 300 m with the Caller on the ground for scale.
6. Rear, seen from the ground at 120 m.
7. Arrival swell from 1 km.
8. The head close, jaw open, from 30 m.

In each, a viewer who has never seen the game must say the creature is hundreds of metres long
without being told.
