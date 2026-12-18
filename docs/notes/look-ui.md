# look/ui: interface polish

Builds `docs/specs/interface-polish.md`. Every new rule lives in a polish layer that one
attribute switches: `:root[data-polish]`. `ctx.debug.ui.polish.enable(false)` (or removing the
attribute in the console) restores the previous look in the same build.

## What was built (spec build list, in ranked order)

0. **Scaffold.** `src/ui/polish/index.js` (`installPolish(ctx, els)`), tokens, the attribute
   plumbing (`data-polish`, `data-tier`, `data-input`, `data-compact`, `--fit`, `--day`) and
   the debug helpers. No per-frame DOM writes; `update(dt)` only compares a number every 2 s.
1. **Shade system and text edge.** All radial pools are gone (toast, prompt, card, tagline,
   title menu). Text carries one tight contact edge (`--edge`, max blur 4 px) instead of the
   18 px halo. Prompt and toast sit on ribbons (dark band, hairline above and below, ends
   feathered over 56hu); the prompt fades its plate and children itself so a backdrop blur
   is never cut off by a fading parent. Lens bands on `#hud::before` follow `--day` and are
   hidden in photo mode. The region card is a long smooth bell of shade (a dip in exposure)
   whose strength follows `--day`, and its entrance animates `transform` instead of
   `letter-spacing`.
2. **Title recomposition.** New SVG wordmark (`wordmark.js`) mounted next to the static logo:
   flat bone letters, one asymmetric dune through N-D-W positioned from the measured W,
   grain band, crest hairline, teal wake drawn once. Lockup, tagline, menu, legend and foot
   note share the left grid line `--gx`; edge shades replace the pools. Cursor diamond,
   loading state (status label plus hairline with a sliding segment, no dead menu), leaving
   state, settled captures under `.no-veil`.
3. **Pause, settings and focus.** Pause is the title's left column with a context line
   (last region, beacons awake), the same menu component, `Esc` legend bottom left, a
   left-anchored scrim (blurred on Medium and up), and the open panel marked by a hollow
   diamond. Settings: tab strip (Picture, Sound, Controls, Interface, Progress; one group at
   a time, nothing scrolls), 44u rows with a row cursor, one-frame segmented controls, diamond
   slider thumb with a focus ring, rectangular toggle with a diamond thumb and the word
   On/Off, music row on the control column, Reset progress in ember on its own tab.
   Arrow keys follow `nav.js` (Up/Down move, never change a value).
4. **HUD instruments.** Tally sized by `--hu` with a teal-glow lit diamond and one pulse;
   gauge without the marker outline and with thin numerals; smaller, finer stamina ring;
   idle fade floors at 0.6 (compass, tally) and 0.85 (minimap); machined-brass minimap bezel
   (conic gradient ring, groove, glint, shadow) dimmed by `--day`; one key-cap design shared
   by the prompt, the chart hints and the legends.
5. **Fit.** `fit.js` plus one rAF-debounced resize listener; compact rules under
   `data-compact`. Checked at 853x480, 1280x720, 1600x900 and 2560x1440 (see below).
6. **Confirm dialog.** One component in both homes: left-aligned on the menu line, serif
   question, framed Cancel (diamond, ink frame) and Confirm (ember frame, `--ember-text` on its
   own 0.8 shade, half strength until `data-armed`). No inherited underline. On the title the
   scene and the wordmark step back.
7. **Chart chrome.** Lit work surface with a faint weave, hint ribbon with HUD key caps,
   a close button top right (calls `ctx.systems.map.close()`), sheet settle on open.
8. **Credits.** End-card typography; heading "Credits"; the acknowledgement line is
   unchanged and set off by a hairline (and asserted by a test).
9. **Begin flow.** The lockup fades before the fade to black (`.leaving`), and the HUD is
   held at 0 while `#fade.on` and arrives 400 ms after the picture.

## Files

New (owned): `src/ui/polish/{index,wordmark,legend,tabs,nav,navdom,fit,daylight,contrast,debug}.js`,
`src/ui/polish/{tokens,title,menus,hud,chart,motion}.css`, `tests/ui-polish.test.js`,
`tools/views/look-ui.json`, this file.

Edited (owned): `src/ui/menus.js`, `src/ui/styles.css`, `tests/ui-menus.test.js`.
`src/ui/map.css` and `tools/views/ui.json` are unchanged (the chart is restyled from the
polish layer).

