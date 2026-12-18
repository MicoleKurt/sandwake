# WP1 worm-visual: integration notes

Files: `src/worm/wormMesh.js`, `src/worm/wormMaterial.js`, `src/worm/wormFx.js`,
`src/worm/devPose.js` (dev captures only, never imported by the game), tests
`tests/worm-visual-*.test.js`, views `tools/views/worm-visual.json`.

## Public interfaces (what `wormSystem.js` calls)

```js
import { createWormMaterial } from './wormMaterial.js';
import { createWormMesh } from './wormMesh.js';
import { createWormFx, wakeHeightAt } from './wormFx.js';

const mats = createWormMaterial(ctx);      // bakes the hide (GPU, once), builds every material
const mesh = createWormMesh(ctx, mats);    // group is added to ctx.scene on the first writeSpine
const fx = createWormFx(ctx);              // own dust/grain layers, trail, registers particle types

// every frame, after sim.step:
mesh.writeSpine(sim.spine, head.x, head.y, head.z); // sim layout (WP1 2.1), world space; stored relative to the head
const U = mesh.uniforms;                   // shared by every Waker material, colour and depth
U.uJaw.value = jaw; U.uJawLow.value = jawLowTrailing0_08s; U.uHeadYaw.value = headYaw;
U.uSail.value = sail; U.uSpeed01.value = speed01; U.uGlow.value = glow; U.uSurge.value = surge;
U.uDust.value = dust; U.uWet.value = 0.4 + 0.6 * speed01; U.uSandColor.value.copy(sandAtHead);
mesh.setVisible(inFrustum);                // WP1 2.1: hide when the 175 m head sphere is off-screen
mesh.update(dt, t);                        // time, sun, throat glow from uJaw, far plate LOD (> 400 m)
fx.update(dt, t, {
  spine: sim.spine, speed, emergence, velocity /* head, m/s */, phase, surging,
  rearing /* 0..1 optional: towering cloud where a raised body leaves the sand */,
});
fx.update(dt, t, null);                    // while no Waker is present: wake points cleared, live dust finishes
```

`fx` also listens to `worm:breach:start`, `worm:breach:land {intensity}` and
`worm:collide {intensity}` for its bursts, using the last spine it was given.
`fx.burst(kind, intensity)` is public as well and returns `{requested, spawned}` puffs; bursts may
evict steady dust, so they always get their full count. `wakeHeightAt(x, z)` is the JS twin of the
terrain bulge currently written. Dispose order: `fx`, `mesh`, `mats`.

`createWormMaterial` keeps the stub's factory name and argument; its result is not a single
`THREE.Material` but a bundle with `.dispose()` (the foundation stub already calls only that).

## Things the integrator must act on

