# Release prep (branch release/prep)

GitHub Pages readiness: sub-path build check, release guard, CI review, loading screen and
start-up failure handling, page head, README and release steps. Nothing was published or
pushed and no remote was added.

## Files

New: `src/ui/loading.js`, `src/ui/loading.css`, `tools/check-release.mjs`,
`docs/RELEASE.md`, this note.
Changed: `index.html` (head and loading block only), `src/main.js` (small, listed below),
`package.json` (one script line), `.github/workflows/deploy.yml`, `README.md`.
Not touched: `public/favicon.svg` (it already works at the sub-path: Vite rewrites
`/favicon.svg` to `./favicon.svg`; the source now says `./favicon.svg` directly).

## Every edit to index.html

1. Head:
   - `<title>` is now "Sandwake: ride the Waker across an open desert"; new
     `<meta name="description">` text; added `<meta name="color-scheme" content="dark">`.
   - Favicon link `href="/favicon.svg"` → `href="./favicon.svg"`.
   - Link-preview tags: `og:type`, `og:site_name`, `og:title`, `og:description`,
     `twitter:card` (`summary`), `twitter:title`, `twitter:description`. No image tags
     yet (review round 1: they pointed at a file that did not exist): the social card PNG
     and its `og:image` / `twitter:image` tags, with the **absolute** Pages URL, go in the
     same commit as the live link (docs/RELEASE.md lists the exact tags).
   - A small inline `<style>`: critical rules for `#boot` (dark cover, which panel shows),
     so the first paint is the loading screen even before the bundled CSS arrives and the
     error panels are readable if the CSS file itself fails to download.
   - An inline `<script>` (moved here from the end of `<body>` and rewritten): detects
     WebGL2 (and frees its probe context with `WEBGL_lose_context`), sets
     `<html data-boot="nogl">` when it is missing, sets `data-boot="fetch"` when a script
     or stylesheet fails to download (capture-phase `error` listener), sets
     `data-boot="error"` (with the message in Details) when a script error happens before
     the loader has started (a bundle that fails to parse), and a watchdog does the same if
     `window.__sandwakeLoad` still does not exist 5 s after `load`; and makes the
     `#boot [data-act="reload"]` buttons reload the page. It no longer rewrites
     `#title nav`.
2. Body: the old `<noscript>` line and the old inline WebGL2 script after `#ui` are replaced
   by the `<div id="boot">` block (wordmark, a visually hidden `<h1>`, progress bar with
   `role="progressbar"`, stage label (the only `aria-live` part, so the percent is not
   announced), "Continue anyway" button, touch-screen note, `<noscript>` message, and four
   failure panels: `nogl`, `fetch`, `lost`, `error`). It sits between `#ui` and the module
   script. `#ui`, `#title` and everything else are unchanged.

## Every edit to src/main.js

```diff
+import { startWithLoader } from './ui/loading.js';          // after the post.js import
 ...
- * @returns {Ctx}
+ * @param {(stage: string, ctx?: Ctx) => Promise<void>} [step] awaited between boot stages (loading screen)
+ * @returns {Promise<Ctx>}
-export function boot(container) {
+export async function boot(container, step = async () => {}) {
 ...
   engine.resize();
+  await step('world');
 ...
   setLandmarkExclusions([...]);
+  await step('scatter');
   S.scatter = createScatterSystem(ctx);
+  await step('beacons');
   S.beacons = createBeaconSystem(ctx);
+  await step('glassbloom');
   S.glassbloom = createGlassbloomSystem(ctx);
+  await step('dressing');
   S.dressing = createDressingSystem(ctx);
+  await step('ambient');
   S.ambient = createAmbientSystem(ctx);
+  await step('creatures');
   S.worm = createWormSystem(ctx);
 ...
   S.post = createPostSystem(ctx);
 
+  await step('shaders', ctx);
   const systems = SYSTEM_ORDER.map((name) => S[name]);
 ...
-if (container) boot(container);
+// Release: the loading screen follows start-up and reports failures (src/ui/loading.js).
+if (container) startWithLoader((step) => boot(container, step));
```