### Edits to `src/ui/menus.js` (small, local; graphics-settings code untouched)

The eleven edits of spec 0.3, plus three small additions:

1. Imports `installPolish`; installs it after the dialog skeleton; `polish.update(dt)` in
   `update`, `polish.dispose()` in `dispose`.
2. `buildSettings` ends with `polish.enhanceSettings(root)` (the tab strip; it reads whatever
   sections exist, so an Auto-quality row or hint added to the Picture group needs nothing).
3. `sideButton` sets `data-act`; new `markPanel(which)` sets `aria-current` on the side button
   and `dialog.dataset.open`; closing a panel clears both.
4. `showPanel` focuses the first real tab stop (the active tab), not the first input.
   `focusables()` now skips `button[tabindex="-1"]` (the roving tabindex of the tab strip).
5. The ArrowUp/ArrowDown branch of `onKey` is replaced by `polish.navigate(e, open, sound)`.
6. `confirmInline(..., opener)`: Cancel returns focus to the opener; `data-armed` is set
   after `CONFIRM_ARM_MS` (one timeout, cleared on close).
7. `fadeThrough` adds `title.classList.leaving`; it is removed when the title shows again.
8. Esc out of a pause panel returns focus to the side button that opened it.
9. Vista orbit 0.012 -> 0.008 rad/s at the call site; debug gains `vista(t)`.
10. Credits heading `Credits`; `CREDITS_HTML` is exported.
11. `region:enter` keeps the last region name for the pause context line.

Additions: when the mode returns to `title` the first menu item is focused (so the cursor
diamond shows), and the debug `title()` refreshes and focuses the title menu (captures).
The pause context line text is built in `buildSide` (`polish.context(...)`).

### `src/ui/styles.css`

Only the `@media (prefers-reduced-motion: reduce)` block at the end is deleted (it overrode
the player's explicit "Reduce motion: Off"; `#ui[data-reduced]` already folds in the OS
preference).

## Quality gating and cost

- Low (and no tier): no backdrop blur anywhere. The pause scrim is flat (+0.06 alpha) and
  the old 6 px full-screen pause blur is gone, so Low gets cheaper while paused. The three
  large radial pools of the old HUD are replaced by flat tints and one static full-screen
  gradient (lens bands), repainted only when `--day` moves by 0.03 (at most every 2 s).
- Medium: as Low in play; the pause blur is 8 px (was 6 px).
- High and Ultra: the prompt and toast plates blur what is behind them (two small regions,
  only while shown). The pause blur is capped at 8 px on every tier because the engine
  keeps rendering while paused (spec 9 item 6). The Ultra card blur was not built (the card
  animates its own opacity, which would cut the blur off until the fade ends).
- Frame time (spec 8.4), riding state with a prompt and a toast, 12 s per sample, the GPU
  shared with other agents' captures, polish on/off alternated twice:
  Low on 25.6 / 35.9, off 37.0 / 29.8 fps; Medium on 14.3 / 20.8, off 16.0 / 19.1 fps.
  The spread between repeats (about 10 fps) is larger than any polish effect, so these
  numbers show no measurable regression but cannot prove the 10 % bound; re-measure on an
  idle machine.

## Viewports (spec 8.3; the harness cannot resize, so a private script set the viewport)

- 853x480 (`--fit` 0.85, compact): title, settings (Sound tab) and HUD fit with no scroll;
  foot note hidden; tab labels fit on one line.
- 1280x720 (0.85): title lockup fits on the grid line.
- 1600x900 (1.0): reference; all captures below.
- 2560x1440 (1.4): pause and settings scale up cleanly (vector sizes, no transform blur).
- 1024x576 (compact): pause with settings open; context line clear of the tab strip.
- Not checked by capture: 1536x864, 2048x1152, 1707x960 (covered only by the
  `fitScale`/`isCompact` tests).

## Captures (`npm run shots -- <views>`)

New views in `tools/views/look-ui.json`, each starting with `ctx.debug.ui.polish.reset()`:
`lui-title-keys`, `lui-title-bright` (vista t = 420 s: sun glare behind the lockup),
`lui-title-loading`, `lui-title-reduced`, `lui-pause-keys`, `lui-pause-low`,
`lui-settings-sound`, `lui-settings-interface`, `lui-settings-progress`, `lui-hud-noon-down`,
`lui-hud-night`, `lui-hud-idle-night`, `lui-card-noon`, `lui-card-beacon`, `lui-ride-surge`,
`lui-ride-low`, `lui-map-zoomed`, `lui-foot-medium`, `lui-card-golden` (the card over the golden-hour crest,
pinned, since `ui-region-card` depends on hud.js timing).

