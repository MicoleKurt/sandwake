# Sandwake

Sandwake is an original open-world desert game that runs in the browser. You are a Caller:
walk out onto the deep sand, sound your bone horn, and wait while a swell crosses the dunes
towards you. A Waker, a 160-metre burrowing creature of plated hide and glowing seams,
surfaces and circles. Throw a tether, ride it across the erg, and wake seven beacon spires
scattered through an invented desert of dune seas, salt pans, slot canyons and red buttes.

<!-- Screenshot: add a capture from `npm run shots` here once the release build is final. -->

## Play

The game is published to GitHub Pages from this repository by the CI workflow. Open the
Pages link of the repository (Settings → Pages) in a desktop browser with WebGL2. Click
**Begin**; the click also enables sound and mouse look.

## Controls

| Input | On foot | Riding |
|---|---|---|
| W A S D | Move | W speed up, S slow, A/D steer |
| Mouse | Look | Orbit camera |
| Shift | Sprint | Surge |
| Space | Jump | Breach |
| F (hold) | Sound horn | Roar |
| E | Tether / wake beacon (hold) | Dismount (when slow) |
| M | Map | Map |
| Tab | Toggle minimap | Toggle minimap |
| H | Photo mode (hide HUD, free orbit) | same |
| Esc / P | Pause, settings | same |

Menus work with the keyboard alone: Tab / Shift+Tab or the arrow keys to move, Enter or
Space to choose, Esc to go back.

## The loop

1. Start on foot at First Camp, a rock shelf, at dawn.
2. Walk onto open sand and hold **F** to sound the horn.
3. A Waker arrives and circles; press **E** near the ridge behind its head to tether on.
4. Ride to a Beacon Spire, dismount, climb the plinth and hold **E** to wake it.
5. Call again. When all seven sing, the finale plays and free roam continues.

Progress saves itself (after each beacon, on dismount, on pause and every 30 seconds) and
**Continue** on the title screen puts you back on foot where you left off.

## Run locally

```sh
npm install
npm run dev      # development server with hot reload
npm test         # unit tests (Vitest)
npm run build    # production build into dist/
npm run shots    # headless captures of named views into shots/ (needs Chrome or Edge)
npm run playtest # scripted play-through with real input, PASS/FAIL per step (shots/playtest/)
```

Debug: add `?debug=1` to the URL for an overlay (fps, terrain tiles, position) and
`window.__sandwake` with `debug.teleport(x, z)`, `debug.summon()`, `debug.mount()`,
`debug.setTime(t)`, `debug.storm()` and `debug.lightAll()`.

## Music

All sound effects and the score are synthesised at runtime with WebAudio. The repository
contains no audio files.

You can play your own music instead of the original score:

- **Local file**: put a track at `public/music/soundtrack.mp3` before running `npm run dev`.
  The game tries this one relative file at start and loops it if it exists.
- **In the game**: Settings → **Use my own music…** and pick a file. It is stored in your
  browser (IndexedDB) and reused on your next visit; **Remove** deletes it, and
  **Music source → Original score** switches back at any time.

Everything in `public/music/` except its README is git-ignored. A track you supply stays on
your machine or in your browser, is never uploaded, and is credited on screen as
player-supplied ("Music: <file> — supplied by the player. © its respective owners. Not
distributed with Sandwake."). Only use music you have the right to play.

**Deploy only through the CI workflow: a local `npm run build` copies your private
`public/music` file into `dist/`. Never publish a locally built `dist/`.**

## Originality

Sandwake is an original work: its world, place names, creature, characters, interface,
art, sound and score were made for this project and are generated procedurally at runtime.
It uses no names, designs or assets from any existing book, film or game, and distributes
no third-party art or audio.

## Tech and layout

Three.js and Vite, plain JavaScript ES modules with JSDoc types, no UI framework (the
interface is DOM and CSS over the WebGL canvas). Terrain meshes are built in a Web Worker
from a pure, deterministic heightfield. Quality presets (Low, Medium, High, Ultra, Auto)
scale render resolution, shadows, view distance, particles and post effects.

```
index.html               page skeleton: title screen, HUD and dialog mount points
src/main.js              boot, shared context, fixed system order, main loop
src/core/                engine, input, events, settings, quality, noise, save, debug
src/world/               heightfield, regions, terrain streaming, sand and rock, sky, weather
src/worm/                the Waker: simulation, mesh, material, effects
src/player/              the Caller, cloth, camera, footprints
src/game/                ride, objectives, tutorial, game flow
src/fx/                  particles and post-processing
src/audio/               WebAudio engine, synthesised sounds, generative score, player track
src/ui/                  HUD, menus, map and minimap, styles
tests/                   Vitest unit tests for the pure logic
tools/shots.mjs          headless screenshot harness (views in tools/views/*.json)
tools/playtest.mjs       scripted end-to-end play-through of the whole loop
```

## Credits

Design, code, procedural art, sound and score: the Sandwake authors. Built with
[three.js](https://threejs.org) (MIT) and [Vite](https://vite.dev) (MIT).

Inspired by classic desert science fiction, including Frank Herbert's Dune. Sandwake is an original work and is not affiliated with or endorsed by the Dune franchise.

## Licence

The source code is released under the MIT licence; see [LICENSE](LICENSE), which also
explains what the licence covers.