Merge notes:
- `boot` is now `async` and returns a Promise of `ctx`; nothing else imports it.
- A branch that adds or moves system creation lines only needs to keep the
  `await step(...)` lines between the groups (their exact position is not critical; the
  names only drive the label and the bar).
- `step('shaders', ctx)` runs `renderer.compileAsync(scene, camera)` (capped at 20 s)
  *before* the animation loop starts. **It does not remove the first-frame freeze** (review
  round 1 measured it): it reaches only part of the programs (43 when it finished, 89 after
  the first frame, 117 at the end). Post-processing (`src/fx/post.js` passes, FXAA) and
  shadow/depth materials are not in `scene` for `compileAsync(scene, camera)`, so they
  still compile synchronously in the first frame (11 to 28 s of main-thread freeze on this
  machine). **For integration:** pre-compile the post passes and the shadow programs
  (e.g. `compileAsync` on the post scene/quad, or one hidden render of the shadow pass)
  during the shaders stage; and `createScatterSystem` is a single 14 to 21 s task, which
  only scatter.js can split. The loading screen now shows these two waits as their own
  stages ("Placing rocks and plants", "Drawing the first frame") with matching shares.
- While boot sits between stages, `window.__sandwake` (debug builds only) is withheld and
  restored after the shader pre-compile, so `tools/shots.mjs` and `tools/playtest.mjs`,
  which wait for it, get a context with every system built. **For integration (tools are
  not this track's):** the first frame still runs after `__sandwake` appears, so the shots
  tool's 15 s terrain wait also covers that freeze and can log "terrain or far-shadow bake
  not ready after 15 s" on a slow machine (seen for `camp-dawn`; the capture is saved). Tools
  should wait for `window.__sandwakeLoad.state !== 'loading'` (up to ~90 s) before the
  first capture.

## Loading screen (src/ui/loading.js, loading.css)

Stages and their share of the bar (from measured times, after review round 1): start 1%, world
(renderer, terrain streaming, sky, weather, texture bake worker) 3%, scatter (rocks and
plants) 22%, beacons, glassbloom, dressing and ambient 1% each, creatures (Waker, Caller)
5%, shaders (pre-compile) 9%, frame (the first frame: done on the second poll after boot
returns) 36%, terrain tiles (`terrain.stats`, plus `getTerrainTextures().ready`) 13%, dune
shadows (`terrain.farShadow.state.near/far.valid`, capped 8 s after the terrain) 4%, title
(`#title.ready`, set by menus.js after its own warm-up) 3%. It reads these states; no system was changed. It hands over when every
stage is done, when play has started (a tool set the mode), or after 60 s.

- Fades (0.9 s opacity) into the title screen (only the cover's own opacity
  `transitionend` hides it; the bar's transform transition used to cut the fade short); `#app` and `#ui` are `inert` while it
  covers them, and focus goes to the first title button afterwards.
- Failure panels: missing WebGL2, a file that did not download, WebGL context lost (at any
  time: a capture listener on `#app` from the moment the loader exists, so also while boot
  is running, plus an `isContextLost()` check when boot returns; during play it exits
  pointer lock), exception during start-up or a bundle that never starts (with a Details
  box: message or stack, and user agent). Each has next steps and a Reload button, which
  gets focus (also for failures the head script flagged before the loader ran;
  `__sandwakeLoad.state` is then `failed` with the kind in `failure`).
- Touch-only devices (`hover: none` and `pointer: coarse`, no fine pointer): the note that
  the game needs a keyboard and mouse and a "Continue anyway" button come first; the world
  is built only after the tap, then the screen fades into the title as usual. Narrow
  desktop windows no longer get the note.
- Supported browsers: three.js uses class static blocks, so Safari needs 16.4 or later
  (README and the WebGL2 panel say so); Chrome 94 and Firefox 93 are the other floors.
- Read-only state for tools: `window.__sandwakeLoad` (`state`, `stage`, `progress`,
  `fractions`, `times` in ms).
- Performance: nothing runs per frame after the hand-over (its rAF loop stops). No effect on
  any quality tier during play.

Measured on this machine (GPU shared with other agents, headless Chrome, so slow), after review
round 1: scatter 13.9 s (one task), beacons to ambient 0.2 s, creatures 2.5 s, shader
pre-compile 5.1 s, first frame 28 s (one task), terrain and shadows 9.3 s, done at 60.6 s.
The bar moves at every stage boundary and stands still only inside the two single tasks,
under labels that name them.

## Release guard (tools/check-release.mjs, `npm run check-release`)

Fails on: tracked audio and video (mp3, ogg, oga, wav, m4a, m4b, flac, aac, opus, weba,
webm, mp4, mid, midi, aif, aiff, wma, caf, amr, mka); tracked fonts, 3D models, images and
other video (allowlist: `docs/screenshots/*.png`, `public/social-card.png`); any tracked
file in `public/music/` but its README; tracked `dist/`, `shots/` or `node_modules/`;
anything in `dist/` but html, js, css, svg, md (and `social-card.png` at its root);
anything in `dist/music/` but README.md; remote URLs (http, https, ws, wss,
protocol-relative in loading positions) in built text files, except XML namespace URIs and
the page's `<meta>` tags; `data:audio/` or `data:font/` in built files; absolute-root
loads (`src`/`href` in HTML, `url(/...)` and `@import` in CSS, `import`/`from`/`fetch`/
`Worker`/`URL` with a `/...` string in JS); the credit line missing from README.md or the
built JS. Release items (warnings, **failures with `--strict`**, which CI uses): an
`og:image`/`twitter:image` that is not an absolute https URL or whose file is not in
`dist/`, a README image that does not exist, the README live-link placeholder. So CI will
not deploy until the live link is filled in. Options: `--strict`, `--dist`, `--readme`,
`--no-git`. Checked against 17 forced cases (each audio/font/model/image type, inlined
audio and font, CSS and JS root paths, remote URL, extra dist/music file, relative and
absolute og:image with and without the file, missing README image, staged webm/png/woff2).

## CI (.github/workflows/deploy.yml)

Updated to the current majors: `actions/checkout@v7` (with `persist-credentials: false`),
`actions/setup-node@v7` with Node 24 and npm cache, `actions/configure-pages@v6`,
`actions/upload-pages-artifact@v5`, `actions/deploy-pages@v5`. Added the release guard
after the build, job timeouts, and `cancel-in-progress: false` (GitHub's recommendation for
Pages: never cancel a deployment mid-way). Permissions: `contents: read` for the workflow;
`pages: write` and `id-token: write` only on the `deploy` job (the build job runs
third-party packages). Unit tests run with `--testTimeout=30000` (several tests take 3 to
4 s and timed out at the 5 s default on a busy machine). **For integration:** set
`test.testTimeout: 30000` in vite.config.js so local runs match. The release guard runs
with `--strict`.

## Not done / for the owner

- The README image lines and the page's image tags were removed until final captures
  exist (after the look branches merge). docs/RELEASE.md says how to add the social card,
  its absolute-URL tags and the live link in one commit.
- docs/RELEASE.md commands are for Git Bash; PowerShell forms are given where they differ.
- The workflow was not run on GitHub (no remote by instruction); it was reviewed against the
  current action definitions, and its steps (`npm test`, `npm run build`,
  `npm run check-release`) were run locally on Windows.
- Title tagline ("Call · Tether · Ride") wraps oddly on a 390 px phone screen; that is
  styles.css/menus.js (not this track).