Forced states (all in `src/ui/polish/debug.js`, all released by `reset()` and by the harness's
`ctx.debug.ui.clear()` before the next view): `pinCard()` holds a card at full opacity;
`hideCard()` keeps the card that arrives with a teleport off a capture; `holdToast(text)`
re-pins a toast every 2.5 s for 20 s (hud.js expires it during the terrain wait);
`forceGauge(cls, speed, offset)` forces the gauge, and the release writes back what hud.js
would show for the live state (its own change cache), so the next view's numbers still
update. The numeral `0` and full arc in `ui-riding`/`ui-riding-low` are the simulation
(the same when shot alone and in the integration build), not the interface.
`ctx.debug.ui.pause()` with no panel now closes any open panel, and `ctx.debug.ui.title()`
resets the vista clock, so `ui-title`, `ui-confirm` and `ui-pause` are reliable after the
`lui-*` views in a full run.

## Review round 1 (fixes)

- Region card: no horizontal mask any more (the shade runs edge to edge, so it has no ends);
  peak `0.10 + 0.16 * --day` (was `0.24 + 0.32`); the bell is twice as tall (padding 160hu,
  `top` lifted 120hu so the title stays put). The contact edge carries the type.
- Lens bands: top `0.03 + 0.07 * --day` ending at 14 %, bottom `0.03 + 0.06 * --day` ending at
  18 %. Measured against `integration/shots` (same scene, left 500 px): `ui-foot-prompt` bottom
  row 0.93, top row 0.91; `ui-noon-prompt` bottom 0.93 (was 0.62 to 0.69).
- Minimap night tint lives on `.sw-minimap::after`: `.sw-minimap` is a z-index 20 stacking
  context, so anything on `#hud-minimap::after` (including its glass highlight) paints under
  the chart canvas. Integrator: that highlight and inner shadow are currently invisible.
- Low gauge: the under-stroke drops to 0.18 opacity, 3 wide, so the dashed track is clean.
- Chart close: round dark face in a 2u brass ring (the bezel's conic gradient, masked).
- `data-input` is written only in menus (`title`/`paused`); in play the last device is kept
  in a variable and applied once when a menu opens (checked in `update()`, no DOM write
  unless it differs).
- Settings tabs: no focus diamond; focus is the standard ring plus a 3 px full-ink underline.
- Compact pause: side column 230u with a 24u gap; the context line wraps in its column.
- Wordmark: `duneProfile(crest, slipEnd)` builds the sand from the measured W (crest) and the
  measured start of the A after it (slip face back below the baseline there), so the A
  stands whole. Tested in `tests/ui-polish.test.js`.

## For the integrator

- Nothing to wire in `index.html` or `main.js`: the polish layer is installed by the menus.
  If the wordmark should show before JS loads, `wordmarkSvg()` returns the markup to paste.
- The chart close button is mounted lazily once `ctx.systems.map` exists (it is created
  after the menus).
- Harness: on this machine the page needed 60 to 80 s to load under shared load, beyond the
  30 s `page.goto` timeout in `tools/shots.mjs`; captures here used a local copy with longer
  timeouts (not committed). Consider raising those timeouts.
- Requests from spec 9 still open: `hud.js` compass backing store by `--fit` (the compass
  keeps a scale, fit part capped at 1.25), compass north letter in `#eb9a72`, a debug hold for
  vigor and speed, optional `.field .hint` from the Auto-quality work (already styled).
- The Auto-quality engineer's work in the Picture group needs no change here.

## Unfinished

- Ultra card backdrop blur (see Quality gating).
- The toast still fades as a whole (its text is a bare text node in `hud.js`), so on High its
  plate blur engages at the end of the 240 ms fade rather than during it.
- Frame-time bound unproven on this shared GPU (see numbers above).
- Viewport rows at 125 % zoom not captured (see Viewports).
- `--shade` keeps its existing meaning (an opaque colour used by `styles.css`); the rgb
  triplet the spec calls `--shade` is `--shade-rgb`.
