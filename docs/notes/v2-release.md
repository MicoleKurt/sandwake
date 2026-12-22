# v2/release: the first update joined

Branch `v2/release`, cut from `integration` at `8340183` (terrain, props, motion, call and ride:
`docs/notes/v2-join.md` on that branch). Real merge commits, in this order:

| Merge | Branch head | Merge commit | Clashes |
|---|---|---|---|
| v2/cape | `df58faf` | `21f679e` | none in text; one in behaviour (below) |
| v2/loading | `c1a1ad9` | `62c0077` | `index.html`, `src/main.js`, `tools/playtest.mjs` |
| v2/worm | `6323ad8` | `7d6eaf9` | `src/worm/wormFx.js` |
| v2/face | `3fc5daa` | `124c788` | `src/ui/loading.js`, `tools/shots.mjs` |
| v2/worm-head | `464a5be` | `c008702` | none |
| v2/play | `416f0ca` | `29459b8` | six files (below) |
| v2/play | `aec11c4` | `3262a3f` | none |
| v2/play | `214151f` | `b657a27` | none (tools, a test, notes) |
| v2/worm-head | `98fb65a` | this commit | `tools/playtest.mjs`: the same fix on both sides, v2/play's kept |

Between them: `6885031` (cape on the new gait, two test changes), `c0160b7` (terrain, below) and
`bb04f23` with `4a6f2a6` (cloak, horn and strap, below). Not in this build: v2/body, and the
join's later commit `d4ff481` on `integration`.

## How each clash was settled

- **`index.html`** (loading): the new head tags, icons, card and loading screen from v2/loading; the
  description and tagline from the join ("Stomp the sand", "Call, Hook, Ride", "desktop browsers",
  "a keyboard and a mouse": there are no touch controls in this build, and no horn).
- **`src/main.js`** (loading): the staged boot of v2/loading. The two systems it did not know go in at
  their places in `SYSTEM_ORDER`: `call` is the third unit of the `waker` stage, `rideRig` the second
  of five in `caller`.
- **`src/core/arrival.js`** (no text clash): `call` and `rideRig` join `FROZEN`, so they stand still
  under the black cover with the other player systems. The arrival test lists them.
- **`tools/playtest.mjs`** (loading): first `coverLifted()`, then the join's wait for the HUD (the HUD
  stands still while the cover is up). The join's longer limits stay.
- **`src/worm/wormFx.js`** (worm): v2/worm's ploughed furrow replaces the trail ribbon and the skirt, so
  the join's edits to those two go with them. Its region sand colour stays for the dust and grains
  (`groundSandAt`, four times a second). The furrow samples the ground's look itself. All its
  anchors were found in the merged `sandMaterial.js`.
- **`src/ui/loading.js`** (face): the new loader. The face branch had added a wait to the old one
  (`ctx.callerReady`, at most 12 s after the terrain). It now sits in `src/core/preload.js`: the 20 s cap on
  the `caller` stage counts only once the game-camera head is in, or 12 s after the terrain. Tested in
  `tests/loading-preload.test.js`.
- **`tools/shots.mjs`** (face): the join's `READY_MS` and view reset, plus the face branch's head wait,
  `--rtx`, `--preset` and `--prefix`.
- **`src/player/riderMesh.js`** merged without a clash; the result matches the reference merges on
  v2/body apart from newer face lines.

### v2/play

For ride and walking timing v2/play wins.

- **`src/core/save.js`**: merged without a clash but dropped the join's `drySpot`. `arrivalSpot` now goes
  through `safeSpot` with the scatter's ground, so a saved spot is dry and clear of rock.
- **`src/game/ride.js`**: `MOUNT_TIME` 2.2 and `DISMOUNT_TIME` 1.6 from v2/play. `CALL_PLANT_TIME` stays 0.55 s:
  a run of 8.2 m/s brakes under 1.5 m/s in 0.48 s.
- **`src/player/riderMesh.js`**: both imports (goggle hooks, dismount pose).
- **`tests/callride-machine.test.js`**: v2/play's timing, plus the join's test that a call out of a run
  is not dropped, at 60 and at 20 frames a second.
- **`tools/playtest.mjs`**: v2/play's clock; the join's way round the Waker, detours and rock search;
  `coverLifted()` after Begin and both Continues.
- **`tools/shots.mjs`**: preset, prefix and head wait kept, with v2/play's longer load limits.

## Terrain by a saved spot

The tiles held ready round a saved spot were hidden on the title screen before the view's own tiles
had been built: holes near the First Camp. A held tile that is on screen now stays until its
replacements are ready (`src/world/terrain.js`). `tests/loading-saved.test.js` turns the title view for
120 s and changes the quality, with no save and with one at the camp, 300 m off and far away.

## Cloak, horn and strap

- **Sleeve through the cloak at a run** (`src/player/cloth.js`). As the elbow went back, a yoke target
  jumped from the top of the arm to its outside and drew the cloth through the sleeve. It now waits on its
  own side. The drawn cloth is also kept off the arms, the belt pouches and the tether coil.
  Deepest point inside a collider, 0 to 8.2 m/s, all four presets: 49 mm before, 2.9 mm now (limit 9 mm,
  unchanged).
- **Horn and strap** (`src/player/cape/slung.js`). The horn was fixed to the chest. v2/motion's wider arm swing
  drives the cloth out behind the back, over the bell; `6885031` is not the cause (the bell lay as deep with
  it reverted). The horn now turns about its mouthpiece until it lies on the cloth, and the strap lies on
  the cloth from the left shoulder to the bell. The mouthpiece is tucked under the cloth at the right shoulder,
  as in v2/cape. Cost in Node: about 0.45 ms a frame on High, 0.25 ms on Low, on a busy PC.
- `tests/cape-slung.test.js` checks both from standing to 8.2 m/s, on the mount and the ride (low, high, ultra).
  `tests/cape-rig.test.js` no longer counts the strap as body: it is worn over the cloak.

The cape tests build the rider without the call and ride systems, so the cloak in the real stomp and
rein poses is not covered by them.

## Checks

102 test files in eight groups, one at a time, 60 s limit: all 1006 tests pass. `npm run build` passes (one
chunk is over 1500 kB, as before). `npm run check-release` passes, also with `--strict`.
`tools/ride-room.mjs` finds a way out for the Waker at all seven beacons.

Looked at on the graphics card (`tools/shots.mjs --rtx`): `vj-walk-gc` and `vj-sprint-gc` (whole horn and strap on the
cloak, no sleeve through it); `wh-01`, `wh-02` (head from the front, not moving) and `wh-05` (32 m/s): the jaws
stand parted in all three. No page errors. Run `wh-*` views without `vj-*` views: the reset after a
`vj-*` view drops the camera that the `wh-*` views pin.

Not checked: the play-test and the 30-minute tour on this build, and frame times on a graphics card. The
worm's new skin bakes run inside its creation call, not through the loader's recorded bakes; their
compile time on a cold start is not measured.

## Later merges

- **`integration` at `d4ff481`**: it edits `src/ui/menus.js` (Begin waits for the paved floor) beside
  v2/loading's arrival wait: check that the two waits do not add up.
- **v2/body**: `riderMesh.js` moves the neckline to `body/upper.js`; follow its own merge `640dfd2`. Rerun every
  `tests/cape-*` file.
