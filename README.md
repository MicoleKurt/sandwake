# Sandwake

Sandwake is an original open-world desert game that runs in the browser. You are the
Caller: walk out onto deep sand, sound a bone horn and wait while a swell crosses the dunes
towards you. A Waker, a 160-metre burrowing creature of plated hide and glowing seams,
surfaces and circles. Throw a tether, ride it across the Vael Erg and wake seven beacon
spires scattered through an invented desert of dune seas, salt pans, slot canyons and red
buttes.

**Play:** https://micolekurt.github.io/sandwake/

## What you need

- A desktop or laptop with a keyboard and mouse. Phones and tablets are not supported.
- A current Chrome, Edge or Firefox, or Safari 16.4 or later, with WebGL2 and hardware
  acceleration turned on.
- Integrated graphics work: choose a lower Quality in Settings if the frame rate drops.
  **Auto** adjusts it while you play.

The first load builds the world on your machine (textures, terrain, shadows, shaders), so it
takes a little while; a progress bar shows each stage.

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

Click **Begin** to start; the click also turns on sound and mouse look. Menus work with the
keyboard alone: Tab / Shift+Tab or the arrow keys to move, Enter or Space to choose, Esc to
go back. Progress saves itself (after each beacon, on dismount, on pause and every 30
seconds), and **Continue** on the title screen puts you back where you left off.

## Run locally

Needs Node.js 22.12 or later (CI uses Node 24).

```sh
npm install
npm run dev            # development server with hot reload
npm test               # unit tests (Vitest)
npm run build          # production build into dist/
npm run preview        # serve the production build
npm run check-release  # release guard (after a build): no audio, no remote URLs, credit line
npm run shots          # headless captures of named views into shots/ (needs Chrome or Edge)
npm run playtest       # scripted play-through with real input, PASS/FAIL per step
```

Add `?debug=1` to the URL for an overlay (fps, terrain tiles, position) and the
`window.__sandwake` debug API (`debug.teleport(x, z)`, `debug.summon()`, `debug.mount()`,
`debug.setTime(t)`, `debug.storm()`, `debug.lightAll()`).

## Music

No music ships with the game, and the repository contains no audio files. All sound effects
and the score are synthesised at runtime with WebAudio.

You can play your own music instead of the original score, locally:

- **A file next to the game:** put a track at `public/music/soundtrack.mp3` and run
  `npm run dev`. The game looks for that one file at start and loops it if it is there.
- **From inside the game:** Settings → **Use my own music…** and pick a file. It is kept in
  your browser (IndexedDB) for your next visit; **Remove** deletes it and **Music source →
  Original score** switches back.

Everything in `public/music/` except its README is git-ignored, and the build removes it
from `dist/`. A track you supply stays on your machine, is never uploaded, and is credited on
screen as supplied by you. Only use music you have the right to play.

## Tech notes

- Three.js 0.187 (WebGL2) and Vite, plain JavaScript ES modules with JSDoc types, no UI
  framework: the interface is DOM and CSS over the canvas.
- Every texture, mesh, sound and note of music is generated in code at runtime. There are
  no downloaded models, images, fonts or audio.
- Custom shading through `MeshStandardMaterial.onBeforeCompile`; terrain tiles, texture
  bakes and far terrain shadows are built in Web Workers from a deterministic heightfield.
- Quality presets (Low, Medium, High, Ultra, Auto) scale render resolution, shadows, view
  distance, particles and post effects.
- Deployed to GitHub Pages by `.github/workflows/deploy.yml`; see `docs/RELEASE.md`.

```
index.html          page skeleton, loading screen, title screen, HUD and dialog mount points
src/main.js         boot, shared context, fixed system order, main loop
src/core/           engine, input, events, settings, quality, noise, save, debug
src/world/          heightfield, terrain streaming, sand and rock, sky, weather, landmarks
src/worm/           the Waker: simulation, mesh, material, effects
src/player/         the Caller, cloth, camera, footprints
src/game/           ride, objectives, tutorial, game flow
src/fx/             particles and post-processing
src/audio/          WebAudio engine, synthesised sounds, generative score, player track
src/ui/             loading screen, HUD, menus, map and minimap, styles
tests/              Vitest unit tests
tools/              screenshot harness, play-through, release guard
docs/               design plan, look specs, integration notes, release steps
```

## Credits

Design, code, procedural art, sound and score: the Sandwake authors. Built with
[three.js](https://threejs.org) (MIT) and [Vite](https://vite.dev) (MIT).

Inspired by classic desert science fiction, including Frank Herbert's Dune. Sandwake is an original work and is not affiliated with or endorsed by the Dune franchise.

## Licence

The source code is released under the MIT licence; see [LICENSE](LICENSE), which also
explains what the licence covers.
