# Dressing package notes (for the integrator)

Package: regional set dressing and the Tharn Hollow oasis, all in `src/world/dressing.js`
(system `ctx.systems.dressing`). Shot views: `tools/views/dressing.json`. This file sits
outside the package's three owned paths: move it or approve the path at merge.

## Action needed outside this package

1. **Placeholder oasis water in `terrain.js`.** `createTerrainSystem` adds a flat mesh named
   `oasis-water` at `WATER_LEVEL` that z-fights with the dressing water. Dressing hides it by
   name once the oasis is built (stopgap). Delete that mesh and its dispose lines from
   `terrain.js`, then remove the by-name hide in `buildOasis`.
2. **Camera has no yaw/pitch setters.** `tools/shots.mjs` assigning `cam.yaw = view.yaw` is
   ignored. `ctx.debug.dressing.frame()` aims the camera with one frame of `ctx.input.look`.
   Give the camera setters and let `shots.mjs` use them.
3. **Landmarks.** Spec 3.3 puts them on `ctx.systems.scatter.landmarks`. Here they are on
   `ctx.systems.dressing.landmarks` as `{type, symbol, x, z, r, yaw, seed}`. `type` is one of
   `skeleton`, `ruin`, `cairn`, `wreck`, `oasis`; `symbol` is the map glyph name from spec 9
   (`ribs`, `ruin`, `cairn`, `wreck`, `palms`). The list is final as soon as the layout is
   computed (before any mesh): `await ctx.systems.dressing.whenReady` resolves with it, and
   the event `dressing:ready {landmarks}` is emitted (please add it to PLAN 6.3). Have
   `scatter` merge it into `scatter.landmarks`, or point the map at it.
4. **Obstacles.** `ctx.systems.dressing.obstaclesNear(x, z, r, out, minHeight = 0)` writes
   `x, z, radius` triples. Every collider carries a height; `minHeight` skips low pieces. The
   Waker should pass `minHeight = 10`: then only rib feet (tall) remain and each nave has a
   clear centre line for a 6 m body (tested). Have `scatter.obstaclesNear` forward to it.
   Dressing pushes the player out of its colliders in `foot` mode (one frame late, as it
   updates before `player`); move that loop into `scatter` if one system should own prop
   collision. Colliders are registered in the 32 m grid with the player radius added.
5. **Sky zenith colour.** The water reads `ctx.world.zenithColor`, then
   `sky.zenithColor`, then `sky.dome.material.uniforms.uZenith` (not in PLAN 6.4). Ask the sky
   owner to expose `ctx.world.zenithColor`. Without any of them the zenith is derived from the
   fog colour and the sun height.
6. **Far shadows of the Ribs.** Inside the package: each skeleton has ground strips projected
   along the sun onto the terrain and multiplied over it, faded in where the sun's shadow
   box ends (`ctx.quality.shadowRange`), rebuilt (time-sliced) when the sun moves 0.35
   degrees. A cascaded shadow map would still be better for the ribs' own self-shadowing.
7. **Quality in the shot harness.** `?quality=high` is not applied (Auto ends on Low in
   headless Chrome). Every dressing view forces its preset with `ctx.settings.set('quality', ...)`.

## Implementation notes

- Water: depth-based transparency (`1 - exp(-2.5 d)` combined with Fresnel), a thin wet
  line where it laps the sand, rings around a wading player, and a 384-1024 px planar
  reflection of layer-1 objects (palms, reeds) with a 5-tap blur. The reflection is drawn
  from the water's `onBeforeRender`, so it is skipped whenever the water is outside the view
  frustum; it is resized on `quality` change. No oblique near plane (reversed depth buffer;
  nothing it draws is below the water). Depth is baked into RGBA8 (4 cm steps).
- Damp shore: a lit, transparent, low-roughness band of darker sand along the waterline.
- LOD and culling: instanced pools are frustum culled per pool (one set per ruin site) and
  distance culled per instance; palms and ruin pieces switch to light shapes beyond
  `palmLod` / `ruinLod`; loose ruin debris drops out beyond 600 m; the Ribs switch to a far
  mesh beyond `ribsLod0` whose silhouette is inflated to stay about 2 px wide. All of these
  follow the live preset. Measured (main pass, dressing only, Medium): 116k triangles in the
  Ribs nave, 127k at the golden view, 87-91k at the oasis, 143k at a ruin.
- Sand on props (dust, drifts, mounds) uses the terrain's own albedo path
  (`sandAlbedoAt`, mirroring `sandMaterial.js`), so it matches the ground under the same light.
- Startup work is time-sliced (4-6 ms per frame in play, 8 ms on the title screen).
  `ctx.debug.dressing.finish()` completes it synchronously; `ctx.debug.dressing.triangles()`
  reports the main-pass triangle count.
