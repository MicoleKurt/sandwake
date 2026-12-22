<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/logo.svg" />
  <img src="public/brand/logo-light.svg" alt="Sandwake" width="420" />
</picture>

**Stomp the sand. Call a 420-metre Waker. Ride it across an open desert.**

[![Play in your browser](docs/play-button.svg)](https://micolekurt.github.io/sandwake/)

Free, nothing to install. Plays on computers, and with touch controls on phones and tablets.

[![Deploy](https://github.com/MicoleKurt/sandwake/actions/workflows/deploy.yml/badge.svg)](https://github.com/MicoleKurt/sandwake/actions/workflows/deploy.yml)

</div>

![The Caller, seen from behind in his cape, stands on open sand while a colossal Waker, its whole ringed body showing, crosses the dunes ahead of him](docs/screenshots/hero.png)

## The game

You are the Caller. Walk out onto deep sand, stomp, and wait while a swell crosses the dunes
towards you. A Waker surfaces: a burrowing creature 420 metres long, ringed in cracked hide. Throw
two hooks, take the reins and ride it across the Vael Erg to wake seven beacon spires.

| ![The Caller on open sand as a Waker rears out of the dunes ahead](docs/screenshots/calling.png) | ![Riding on the back of a Waker with two hooked reins, jaws spread ahead](docs/screenshots/riding.png) |
|:---:|:---:|
| **Call it.** Stomp the open sand and hold your ground. | **Ride it.** Steer, surge and breach with two hooked reins. |
| ![The Caller at the foot of a stone beacon spire](docs/screenshots/beacon.png) | ![The hand-drawn chart of the Vael Erg, partly revealed](docs/screenshots/chart.png) |
| **Wake the spires.** Seven beacons, each in its own region. | **Chart the desert.** The map draws itself as you travel. |

- **An open world** of dune seas, salt pans, slot canyons and red buttes, about 12 km across.
- **Day, night and sandstorms** that change the light and how far you can see.
- **Everything is made in code.** Every texture, model, sound and note of music is generated when
  the game runs. There are no downloaded models, images, fonts or audio.

## Controls

| Input | On foot | Riding |
|---|---|---|
| W A S D | Move | W speed up, S slow, A/D steer |
| Mouse | Look | Orbit camera |
| Shift | Run | Surge |
| C | Walk, on and off (uneven steps on open sand) | |
| Space | Jump | Breach |
| F (hold) | Stomp to call | Roar |
| E | Throw hooks / wake beacon (hold) | Dismount when slow; hold A or D to choose the side |
| M | Map | Map |
| Tab | Toggle minimap | Toggle minimap |
| H | Photo mode (hide HUD, free orbit) | same |
| Esc / P | Pause, settings | same |

**On a phone or tablet**, hold it sideways. Your left thumb moves and steers (push lightly to walk), dragging on the right
looks around, and round buttons do the rest: Stomp, Hook, Jump, Surge, Breach, Dismount. Tap the
small map to open the chart.

Menus work with the keyboard alone: arrow keys or Tab to move, Enter to choose, Esc to go back.
Progress saves itself in your browser, and **Continue** on the title screen puts you back where
you left off.

## What you need

- A computer with a keyboard and mouse, or a recent phone or tablet. **Touch play is new**: it was
  tested on emulated phones and tablets, so please report anything odd on yours.
- A current Chrome, Edge or Firefox, or Safari 16.4 or later, with hardware acceleration on.
- Integrated graphics work. **Auto** quality adjusts to your machine; pick **Low** in Settings if it
  still feels slow.

The first load builds the world on your machine, so it takes a little while. A progress bar
counts to 100 percent.

## Run it locally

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

## How it is built

[Three.js](https://threejs.org) (WebGL2) and [Vite](https://vite.dev), in plain JavaScript
modules with JSDoc types. The interface is DOM and CSS over the canvas, with no UI framework.

- **Terrain** streams in tiles from a deterministic heightfield, built in Web Workers.
- **Materials** extend `MeshStandardMaterial` through `onBeforeCompile`.
- **Sound and score** are synthesised live with WebAudio.
- **Quality presets** (Low, Medium, High, Ultra, Auto) scale resolution, shadows, view distance,
  particles and post effects.
- **Every push** to `main` runs the unit tests and a release guard, then deploys to GitHub Pages.

<details>
<summary><b>Project layout</b></summary>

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

</details>

Design notes and specifications are in [`docs/`](docs/README.md). To report a bug or suggest a change,
see [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

Design, code, procedural art, sound and score: the Sandwake authors. Built with
[three.js](https://threejs.org) (MIT) and [Vite](https://vite.dev) (MIT).

Inspired by classic desert science fiction, including Frank Herbert's Dune. Sandwake is an original work and is not affiliated with or endorsed by the Dune franchise.

## Licence

[MIT](LICENSE). [NOTICE.md](NOTICE.md) explains what the licence covers.