1. **Spine frame handedness.** The texture layout is exactly WP1 2.1. The GLSL derives
   `r = cross(f, up)` (the animal's true right) and maps spine space `(x, y, +s)` to
   `(r, u, -f)`, normals likewise. Spec 2.1 as written (`r = cross(up, f)`, `bendN` with
   `+f`) is a mirror transform that flips triangle winding and tangent-space normals. The
   texture rows do not change (row 1 forward toward the snout, row 2 up), and **every signed
   lateral uniform keeps its spec meaning**: `uHeadYaw > 0` turns the head toward spec
   `+r = cross(up, f)` (toward increasing heading). The shader negates internally
   (`HEAD_YAW_SIGN = -1`, JS twin `headYawLateral()`); a test pins the sign. No change in
   PLAN 6 or spec 2.1 is needed.
2. **`bodyRadius`.** `wormMesh.js` exports `restRadius(s)`, an exact copy of spec
   `bodyRadius`, because `wormSim.js` is a stub in this worktree. After merge the mesh may
   import `bodyRadius` from `wormSim.js` instead; the shader has its own copy (`wkRestR`),
   used only to scale rigid parts by `liveRadius / restRadius`.
3. **Wake uniforms.** `sandMaterial.js` is not edited. `fx` writes
   `ctx.systems.world.terrain.material.uniforms.uWakePoints` through the foundation's
   Gaussian-bulge contract (x, z, radius, strength): an exposed moving station uses a
   1.7 R Gaussian whose shoulders show as a berm beyond the flanks; a buried one a 1.2 R swell.
   Until spec 7.1 lands, the berm is capped so the summed flank rise stays at or under 0.6 m
   (`wakeShape`, tested). Everything uses that one sand height: emit points and puff ground
   add `wakeHeightAt`, and `mesh.writeSpine` adds the current flank lift to the sandY
   column, so the damp band and contact darkening sit on the visible sand. Call
   `fx.update` before `mesh.writeSpine` each frame to avoid a one-frame lag (harmless).
   The per-pixel berm normals of spec 7.1 belong in `sandMaterial.js` (sibling package).
   If the terrain material later gains the spec 7.1 uniforms (`uWakeMound`, `uWakeCount`,
   `uWakeBounds`), `fx` detects `uWakeMound` and switches to spec semantics (berm ring +
   mound) automatically. No further change needed.
4. **Particles.** Types `waker-spray` and `waker-crest` are registered on
   `ctx.systems.particles` (guarded; used for small flank spray and swell crest). The big
   effects use two own instanced layers in `wormFx.js` (`waker-dust`: lit, noise-eroded,
   self-shadowed, sorted puffs; `waker-grain`: velocity-stretched streaks for thrown and
   pouring sand, and wide noise-eroded sheets for the bow wave, flank curl and pouring
   curtains) plus the trail ribbon and the sand-line skirt: **4 draw calls**. Capacities per
   preset are in `FX_CAPACITY` (Medium 320 + 1400); steady emitters may use 60% of the puff
   pool (`STEADY_SHARE`). Pools are reallocated on `quality:change`.
5. **Soft particles.** No scene depth texture is exposed in the forward pass, so puffs fade
   by height above their ground, by camera distance, and on the CPU where their centre sits
   inside the hull (analytic distance to the spine). If `post.js` later exposes depth, add
   the bible 6 `sceneLinearDepth` term in `PUFF_FRAG`. Cloud self-shadow is real: each
   puff accumulates the opacity of the puffs between it and the sun (every other frame).
6. **Shadow pass LOD.** At Low and Medium (and beyond 400 m) the visible plates and
   membranes stop casting; shadow proxies (Low plate geometry, 5 x 4 membrane panels, no
   colour or depth writes, same depth material) cast instead. They live on render layer
   `SHADOW_LAYER` (7), which the main camera never renders; `mesh.update` enables that layer
   on `ctx.systems.world.sky.sun.shadow.camera`. If the sun light moves elsewhere, enable
   layer 7 on its shadow camera.
7. **Quality changes.** Mesh (plates, bone, petals, membranes), material (hide re-bake at
   the new size, parallax step count) and fx (pools) all follow `quality:change` in place.
8. **Spec contradiction (plan owner).** Spec 1 puts the petals on the diagonals while the
   section 11 checklist asks for an X of seams from the front; both cannot hold. The petals
   stay on the diagonals and the seams twist 35 degrees along the bud (`PETAL_TWIST`), so
   the closed beak reads as a spiral bud from every side with no straight mouth line.
   Please settle the wording in the spec.
9. **Hidden stub mesh.** In this worktree the stub `wormSystem.js` builds one (hidden) mesh;
   the real system replaces that.

## Deviations from the spec, on purpose

- No continuous cowl ring. Four bone hinge bosses on the diagonals (s ~10.7) and one sense
  plate per side carry the pores. The pores are five recessed, slit-shaped sockets per side
  at s 10..12.5 (dark rim and wall, teal glow from the socket floor), not s 5..10, which is
  inside the closed beak.
- Petals reach back to s 11.6 (root radius 5.6 m) and tuck under the first plate ring (which
  starts at s ~10.4), so no core shows between beak and plates; the hinge pivot is still the
  4.6 m ring at s = 9.
- Plates: 56 rings of 14 (784), alternating lower and upper shingle layers, 30% wider than
  their pitch and 45% longer than the ring spacing, with a pointed shield-shaped rear outline
  and a rounded, bevelled rear lip. Triangles per plate are unchanged (spec 2.4).
- Throat: a dark, four-cusped gullet (lobes on the petal roots) 6.5 m deep; only its deepest
  part glows. The core ends in a dark cone at s 155.4 inside a bone tail collar.
- Hide atlas: tiles 0..2 are plate variants (each also mirrored), tile 3 is a tileable bark
  variant used by bone, horn, core, spines, membranes and the plate side skirts.
- Parallax: one offset step on Medium, 12 / 16-step parallax occlusion with a height-field
  sun self-shadow on High / Ultra (`POM_STEPS`). The Ultra vertex displacement is not
  implemented.
- Teal: the core is nearly dark; the glow sits on the underside of each rear lip and in a
  narrow band at the front of the plate tucked under it, driven by `uGlow` and the surge
  pulse.
