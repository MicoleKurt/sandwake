# Interface polish: direction for the look/ui track

Scope: title screen, begin flow, pause, settings, credits, confirm dialogs, prompts, toasts,
region cards, HUD (compass, beacon tally, vigor gauge, stamina ring, minimap frame) and the
chrome around the chart screen. This document directs; it contains no game code.

Bar: "make all super realistic like playing premium game". For the interface that means: it
must look like it was designed with the film behind it, not laid over it. Anything that reads
as a web page (smudged gradients, pill toggles, boxes with gaps, fuzzy text halos, a flat CSS
border pretending to be brass) is a fault.

Originality: nothing here borrows a name, layout, glyph or treatment from an existing film,
book or game. The one allowed mention of an existing work is the Credits line, which must
survive byte for byte (section 11 adds a test for it).

Captures judged (all 1600x900, High, from `integration/shots`): `ui-title`, `ui-begin`,
`ui-pause`, `ui-settings`, `ui-credits`, `ui-confirm`, `ui-foot-prompt`, `ui-noon-prompt`,
`ui-region-card`, `ui-riding`, `ui-riding-low`, `playtest/01-title`, `playtest/03-tutorial-prompt`,
`map-full-high`, `map-zoom-label`, `dunes-night`. The brief also named `playtest/19-map-open`
and `playtest/21-settings-panel`; they do not exist in that folder, so `map-full-high`,
`map-zoom-label` and `ui-settings` stand in for them.

---

## 0. Ownership and how the work lands

Owned and editable: `src/ui/styles.css`, `src/ui/map.css`, `src/ui/menus.js` (title, pause,
credits, confirm, settings layout only), NEW files under `src/ui/polish/`, `tools/views/ui.json`,
`tools/views/look-ui.json`, `tests/ui-menus.test.js`, NEW `tests/ui-polish.test.js`,
`docs/notes/look-ui.md`.

Not editable: `index.html`, `src/main.js`, `src/ui/hud.js`, `src/ui/map.js`, `src/ui/map-survey.js`,
`src/ui/minimap.js`, `tools/shots.mjs`, and inside `menus.js` the graphics-settings logic
(`SETTINGS_LAYOUT` quality field, `buildField`, anything the Auto-quality engineer touches).
HUD, chart and minimap are restyled through CSS selectors only.

### 0.1 One layer, one switch

All new styling lives in new CSS files under `src/ui/polish/`, imported by
`src/ui/polish/index.js`, which `menus.js` imports. Every rule is prefixed
`:root[data-polish]`. That gives three things:

1. **Order independence.** `styles.css` is imported by `main.js`, `map.css` by `map.js`; the
   bundle order of the polish CSS relative to them is not guaranteed. The prefix adds one
   attribute of specificity over every existing selector, so polish wins wherever it lands.
   Never rely on source order; never use `!important` (only the reduced-motion block may).
2. **A kill switch.** `document.documentElement.removeAttribute('data-polish')` restores the
   old look in the same build: used for before/after captures and for frame-time A/B.
3. **A clean merge.** `styles.css` and `map.css` stay almost untouched (one deletion, 0.3).

`index.js` exports `installPolish(ctx, els)` returning `{ update(dt), enhanceSettings(root), dispose() }`.
It sets, on `<html>`:

| Attribute / property | Values | Written when |
|---|---|---|
| `data-polish` | `1` | once at install |
| `data-tier` | `low` `medium` `high` `ultra` | install, then on `quality:change` (read `ctx.quality.preset`) |
| `data-input` | `keys` `pointer` | on the first `keydown` after pointer use and the first `pointermove` after key use (modality change only, never per event) |
| `data-compact` | present / absent | on `resize` (section 6) |
| `--fit` | unitless 0.85..1.4 | on `resize`, one write, rAF-debounced |
| `--day` | unitless 0..1 | from `update(dt)`: sample `ctx.world.time.t` every 2 s, write only if it moved by 0.03 or more |

CSS with no `data-tier` behaves as Low. There are no per-frame DOM writes and no layout reads
in `update`.

### 0.2 New files

```
src/ui/polish/index.js      installPolish, attribute plumbing, imports the CSS below
src/ui/polish/tokens.css    tokens, type scale, shade recipes, keycap, legend bar, focus ring
src/ui/polish/title.css     title lockup, menu list, loading state
src/ui/polish/menus.css     pause, settings, tabs, controls, credits, confirm
src/ui/polish/hud.css       ribbons, lens bands, card, tally, gauge, stamina, minimap bezel
src/ui/polish/chart.css     chart-screen surround, hint bar, close button
src/ui/polish/motion.css    keyframes and the reduced-motion overrides (imported last)
src/ui/polish/wordmark.js   wordmarkSvg() -> string, mountWordmark(brandEl)
src/ui/polish/legend.js     key-legend bar builder
src/ui/polish/tabs.js       settings tab strip (enhanceSettings)
src/ui/polish/nav.js        pure focus model for arrow keys (no DOM)
src/ui/polish/fit.js        fitScale(w, h), isCompact(w, h): pure
src/ui/polish/daylight.js   dayFactor(t): pure
src/ui/polish/contrast.js   ratio(), over(): pure; token table used by the tests
src/ui/polish/debug.js      ctx.debug.ui.polish helpers for the captures
```

### 0.3 Edits to existing files (all small and local)

`menus.js`:

1. Import `installPolish`; call it after the dialog skeleton is built; call `polish.update(dt)`
   in `update` and `polish.dispose()` in `dispose`.
2. `buildSettings`: last line calls `polish.enhanceSettings(root)`.
3. `sideButton(label, fn)`: also set `b.dataset.act` (`resume`, `map`, `settings`, `credits`,
   `quit`, `back`). `showPanel`: set `aria-current="true"` on the matching side button, clear it
   on the others; set `dialog.dataset.open = which`. Closing a panel removes both.
4. `showPanel` focus: focus the first tab stop (for a radio group that is its checked radio),
   not the first `input`. Today Settings opens with the focus ring on "Auto" while "High" is
   filled (visible in `ui-settings`).
5. `onKey`: replace the ArrowUp/ArrowDown branch with the model in section 4 (the two early
   returns for radio and range inputs go; `preventDefault` always).
6. `confirmInline(container, question, onYes, opener)`: Cancel restores focus to `opener`, not to
   the first visible button. After `CONFIRM_ARM_MS` set `box.dataset.armed = ''` (one timeout).
7. `fadeThrough`: add `title.classList.add('leaving')` before the fade; remove it when the title
   is shown again.
8. Esc out of a panel and `closePanel` restore focus to the side button that opened the panel.
9. Vista: orbit speed constant at the call site 0.012 -> 0.008 rad/s (`vistaPose` itself and its
   test are unchanged). Debug block gains `vista(t) { vistaT = t; }`.
10. Credits heading `['h3', 'Sandwake']` -> `['h3', 'Credits']` (from the title the dialog heading
    already says "Sandwake", so the screen reads "Sandwake / Sandwake"). `export` `CREDITS_HTML`
    for the test. The acknowledgement line is not touched.
11. Listen to `region:enter` and keep the last region name for the pause context line (2.4).

`styles.css`: delete the `@media (prefers-reduced-motion: reduce)` block at the end. `menus.js`
already resolves the OS preference into `#ui[data-reduced]`; the media block overrides the
player's explicit "Reduce motion: Off". Nothing else changes in `styles.css` or `map.css`.

`polish/index.js` is imported by `menus.js`, which the Node test environment imports: it must
not touch `document` or `window` at module scope (guard inside `installPolish`). CSS imports
from a JS module are already proven safe in the tests (`map.js` imports `map.css`).

---

## 1. What is wrong now, frame by frame

### 1.1 `ui-title` (and `playtest/01-title`)

- **Two smudges on the picture.** A dark brown oval sits behind the menu at lower left (roughly
  x 100..340, y 500..770) and a grey smear sits behind the tagline along the horizon haze
  (y 370..405). They are `radial-gradient(closest-side ...)` pools at up to 0.66 alpha. They
  read as dirt on the lens. This is the strongest "web page" tell in the build.
- **The wordmark fights the scene.** At 1100 px it covers 69 % of the frame width, runs straight
  through the beacon beam (the beam passes behind the final E) and crowds the ringed planet:
  three focal points piled into one corner. It is a flat cream fill that shades to tan at the
  bottom, which reads as grubby rather than lit.
- **The buried-letters idea is undersold.** The dune cut removes 13..29 % of the letter feet along
  a 1.5 px hairline. That is the ambiguous zone: it looks like a clipping error. The E loses its
  bottom arm and leaves a detached sliver (x 1275, y 330), so the word reads "SANDWAKF". The teal
  wake line at 0.55 alpha is nearly invisible on lavender haze.
- **No alignment.** Wordmark and tagline are centred; the menu hangs at x 142 on no line that
  anything else uses; the foot note is centred again.
- **No hierarchy and no cursor.** Continue, Begin, Settings and Credits are four identical 15 px
  labels. In the capture nothing shows which one has focus; a keyboard player cannot see where
  they are. No key legend.
- **Small type.** Foot note is 10 px. Tagline dots are teal on lavender (about 1.6:1).
- **Load state** (`01-title`): wordmark and a live-looking menu on flat black, no progress, then
  the world arrives under a static logo. Nothing is choreographed.

### 1.2 `ui-confirm`

- Cancel carries **two underlines of different widths**: the white menu underline (inherited from
  `#title nav button::after`) and a wider teal inset bar. It looks broken.
- The question starts at x 128 and the buttons at x 177; neither sits where Begin was (x 142).
- "Confirm" is ember text on a 0.62 scrim over sand: 2.3:1 at noon sand, failing AA.
- Nothing else changes when the question appears: the scene and wordmark are at full strength,
  so it does not read as a decision.

### 1.3 `ui-pause`

- A small block (x 395..575, y 100..385) in the upper left of a frame that is otherwise 75 %
  empty brown blur. It looks unfinished at 1600x900 and will look lost at 2560x1440.
- The scrim is one flat brown at 0.72: muddy, and the world you paused is unreadable.
- "Paused" overshoots the hairline: heading right edge x 573, menu text right edge x 541.
- Focus is a 1 px underline only. No key hints, no context (where am I, how many beacons).
- Menu is right-aligned here and left-aligned on the title: the same component in two shapes.

### 1.4 `ui-settings`

- **Two highlights in one control.** "Auto" has the focus ring, "High" is filled. Which is chosen?
- Segmented options are separate boxes with 4 px gaps: a row of web buttons.
- The pill toggle is a phone control; nothing else in the game is round-cornered like it.
- Section headers are teal. Teal is the Waker's seam and the beacons; spending it on "PICTURE"
  cheapens it.
- "Use my own music..." starts at the label column, not the control column; "No file chosen" is
  set in tracked bold capitals like a heading.
- Thirteen rows need about 790 px; the panel is capped at 76 vh (684 px at 900). The overflow is
  hidden behind a fade with no scroll cue. At 1280x720 the list is cut after Controls.
- "Paused" (44 px) and "Settings" (24 px) sit side by side on different baselines (y 138 vs 126).
- The open panel is not marked in the left menu.
- Everything is fixed pixels: a 560 px panel is a postage stamp at 2560x1440.

### 1.5 `ui-credits`

- Reads as a web "About" page: five grey paragraphs at one size. Acceptable words, no typography.

### 1.6 `ui-begin`, `ui-foot-prompt`, `playtest/03-tutorial-prompt` (HUD on foot)

- **Fuzzy text.** HUD type uses three shadows including an 18 px halo at 0.5. Over rippled sand the
  halo turns letter edges soft and dirty ("Hold - sound the horn" in `ui-foot-prompt`).
- **Smudge again.** The toast sits in a visible dark oval on clean blue sky (y 100..150).
- The toast is decorated with two en dashes; the tutorial prompt (`03`) is 14 px tracked capitals
  at reduced alpha on red rock, the weakest text in the build.
- The stamina ring is a bare 40 px white ring at bottom centre. It reads as a loading spinner.
- The key cap (26 px, 5 px radius) and the chart screen's key caps (11 px text in a thin 3 px
  radius box) are two different designs for the same object.
- The minimap rim is `box-shadow: 0 0 0 3px #8a6b32`: a flat mustard CSS border around a
  beautifully shaded chart. It is the one place a material is promised and not delivered.
  Verify also: `minimap.js` mounts into `#hud-minimap`, not `#minimap-slot`, so the rule
  `#hud-minimap:has(#minimap-slot > *)` never matches and the placeholder ring and ember tick
  are probably still being drawn with the real minimap.

### 1.7 `ui-noon-prompt`, `ui-region-card` (title card)

- At noon the card title is cream on pale sand held up only by shadows and a grey oval; the
  right-hand rule is lost on bright sand; the 13 px subtitle is about 1.3:1 without its halo.
- The card animates `letter-spacing` for 1.2 s: a layout pass on every frame of the entrance.

### 1.8 `ui-riding`, `ui-riding-low` (gauge)

- The teal arc is a 3 px line inside a 7 px dark under-stroke: a marker-pen outline, the most
  toy-like mark on screen. The speed numeral is 32 px with a 3 px dark stroke: outlined
  "caption" lettering.
- Both captures show `0 M/S`, and the low-vigor capture shows a full teal arc: the simulation
  overwrites the state the view sets. The low and surge looks have never been judged.
- Idle fade takes compass, tally and minimap to 0.25. On sky that is under 2:1; at night
  (`dunes-night`) "BEACONS 0 / 7" is effectively gone, and a 25 % minimap looks like a ghosted
  render, not a design choice.

### 1.9 `map-full-high`, `map-zoom-label` (chart chrome)

- The sheet is excellent. Around it: a flat brown radial vignette (no surface under the paper),
  a rounded dark pill of hints in italic serif with a third key-cap style, no close control for
  the mouse (the pointer is free here), and the pill sits on top of the chart when zoomed.

---

## 2. The target, in visible terms

### 2.1 Three materials, nothing else

1. **Ink.** Warm bone type and hairlines, `#f3ead8`. Every glyph carries one tight contact edge,
   never a halo: `--edge: 0 0 1px rgb(14 10 7 / .95), 0 0 2px rgb(14 10 7 / .7), 0 1px 4px rgb(14 10 7 / .55)`.
   Largest blur radius anywhere on text: 4 px.
2. **Shade.** Darkness that belongs to the frame. It appears in exactly three forms, all with
   straight horizontal or edge-anchored geometry, never a floating oval:
   - *edge shade*: a gradient anchored to a screen edge (left side of title and pause; the thin
     top and bottom lens bands of the HUD);
   - *ribbon*: a band with two crisp hairlines (top and bottom) whose ends feather out to
     nothing (prompt, toast, chart hints; at large scale the region card);
   - *plate*: a full scrim (pause panel area, confirm).
3. **Brass.** Only for physical instruments the Caller carries: the minimap bezel and the chart
   screen's fittings. Shaded as metal, dimmed at night.

One accent: **teal `#58d6c4` means alive** (vigor fill, a waking beacon, hold progress, the wake
line). It is never used for headings or decoration. **Ember `#d8744a` means spent or
destructive** (low vigor, low stamina, north tick, destructive actions); as text it is too dark,
so text uses `--ember-text: #eb9a72` and only on shade of 0.8 or more.

One glyph: **the diamond**. It is already the beacon mark, the slider thumb and the compass
marker. It becomes the cursor too: a filled diamond marks the focused item in every list, a
hollow diamond marks the open panel.

Line weights: 1 px hairlines (drawn as borders so they snap to device pixels), 2 px tracks,
3 px live fills. Corner radius: 2 px on every rectangular control, 3 px on key caps, circles
only for instruments. No pills.

### 2.2 Tokens (`tokens.css`)

`--u: calc(1px * var(--fit, 1))` is one design pixel; all sizes below are multiples of `--u`.
Inside `#hud`, `--hu: calc(1px * var(--fit, 1) * var(--hud-scale))`.

| Token | Value | Use |
|---|---|---|
| `--ink` | `#f3ead8` | text, marks |
| `--ink-2` | `rgb(243 234 216 / .82)` | secondary text; only on shade >= 0.62 |
| `--ink-3` | `rgb(243 234 216 / .66)` | tertiary; only on shade >= 0.72 |
| `--hair` | `rgb(243 234 216 / .22)` | hairlines, control borders at rest |
| `--hair-2` | `rgb(243 234 216 / .5)` | hover borders, tracks |
| `--shade` | `14 10 7` (rgb triplet) | all scrims: `rgb(var(--shade) / a)` |
| `--teal`, `--ember`, `--ember-text` | as above | |
| `--gx` | `max(calc(72 * var(--u)), 6vw)` | the left grid line shared by title, pause, legend |
| `--ease-out` | `cubic-bezier(.22,.61,.36,1)` | entrances |
| `--ease-in` | `cubic-bezier(.55,.06,.68,.19)` | exits |
| `--t-fast` / `--t-base` / `--t-slow` | 120 ms / 200 ms / 360 ms | press and hover / focus and toggles / screens |

Type scale (system stacks only; `--serif` and `--sans` unchanged):

| Role | Face | Size | Weight | Tracking |
|---|---|---|---|---|
| Screen heading | serif | 40u | 400 | 0.02em |
| Panel heading, confirm question | serif | 22u | 400 | 0.02em |
| Card title | serif caps | clamp(26u, 3.4vw, 44u) | 400 | 0.32em |
| Menu item | sans caps | 16u | 500 | 0.22em |
| Label (headers, legend, tally, units) | sans caps | 12u, floor 11 px | 600 | 0.18em |
| Body, control label | sans | 14u, floor 12 px | 400 | 0.02em |
| Prompt text | sans | 16hu | 500 | 0.04em |
| Speed numeral | sans, tabular | 34 (SVG units) | 300 | 0.02em |

Rules: no text under 11 CSS px after scaling; capitals at 14 px and above track 0.22em, below
that 0.18em (the current 0.26em at 15 px is too gappy); tracked lines are optically centred by
a negative right margin equal to the tracking (existing technique, keep it).

### 2.3 Title screen

The title is the opening frame of a film. The vista is the hero; the interface takes the left
third and gives the right two-thirds (beam, ringed planet, the stacked crests) back.

- **Lockup on the left grid line.** Wordmark, tagline, menu, legend and foot note all start at
  `--gx`. Wordmark width `min(46vw, 760u)` (736 px at 1600, down from 1100), top at 24 vh. Tagline
  under it, left-aligned, 12u, tracking 0.42em. Menu begins 9 vh below the tagline.
- **Edge shade instead of pools.** `#title::before` becomes three edge-anchored gradients:
  left `rgb(shade / .66)` from 0 to 24 vw, falling to 0 at 46 vw; bottom `.5` to 0 over 22 vh;
  top `.3` to 0 over 18 vh. The nav and tagline backgrounds are removed. The left of the frame
  is simply the dark side of the picture; the light (beam, planet, sunlit crests) is on the right.
- **Wordmark** (new SVG built by `wordmark.js`, swapped in for `.logo`; `index.html` untouched):
  flat bone fill with a 5 % top-to-bottom tone change, no tan; one 1 px contact shadow. The sand
  takes the word at one place only: a single asymmetric dune (long windward slope from the left,
  crest under the W, short slip face before the K) rises through the feet of N, D and W. S, A, K
  and E stand whole, so the word always reads. The cut edge breaks into grains over the last few
  units. A bone hairline traces the crest and fades at both ends; the teal wake line draws once
  under it, left to right, and rests at 0.45.
- **Menu.** A list with a 20u gutter on the left for the cursor diamond, 44u rows, 16u labels.
  Rest: `--ink-2`. Highlighted (focus or hover, which are the same thing here, section 4): full
  ink, filled diamond in the gutter, hairline underline. The first item (Continue, else Begin)
  is the same size as the rest; it leads because it is first and starts highlighted. Disabled
  items sit at 0.38 with no hover.
- **Legend** (keys modality only), 28u below the menu: `[up][down] Choose   [Enter] Select`,
  using the shared key cap. **Foot note** bottom left on the grid line, 12u.
- **Loading.** Before ready: wordmark and a label "Reading the dunes..." with a 120u hairline and
  a 24u bright segment sliding along it. On ready the veil lifts, then tagline and menu arrive
  in a 60 ms stagger (section 5).
- **Leaving.** On Begin or Continue the lockup fades out in 200 ms before the fade to black, so
  the last thing seen is the world, not a menu.

When done: at 1600x900 the frame is a dawn vista with a quiet column of bone type on its dark
left edge; no shape anywhere reads as a gradient; the eye goes wordmark, beam, menu.

### 2.4 Pause

- Same left column as the title, on `--gx`: heading "Paused" (serif 40u) at 14 vh; under it one
  context line in label type, for example `THE VAEL ERG  ·  1 OF 7 BEACONS AWAKE` (last
  `region:enter` name and `state.objectives.litCount`; omit a part that is unknown); then the
  menu, left-aligned, the same component as the title menu; then, pinned bottom left, the
  legend (`[Esc] Resume` always; arrows in keys modality).
- "Quit to title" is separated by 12u and, when highlighted, shows `PROGRESS IS SAVED` in label
  type to its right (`[data-act='quit']::after`).
- **Scrim**: left-anchored edge shade, `rgb(shade / .88)` from 0 to 30 vw, `.8` at 34 vw, easing
  to `.46` at the right edge; with a panel open (`#pause[data-open]`) the gradient holds `.8`
  out to 72 vw. Behind it the frozen world: blurred and slightly desaturated on Medium and up,
  untouched (flat scrim, alphas +0.06) on Low. The right of the frame shows where you stopped.
- **Panel** starts at `calc(var(--gx) + 300u)`, max width 600u, its heading on the same baseline
  as "Paused".

### 2.5 Settings

- **Tabs.** Picture, Sound, Controls, Interface, Progress become a tab strip across the top of
  the panel (label type; the active tab in full ink with a 2 px ink underline; others `--ink-3`).
  One group is visible at a time (at most five rows), so nothing scrolls at any supported size.
  Group headers inside the panel are hidden (the tab is the header).
- **Rows**: 44u tall; label column 200u; control; value column 64u, right-aligned, tabular. The
  focused row's label goes to full ink and a diamond appears in the row gutter.
- **Segmented control**: one hairline frame, cells divided by hairlines, no gaps. Chosen cell:
  ink fill, shade text. Because focus now lands on the chosen radio and arrows move both
  together, there is only ever one highlight.
- **Slider**: 2u track, ink up to the value, diamond thumb 10u; focused or dragged: thumb 14u
  with a two-tone ring, value text full ink.
- **Toggle**: a 36x18u rectangle (2u radius) with the diamond thumb sliding left to right; "Off"
  or "On" in label type beside it (state is never colour alone).
- **Music row** aligned to the control column; the file name in body type.
- **Reset progress** on its own tab; ember hairline frame, `--ember-text` label.

### 2.6 Confirm dialog (one component, two homes)

Left-aligned on the grid line. Question in serif 22u. Two framed buttons, 44u tall, at least
120u wide, 12u apart: **Cancel** first, highlighted with the diamond and an ink frame;
**Confirm** with an ember frame and `--ember-text` label on its own `rgb(shade / .8)` fill. For
its first 450 ms (the existing ignore window) Confirm sits at half strength and comes up when
`data-armed` is set, so what the eye sees matches what a click does. No underlines. While a
confirm is open on the title the left shade deepens by 0.2 and the wordmark drops to 0.6.

### 2.7 HUD

- **No pools.** The radial glows under toast, prompt, card and tagline are removed.
- **Lens bands.** One pseudo-element on `#hud` with two edge gradients: top
  `rgb(shade / calc(.08 + .26 * var(--day)))` falling to 0 at 22 % of the height; bottom
  `calc(.12 + .30 * var(--day))` falling to 0 at 34 %. Stronger at noon, almost nothing at
  night. They must never be visible as a band, only felt as the frame closing in.
- **Ribbons** for the prompt and the toast: a dark band `rgb(shade / .58)` with a 1 px `--hair`
  line top and bottom, ends feathered to nothing over 56hu, text on the solid part. On High and
  Ultra the band also blurs what is behind it, which removes the sand ripple under the letters.
  The toast loses its dashes; the tutorial prompt uses the same ribbon at full ink.
- **Key cap**: 28hu square, 3hu radius, 1 px ink frame, `rgb(shade / .55)` fill, a 1 px light
  line inside the top edge and a 2 px darker lip at the bottom: a key with a little height. The
  same rule set styles the chart hints and the menu legend.
- **Region card**: the ribbon at large scale. A band across the middle 64 % of the width,
  `rgb(shade / calc(.24 + .32 * var(--day)))` at its centre line, fading to nothing above and
  below and at both ends; title and subtitle on it; the two side rules fade outward. At noon
  the band reaches 0.56, which carries the 13u subtitle at AA. On a beacon card the subtitle
  stays ink (teal text would be 3.4:1 there) and takes a small teal diamond in front of it:
  teal as a mark, not as type.
- **Tally**: label 12hu; diamonds 9hu; unknown dots 5hu at 0.7. A lit diamond is filled ink with
  a soft teal glow (fill plus glow, so not colour alone); it pulses once when it lights.
- **Gauge**: the dark under-stroke drops from 7 to 5 units at 0.38 (a soft seat, not an
  outline); track 1.5 at `--hair-2`; fill 3, teal, round caps; numerals lose their stroke and go
  to weight 300; "VIGOR" and "M/S" to 11 units. Low: ember fill at 4, dashed track (existing
  logic). Surge: teal glow (existing).
- **Stamina ring**: 30hu, track 1.5, fill 2.5. Smaller and finer, it stops reading as a spinner.
- **Idle**: compass and tally rest at 0.6, the minimap at 0.85. Nothing goes below 0.6.
- **Minimap bezel**: a 6hu machined-brass ring (conic gradient of light and dark brass stops for
  the anisotropic sheen, masked to a ring), a dark groove inside it, a soft shadow under the
  instrument, a faint glass glint top left. Brightness follows `--day` so it does not glow at
  night.
- Every HUD size scales by `--hu` rather than `transform: scale`, so text, frames and the
  minimap stay sharp at HUD size 140 % and at 2560x1440 (the compass canvas is the exception,
  section 9).

### 2.8 Chart screen chrome

- **Surround**: the sheet lies on a dark work surface lit from above: a warm pool
  (`rgb(96 70 44 / .9)`) under the sheet falling to near black at the edges, plus a 2 % two-way
  hairline weave so it is a surface and not a gradient.
- **Hints** become the shared legend: a ribbon at bottom centre, shared key caps, labels in
  label type (the chart's own voice is italic serif; the chrome speaks like the rest of the
  interface). It still fades after the first look.
- **Close control** top right for the mouse: a 44u hit area, a hairline frame and a diamond-cut
  cross, calling `ctx.systems.map.close()`.
- **Open**: the sheet settles (scale 1.015 to 1 over 350 ms) as the surround fades in.

---

## 3. Build list, ranked by visible gain

Costs are GPU or CPU cost in play unless stated. "Free" means static CSS rasterised once.

### 0. Scaffold (prerequisite)
`index.js`, `tokens.css`, the attributes of 0.1, the `menus.js` hooks of 0.3, `debug.js`.
Tier: all. Cost: one attribute write on quality or modality change; one style write on resize;
one number compare every 2 s. Done when: removing `data-polish` in the console restores the old
look completely and putting it back restores the new one.

### 1. Shade system and text edge (every frame of the game changes)
Technique:
- `tokens.css`: `--edge` replaces `--shadow` under `:root[data-polish] #hud`, title and menus.
- `hud.css`: set `background: none` on `#hud-toast`, `#hud-prompt`, `#hud-card` (pools gone);
  hide `#hud-toast::after` and reuse `#hud-toast::before` as the ribbon plate.
- Ribbon plate recipe (a `::before` on `#hud-prompt` and `#hud-toast`; the parent gets
  `isolation: isolate`):
  `position:absolute; inset:0; z-index:-1; background: rgb(var(--shade) / .58);`
  `border-block: 1px solid var(--hair);`
  `mask-image: linear-gradient(90deg, transparent, #000 calc(56 * var(--hu)), #000 calc(100% - 56 * var(--hu)), transparent);`
  Text padding-inline is 72hu so glyphs always sit on the solid part.
- Blur: `:root[data-tier='high'], [data-tier='ultra']` add
  `backdrop-filter: blur(calc(6 * var(--hu))) saturate(.8)` to the two plates. The region card
  band blurs on Ultra only (it is about 1000x200 px).
- Backdrop-root rule (see traps): the plate must not sit under a parent whose opacity is
  animating. So `#hud-prompt` and `#hud-toast` are held at `opacity: 1` and shown or hidden with
  `visibility` (delayed transition), while the plate and the text children each run their own
  opacity transition keyed off the parent's `.on` class.
- Centring: replace `left:50%` plus `translateX(-50%)` with `left:0; right:0; margin-inline:auto;
  width:fit-content` on prompt and toast (a half-pixel translate blurs text at 100 % zoom).
  Prompt height above the bottom margin: `calc(var(--m) + 132 * var(--hu))` (96hu when compact).
- Lens bands: `#hud::before { inset:0; background: linear-gradient(180deg, rgb(var(--shade) / calc(.08 + .26 * var(--day, .6))), transparent 22%), linear-gradient(0deg, rgb(var(--shade) / calc(.12 + .30 * var(--day, .6))), transparent 34%); }`
  and `#ui[data-photo] #hud::before { opacity: 0 }` (the existing photo rule only hides children).
- `daylight.js`: `dayFactor(t) = clamp((sin(2 * PI * (t - 0.25)) + 0.05) / 0.35, 0, 1)`: 0 at
  night, about 0.5 at the title's 0.27, 1 from 0.31 to 0.69, 0.86 at golden hour 0.71.
- Card: `#hud-card` background becomes a vertical gradient (transparent, band alpha at 30 % and
  70 %, transparent) and the element takes a horizontal mask (transparent, black at 18 % and
  82 %, transparent). Side rules become `linear-gradient` fades.
Tier and cost: Low and Medium, flat tints (cheaper than the three large radial pools now); High,
two small backdrop blurs while a prompt or toast shows (well under 0.3 ms at 1600x900 on
integrated graphics, zero when neither shows); Ultra adds the card blur for about 5 s per card.
Done when: `ui-foot-prompt`, `ui-noon-prompt` and `ui-region-card` show no oval anywhere; text
edges are crisp at 300 % zoom of the capture; the noon card subtitle is readable at arm's length.

### 2. Title recomposition
Technique:
- `wordmark.js` builds the SVG as a string and `mountWordmark` replaces `.brand .logo` once.
  viewBox `0 0 1200 240`; `<text x=600 y=170 textLength=1060 lengthAdjust=spacing font-size=150>`
  (keep `textLength`: it holds the width across fallback serifs). Sand profile, top of sand:
  `M-40 178 C200 176 430 168 560 150 S660 138 700 139 C740 140 800 168 880 174 S1100 178 1240 180`.
  Mask = everything above the profile, edge displaced by the existing turbulence filter at
  scale 2, plus a 5-unit band below it filled with a 1.2-unit dot pattern at about 55 % cover
  (the grains). After mounting, read the W's position with `getStartPositionOfChar` once and
  shift the profile so the crest sits under the W. Acceptance for the cut: S, A, K, E whole; N
  kisses the sand; D loses at most 18 % and W at most 30 % of cap height.
  Crest hairline: the same profile, 1.25 ink, stroke gradient 0 -> .75 -> 0 along x. Wake: the
  profile offset 9 units down, teal 1.25, `pathLength=100`, drawn by `stroke-dashoffset`.
- `title.css`: `.brand` to `left: var(--gx); transform:none; width:min(46vw, calc(760 * var(--u))); top:24vh; text-align:left`;
  tagline `margin: calc(14 * var(--u)) 0 0; padding:0; background:none`;
  nav `left: var(--gx); top:auto; position:absolute; padding:0; background:none` placed under the
  brand (make `#title` a grid column on the grid line if simpler); `#title::before` per 2.3.
- Menu item: `padding-left: calc(20 * var(--u))`; `::before` = the diamond (8u square rotated 45
  degrees, ink) at the gutter, `opacity:0; transform: translateX(calc(-6 * var(--u))) rotate(45deg)`,
  shown on `:is(:focus, :hover)`; the existing `::after` underline is kept but starts at the text.
- `legend.js`: builds `<p class="legend">` with `<kbd>` caps; appended inside `#title` and
  `#pause .side`; shown by `:root[data-input='keys']`.
- Loading: `#title:not(.ready) .status` gets the hairline (`::after`, 120u wide, a 24u segment
  animated with `transform: translateX`).
- `#title.leaving .brand, #title.leaving nav { opacity:0; transition: opacity 200ms var(--ease-in) }`.
- `#title.no-veil *` : `animation: none; transition: none` so `ctx.debug.ui.title()` captures the
  settled state.
Tier and cost: all tiers; free (static SVG and gradients; the wake animates one stroke for 1.8 s).
Done when: `ui-title` shows the lockup on one left line, the right two-thirds clean, the word
readable as SANDWAKE with the dune taking N-D-W, a visible cursor on the first item.
Harness note: `tools/shots.mjs` clicks (800, 450) to start. Nothing clickable may sit there at
1600x900. The left lockup keeps it clear; check after any layout change.

### 3. Pause, settings and the focus system
Technique:
- `menus.css`: `#pause` grid becomes `grid-template-columns: calc(300 * var(--u)) minmax(0, calc(600 * var(--u)))`,
  `padding: 14vh var(--gx) 6vh`, `justify-content:start`; `.side { justify-self:start; text-align:left }`;
  the side nav loses its right border and reuses the title menu rules (write those rules once
  for `#title nav button, #pause .side nav button`).
- Scrim: `background: linear-gradient(90deg, rgb(var(--shade) / .88) 0, rgb(var(--shade) / .8) 34vw, rgb(var(--shade) / .46) 100%)`;
  `[data-open]` variant holds `.8` to 72 vw. `backdrop-filter`: none on Low (alphas +0.06);
  `blur(8px) saturate(.75)` on Medium; `blur(14px) saturate(.7) brightness(.9)` on High and Ultra.
- `[aria-current='true']` side button: full ink, hollow diamond (`::before` with a 1 px ink
  border, no fill).
- `tabs.js` `enhanceSettings(root)`: collects `root.querySelectorAll('section')`, reads each
  `h4` text, builds `<div role="tablist">` of `<button role="tab">` (roving tabindex) before the
  first section, marks sections `role="tabpanel"`, shows one (`.is-active`), hides the `h4`s with
  `.sr-only`. Remembers the last tab in a module variable so "Remove" (which rebuilds the panel)
  returns to Sound. No dependency on what is inside a section, so the Auto-quality work is
  unaffected.
- Controls, CSS only on the existing markup:
  `.seg` gets one hairline border and `gap:0`; `.seg span` loses its own border and takes
  `border-left: 1px solid var(--hair)` except in the first cell.
  `input.toggle`: `border-radius: 2u; width:36u; height:18u`; draw the thumb as a background
  image (an inline SVG diamond as a data URI authored in the CSS) whose `background-position`
  moves from left to right; do not use `::after` on the input (not reliable in every engine).
  "Off"/"On": `.field.check input.toggle + *` does not exist, so add the word with
  `.field.check::after { content: 'Off' }` and `.field.check:has(input:checked)::after { content: 'On' }`.
  Slider thumb: 10u, and 14u under `:focus-visible` and `:active` with the two-tone ring.
- Focus ring (every control that is not a menu item):
  `outline: 1px solid var(--ink); outline-offset: 3px; box-shadow: 0 0 0 5px rgb(var(--shade) / .7)`
  (light ring on a dark ring: visible on any background).
- Row cursor: `.field:focus-within > label, .field:focus-within > legend { color: var(--ink) }`
  and a diamond in the gutter via `.field:focus-within::before`.
- Arrow-key model: section 4 (`nav.js` plus the `onKey` edit).
Tier and cost: Low gets faster than now (the full-screen blur is removed on Low); Medium is the
same class of cost as now; High and Ultra pay a larger blur only while paused.
Done when: `ui-pause` and `ui-settings` read as a designed screen at 1600x900: one left column,
one highlight, the open panel marked, no scroll, the paused world visible on the right.

### 4. HUD instruments
Technique (all selectors exist today):
- Tally: `.dia` sizes by `--hu`; `.dia.lit { background: var(--ink); filter: drop-shadow(0 0 calc(4 * var(--hu)) rgb(88 214 196 / .7)); animation: dia-wake 1.2s var(--ease-out) }`.
- Gauge: `#hud-gauge .under { stroke-width:5; stroke: rgb(var(--shade) / .38) }`, `.track { stroke-width:1.5 }`,
  `text { stroke: none }`, `.speed { font-weight:300; font-size:34px }`, `.unit { font-size:11px; letter-spacing:.28em }`.
  Size the SVG by width and height in `--hu` (vector, stays sharp) and drop `scale()` from its
  transform.
- Stamina: width and height 30hu; stroke widths as 2.7.
- Idle: `.hud-group.idle { opacity:1 }` then `.hud-group.idle #hud-compass, .hud-group.idle #hud-objective { opacity:.6 }`,
  `.hud-group.idle #hud-minimap { opacity:.85 }`, each with the 1.5 s transition.
- Minimap: size `#hud-minimap` by width and height `calc(176 * var(--hu))` with `transform:none`
  (the minimap re-measures its slot with a ResizeObserver and redraws at native resolution).
  `#hud-minimap::before` (unconditional, replaces the placeholder ring; `z-index:2`):
  `inset: calc(-5 * var(--hu)); border-radius:50%;`
  `background: conic-gradient(from 210deg, #6e5223, #e2c17a 12%, #8f6f33 24%, #5c4319 38%, #cfa95c 52%, #f3dc9c 58%, #8a6a30 70%, #4f3a15 84%, #6e5223);`
  `mask: radial-gradient(closest-side, transparent calc(100% - 6 * var(--hu) - .5px), #000 calc(100% - 6 * var(--hu)), #000 calc(100% - .5px), transparent);`
  `filter: brightness(calc(.55 + .45 * var(--day, .6)))`.
  `#hud-minimap::after` (`z-index:2`): `inset:0; border-radius:50%; box-shadow: inset 0 0 0 1px rgb(20 12 4 / .65), inset 0 calc(2 * var(--hu)) calc(6 * var(--hu)) rgb(0 0 0 / .45); background: radial-gradient(ellipse 70% 45% at 36% 16%, rgb(255 255 255 / .14), transparent 70%)`.
  Neutralise the old rim: `.sw-minimap { box-shadow: 0 calc(3 * var(--hu)) calc(10 * var(--hu)) rgb(0 0 0 / .4) }`,
  `.sw-minimap::after { box-shadow:none; background:none }`.
- Key cap: one rule set for `#hud-prompt kbd, .sw-map__hint kbd, .legend kbd`.
Tier and cost: all tiers, free (static gradients; the one `filter` is on a static pseudo and is
re-rasterised only when `--day` changes).
Done when: in `ui-riding` the bezel reads as metal with a light side and a dark side, the arc is
a clean teal line with no outline look, and in the idle night capture every label is readable.

### 5. Fit: one interface from 853x480 to 2560x1440
Technique: section 6. `fit.js` (pure) plus one `resize` listener; `--u` and `--hu` everywhere in
the polish CSS; compact rules under `:root[data-compact]`.
Tier and cost: all tiers; one style write per resize.
Done when: the criteria in section 6 hold at all ten viewports.

### 6. Confirm dialog
Technique: `.confirm` to `align-items:flex-start; text-align:left`; inside `#title nav` pad it by
the menu gutter so the question starts where the labels start; `.confirm button::after { display:none }`
(kills the inherited underline); remove the teal inset bar; Cancel `.is-default` gets the ink
frame and the diamond; `.danger` per 2.6; `.confirm:not([data-armed]) .danger { opacity:.5 }`
with a 150 ms transition; `#title:has(.confirm)::before` adds a `rgb(shade / .2)` layer and
`.brand` goes to 0.6.
Tier and cost: all, free.
Done when: `ui-confirm` shows one frame style, one highlight, aligned to the menu line, and the
scene visibly steps back.

### 7. Chart chrome
Technique: `chart.css` overrides `.sw-map` background (radial pool plus two
`repeating-linear-gradient` weaves at 2 % alpha, 3 px pitch, 90 degrees apart) and
`.sw-map__hint` (ribbon recipe, `border-radius:0`, label type, `font-style:normal`);
`.sw-map .sw-map__canvas { transform: scale(1.015); transition: transform 350ms var(--ease-out) }`,
`.sw-map.is-open .sw-map__canvas { transform:none }`. `index.js` appends
`<button class="sw-map__close" aria-label="Close chart">` to `.sw-map` when it exists and
`ctx.systems.map?.close` is a function (the click is a user gesture, so the pointer re-lock
inside `close()` is allowed).
Tier and cost: all, free (static backgrounds; the transform is compositor-only).
Done when: `map-full-high` shows the sheet on a lit surface, hints in the same key caps as the
HUD, a close control top right.

### 8. Credits
Technique: CSS only. Heading serif 22u; paragraphs 15u/1.65 in `--ink-2`, max width 34em; the
last paragraph (the acknowledgement) is set off by a hairline above it and 13u type. Words
unchanged except the heading (0.3 item 10).
Tier and cost: all, free. Done when: `ui-credits` reads as an end card, not a web page.

### 9. Begin flow and HUD arrival
Technique: `#ui:has(#fade.on) #hud { opacity:0 }` and a 600 ms, 400 ms-delayed opacity
transition back, so the HUD arrives after the picture, not with it. The title's `.leaving` state
(item 2). No JS beyond the one class.
Tier and cost: all, free. Done when: in a manual run, Begin gives: lockup out, black, world in,
then HUD in, with no frame where menu and HUD are both visible.

---

## 4. Keyboard: arrows work like a controller

Model (pure, in `nav.js`; `onKey` in `menus.js` only maps keys to it):

| Where | Up / Down | Left / Right | Enter / Space | Esc |
|---|---|---|---|---|
| Title menu, pause menu, confirm | previous / next item, wrapping | confirm only: move between Cancel and Confirm; pause menu with a panel open: Right enters the panel | activate | title: nothing; pause: resume; confirm: cancel |
| Tab strip | Down enters the tab's first row | previous / next tab (wrapping, activates) | activate | back to the side menu item that opened the panel |
| Settings row: slider | previous / next row, clamped (no wrap) | adjust by one step (native) | none | as above |
| Settings row: segmented | previous / next row | previous / next option (native; selects) | none | as above |
| Settings row: toggle, button | previous / next row | Left returns to the side menu | toggle / activate | as above |

- Up and Down always move between rows; they never change a value. Today they change slider
  values and radio choices, which traps a keyboard player inside the first control.
- From the first row, Up goes to the tab strip. PageUp / PageDown switch tabs from anywhere in
  the panel. Home / End jump to the first / last row.
- Tab and Shift+Tab keep working as now (the trap in `#pause` is unchanged).
- In menu lists the pointer and the keys drive one cursor: `pointerenter` on a menu item focuses
  it (`preventScroll`). So highlight, hover and focus are one state there, and styling keys off
  `:focus` (not `:focus-visible`, which is false for script focus after pointer use). In
  settings rows hovering does not move focus.
- Focus is never lost: every close or cancel returns it to the control that opened the thing.
- `nav.js` API: `rows(model)` in, `next(model, index, key)` out, where the model is a plain array
  of `{ kind: 'item'|'tab'|'range'|'radio'|'toggle'|'button', group }`. No DOM, tested in Node.

---

## 5. Motion

Only `opacity`, `transform` and `stroke-dashoffset` animate. Nothing animates `letter-spacing`,
`width`, `height`, `top`, `left`, `box-shadow`, `filter` or `backdrop-filter`.

| Moment | Motion | Duration, easing |
|---|---|---|
| Title boot | wordmark fades and rises 8u; crest hairline fades in at +500 ms; wake draws | 700 ms out; wake 1.8 s out |
| Title ready | veil lifts (existing 2.4 s); tagline, then menu items in a 60 ms stagger, each rising 6u | 280 ms out each |
| Menu highlight | diamond slides in 6u and fades; label to full ink; underline grows from the left | 200 ms out |
| Press (menu item) | diamond nudges 2u right, label to 0.85 | 80 ms, back in 120 ms |
| Press (framed control) | `translateY(1px)`, fill flashes `rgb(ink / .12)` | 80 ms |
| Hover (framed control) | frame `--hair` to `--hair-2` | 120 ms |
| Title leaving | lockup fades | 200 ms in |
| Pause open | scrim fades; column slides in 8u from the left; items stagger 30 ms | 160 ms / 220 ms out |
| Pause close | everything fades | 120 ms in |
| Panel or tab change | new content fades and rises 4u (CSS animation on insert; no JS) | 180 ms out |
| Confirm open | question and buttons fade and rise 4u; Confirm arms at 450 ms | 180 ms out |
| Prompt | in: fade and rise 4hu; out: fade | 140 ms out / 100 ms in |
| Toast | in: fade and drop 4hu; out: fade | 240 ms / 300 ms |
| Region card | band fades; title `scaleX(1.06)` to 1 with fade (replaces the letter-spacing animation); rules grow outward from the title at +200 ms; subtitle fades at +300 ms | 1.2 s out; rules 600 ms |
| Beacon diamond lights | one pulse: scale 1 to 1.5 to 1 with the glow | 1.2 s |
| HUD arrival after Begin | fade | 600 ms, 400 ms delay |
| Chart open | surround fades; sheet settles | 250 ms / 350 ms |

Reduced motion (`#ui[data-reduced]`, the only switch; the system preference is already folded
into it): every transform in the table is removed (elements appear in place), all fades are
150 ms or less, no stagger delays, the wake line is already drawn, the loading segment and the
status breathing are static, no diamond pulse, no gauge pulse, no sheet settle; the vista orbit
stays stopped (existing). `motion.css` carries these overrides and is imported last.

`#title.no-veil` (set by `ctx.debug.ui.title()`) disables all title animations so captures are
of the settled frame.

---

## 6. Viewports and zoom

Browser zoom changes the CSS viewport, so the cases reduce to a range of CSS sizes:

| Window | Zoom | CSS viewport | `--fit` |
|---|---|---|---|
| 1280x720 | 100 % | 1280x720 | 0.85 |
| 1280x720 | 125 % | 1024x576 | 0.85, compact |
| 1280x720 | 150 % | 853x480 | 0.85, compact |
| 1600x900 | 100 % | 1600x900 | 1.00 (reference) |
| 1920x1080 | 100 % | 1920x1080 | 1.20 |
| 1920x1080 | 125 % | 1536x864 | 0.96 |
| 1920x1080 | 150 % | 1280x720 | 0.85 |
| 2560x1440 | 100 % | 2560x1440 | 1.40 |
| 2560x1440 | 125 % | 2048x1152 | 1.28 |
| 2560x1440 | 150 % | 1707x960 | 1.07 |

- `fitScale(w, h) = clamp(0.85, min(w / 1600, h / 900), 1.4)`. Written to `--fit` on resize.
  `isCompact(w, h) = h < 620 || w < 1100` toggles `data-compact`.
- Physical size never shrinks when the player zooms in (fit x zoom is 1.2, 1.2, 1.275 on a
  1080p screen). Players who want a larger HUD use HUD size; say so nowhere, it just works.
- Compact rules: wordmark `min(52vw, 620u)` at 12 vh; menu rows 40u; foot note hidden below
  520 px of height; pause columns 200u and the rest; `--gx` 32u; tab labels may wrap to two
  lines but the strip never scrolls; minimap 148hu; prompt 96hu above the bottom margin instead
  of 132hu; card title at its 26u floor.
- Hairlines are borders (they snap to whole device pixels at 125 % and 150 %); do not draw rules
  as 1 px-tall boxes. SVG strokes that must stay hairline use `vector-effect: non-scaling-stroke`.
- Pass at every row of the table: nothing clipped or overlapping; no scrollbars; no text under
  11 CSS px; the title lockup, the pause column and the whole settings tab fit without scrolling;
  HUD elements keep their margins and do not touch each other; hairlines are even in weight.

---

## 7. Contrast (WCAG 2.1 AA)

Computed (sRGB blend, WCAG relative luminance) against a reference worst case, sand `#e6cfa0`.
That is deliberately brighter than the brightest sand sampled in `ui-noon-prompt` (`#d0ba9b`),
so the rules hold with margin. Shade is `rgb(14 10 7)` at the given alpha over the reference:

| Foreground | 0.40 | 0.50 | 0.56 | 0.58 | 0.62 | 0.66 | 0.72 | 0.80 | 0.88 |
|---|---|---|---|---|---|---|---|---|---|
| `--ink` | 3.22 | 4.26 | 5.10 | 5.41 | 6.12 | 6.94 | 8.37 | 10.66 | 13.22 |
| `--ink-2` (0.82) | 2.70 | 3.45 | 4.03 | 4.25 | 4.74 | 5.30 | 6.25 | 7.73 | 9.32 |
| `--ink-3` (0.66) | 2.28 | 2.81 | 3.21 | 3.37 | 3.70 | 4.06 | 4.69 | 5.61 | 6.54 |
| `--teal` | 2.17 | 2.87 | 3.43 | 3.65 | 4.12 | 4.67 | 5.63 | 7.18 | 8.90 |
| `--ember` | 1.19 | 1.58 | 1.89 | 2.01 | 2.27 | 2.57 | 3.10 | 3.95 | 4.90 |
| `--ember-text` | 1.72 | 2.28 | 2.73 | 2.90 | 3.27 | 3.71 | 4.47 | 5.70 | 7.07 |

Without any shade, ink is 1.27:1 on the reference sand, 1.57:1 on the sampled noon sand,
3.44:1 on the title's horizon haze (`#847a85`), 3.90:1 on day sky (`#5376a6`) and 13.9:1 on
night sky (`#111c40`).

Rules that follow (each is asserted in `tests/ui-polish.test.js`):

- Text under 24 px in full ink needs shade >= 0.56. Ribbons are 0.58; the noon card band 0.56.
- `--ink-2` needs >= 0.62 (title left shade 0.66, pause 0.8+). `--ink-3` needs >= 0.72 (pause only).
- Teal text needs >= 0.66 (pause column only; on the HUD teal is graphics, which need 3:1, met
  from 0.56).
- Ember is never text. `--ember-text` needs >= 0.8 (the Confirm button's own fill; the Progress tab).
- Large text (card title, wordmark) needs 3:1: shade >= 0.40 on sand, none on sky.
- HUD text that sits on the lens bands only (tally, units, distance labels) relies on the
  contact edge: every glyph is surrounded by at least 1 px of shade at 0.95, so the glyph-to-
  surround contrast is above 10:1 on any scene. The bands reduce glare; they are not the proof.
- Focus indicator: the two-tone ring gives at least 3:1 against both light and dark surroundings.
- Nothing is told by colour alone: lit = filled, open panel = hollow diamond, toggle = word,
  low vigor = dashes, destructive = position and frame as well as colour.

---

## 8. Captures and pass/fail

Harness facts: one page, 1600x900, High; views run in file order; settings persist between
views. Every `lui-*` view's `js` must start with `ctx.debug.ui.polish.reset()` (restores
`reducedMotion` to `system`, modality to pointer, tab to Picture, clears forced HUD classes).
Capture two or three views per run; never two runs at once.

### 8.1 Existing views (before = `integration/shots/<name>.png`, after = the same name here)

| View | Pass when |
|---|---|
| `ui-title` | Lockup on one left line; right two-thirds free of interface; word reads SANDWAKE, sand takes N-D-W only; no oval or smear anywhere; first menu item shows the diamond; beam and planet untouched. |
| `ui-confirm` | Question and both buttons on the menu's left line; one frame style; one highlight (Cancel, with diamond); no underline; Confirm label readable; scene and wordmark visibly dimmer than in `ui-title`. |
| `ui-begin` | First frame of play: bezel is shaded metal; tally and compass crisp at 300 % zoom; no band visible at top or bottom. |
| `ui-foot-prompt` | Prompt and toast on ribbons with two hairlines and soft ends; no oval; key cap has a lit top edge and a lip; stamina ring is small and fine; text edges crisp. |
| `ui-noon-prompt` | Card title, subtitle, toast and prompt all readable at a glance over noon sand; the card's shade has no visible end or edge; both side rules visible. |
| `ui-region-card` | Card band reads as a dip in exposure, not a bar; idle HUD still readable. |
| `ui-riding`, `ui-riding-low` | Arc is a clean line without an outline look; numerals have no stroke. (State is unreliable in these two; see `lui-ride-*`.) |
| `ui-pause` | One left column on the title's grid line; heading, context line, menu, legend; the paused world recognisable on the right; cursor diamond on Resume. |
| `ui-settings` | Tab strip with Picture active; exactly one highlight in the Quality control; no scroll fade; open panel marked by a hollow diamond in the left menu; headings share a baseline. |
| `ui-credits` | Heading "Credits"; the acknowledgement line present, exact and set off by a hairline. |
| `map-full-high` | Sheet on a lit surface with visible grain at 300 % zoom; hints on a ribbon with HUD-style key caps; close control top right. |
| `map-zoom-label` | Hint ribbon does not hide chart lettering it overlaps more than the old pill did; key caps match `ui-foot-prompt`. |

### 8.2 New views (`tools/views/look-ui.json`)

All use the `ui-title`, `ui-pause` or `ui-foot-prompt` position and time unless noted; the `js`
is the existing view's `js` plus the listed step.

| View | Setup | Pass when |
|---|---|---|
| `lui-title-keys` | title; dispatch one `ArrowDown` keydown on `window` after 600 ms | Diamond on the second item; legend visible under the menu; first item back to rest colour. |
| `lui-title-bright` | title; `ctx.debug.ui.vista(t)` with the orbit time that puts sunlit sand behind the menu (find it once, record it in the notes) | Every menu label and the foot note still readable; left shade has no visible edge. |
| `lui-title-loading` | title; `ctx.debug.ui.polish.loading(true)` | Wordmark, status label and its hairline only; no dead-looking menu. |
| `lui-title-reduced` | `ctx.settings.set('reducedMotion', 'on')`; title | Identical to `ui-title` (wake drawn, nothing mid-animation). |
| `lui-pause-keys` | pause; two `ArrowDown` | Diamond on Settings; legend bottom left shows Esc and arrows. |
| `lui-settings-sound` | pause('settings'); `ctx.debug.ui.polish.tab('Sound')`; one `ArrowDown` | Sound tab active; five rows, all visible; focused slider has the large thumb and ring, its label in full ink with the row diamond; music row aligned to the control column. |
| `lui-settings-interface` | tab('Interface') | Toggle is rectangular with a diamond thumb and the word On; no pill; segmented control is one frame. |
| `lui-settings-progress` | tab('Progress'); click Reset progress after 400 ms | Confirm component identical in style to `ui-confirm`; ember label readable. |
| `lui-hud-noon-down` | x 60, z -140, time 0.5, pitch 0.5 (frame filled with sunlit sand); prompt, toast and tally as in `ui-foot-prompt` | Worst case: prompt, toast, tally and compass all readable; lens bands not visible as bands. |
| `lui-hud-night` | x -1350, z -1350, time 0.0; prompt and toast emitted (which also wakes the HUD) | Ribbons nearly invisible as shapes; text bright and crisp; bezel dim, not glowing. |
| `lui-hud-idle-night` | as above, no prompt, `settle` 7 | Idle state: tally and compass readable (0.6), minimap solid (0.85). |
| `lui-card-beacon` | `ui-noon-prompt` plus `document.getElementById('hud-card').classList.add('beacon')` | Subtitle in ink with a teal diamond before it, readable on the band at noon; no teal type. |
| `lui-ride-surge` | `ui-riding` `js`, then after 800 ms force on `#hud-gauge`: classes `on surge`, `.speed` text `34` | Teal arc with glow, numeral 34 thin and unstroked, readable over sand; arc frames the rider without covering the figure. |
| `lui-ride-low` | same, classes `on low`, text `22`, `.fill` `stroke-dashoffset` 80 | Ember fill, dashed track, clearly "low" in a greyscale copy of the capture. |
| `lui-map-zoomed` | `map-zoom-label` `js` (hint ribbon over busy chart detail) | Hint labels and key caps readable over the chart; the ribbon has two hairlines and no rounded box; close control present top right. |

`hud.js` caches what it last wrote, so classes and text forced from a view stay until the
simulation changes the underlying value; if a forced state does not hold, say so in the notes
rather than tune the view until it lies.

### 8.3 Sizes and zoom

Needs the harness to resize (section 9, request 1). With it, add `lui-title-720`, `lui-title-480`
(853x480), `lui-title-1440`, `lui-settings-480`, `lui-pause-1440`, `lui-hud-480`, `lui-hud-1440`
and judge them with the section 6 pass list. Without it, run the dev server, set the window and
zoom by hand for the ten rows of the table, and record one line per row in
`docs/notes/look-ui.md` (pass, or what broke). The pure parts (`fitScale`, `isCompact`) are
covered by tests for all ten rows either way.

### 8.4 Frame time

In `ui-riding` state with a prompt and a toast showing, read the debug overlay's fps for 30 s
with `data-polish` present and 30 s with it removed, on Low and on Medium. Pass: Low is not
slower with polish; Medium is within 10 %. Record the four numbers in the notes.

---

## 9. Needed from outside, with fallbacks

1. **`tools/shots.mjs`: optional `viewport: [w, h]` and `dpr` per view** (set before the view,
   restore 1600x900 after). Fallback: the manual pass in 8.3.
2. **`hud.js` compass sharpness**: `sizeCompass()` should size its backing store by
   `cw * dpr * hudScale * fit` (read `--fit` from `<html>`). Fallback: the compass wrapper keeps
   `transform: scale(...)` but the fit part is capped at 1.25, so the strip is at worst 1.25x
   upscaled on a 2560x1440 screen at 100 % (and the user's HUD size still multiplies, as today).
3. **`hud.js` compass ink**: north letter in `#eb9a72` rather than `#d8744a`, letters 15 / 12 px.
   Fallback: none needed; current values are legible on sky, weak on sand.
4. **`hud.js` riding state in captures**: a debug hook to hold vigor and speed. Fallback: the
   forced DOM state in `lui-ride-*`.
5. **Auto quality display**: when Auto is chosen, the settings engineer may add
   `<span class="hint">running High</span>` after the control; `menus.css` styles `.field .hint`
   (label type, `--ink-3`). Fallback: nothing is shown.
6. **Paused rendering**: if the engine keeps redrawing the canvas while paused, the pause blur is
   recomputed every frame. Verify; if so, cap the blur at 8 px on High as well.
7. **`index.html`**: nothing required. The wordmark swap, legend and tab strip are built at
   runtime. If the integrator later wants the new wordmark in the static HTML (so it shows
   before JS loads), `wordmarkSvg()` returns the exact markup to paste.

---

## 10. Traps

- **Backdrop root.** `backdrop-filter` only sees what is inside its nearest ancestor that has
  opacity under 1, a filter, a mask, a clip-path or a blend mode. A blurred plate inside an
  element that is fading in will show no blur until the fade ends, then pop. Keep ribbon
  parents at opacity 1, fade the plate and the text themselves, and put the feather mask on the
  plate, never on a parent. Do not put a filter or mask on `#hud`.
- **Photo mode.** It hides `#hud > *`. Pseudo-elements on `#hud` are not children; hide the lens
  bands explicitly under `#ui[data-photo]`.
- **The harness click.** (800, 450) must stay free of buttons on the title at 1600x900.
- **Node tests.** `polish/index.js` is imported through `menus.js` in a Node environment: no DOM
  access at module scope; pure helpers live in their own files.
- **Captures with animation.** `ctx.debug.ui.title()` must give a settled frame (`.no-veil`
  disables animation). Staggers and entrances otherwise make captures flaky.
- **State leaks between views.** Reduced motion, tab choice, modality and forced HUD classes
  persist across views in one page. Reset at the start of every `lui-*` view.
- **`:has()`** only on anchors that change rarely (`#fade.on`, `.confirm`, `input:checked`).
  Never on anything under the per-frame HUD text.
- **Pseudo-elements on inputs** are not reliable everywhere; draw toggle thumbs with
  backgrounds. Range inputs need both the `-webkit-` and `-moz-` rules.
- **Half-pixel text.** `translateX(-50%)` on an odd width blurs type at 100 % zoom. Centre with
  auto margins or flex.
- **`transform: scale` on bitmaps.** It blurs canvases. Size the minimap slot instead (it
  re-measures); only the compass keeps a scale, capped.
- **No letter-spacing, size or shadow animation.** They cost layout or paint every frame.
- **No radial pools, no halos over 4 px, no pills, no boxes with gaps.** If legibility fails,
  raise a ribbon's alpha; do not add a blob.
- **Teal and ember discipline.** Teal only for live things; ember never as text.
- **Wordmark legibility.** If a fallback serif moves the letters, the dune must still leave S,
  A, K and E whole: position the crest from the measured W, not from a constant. If the grain
  band sparkles or moires at 1280x720, drop the grains and keep the displaced edge.
- **Focus theft.** Nothing in the polish layer may call `focus()` during play; the legend and
  the HUD are `pointer-events: none`; `pointerenter` focusing applies to menu lists only.
- **Screen readers.** The HUD is `aria-hidden` and speaks through `#live`. Decorative additions
  (diamonds, legend caps, wordmark) are `aria-hidden`; tabs use real `tablist` / `tab` /
  `tabpanel` roles with `aria-selected`.
- **Original assets only.** No fonts, images, icon sets or audio. Inline SVG and data-URI SVG
  written in this repository's code are fine; no `url(http...)` anywhere.
- **Do not reformat.** `styles.css` and `map.css` keep their bytes apart from the one deleted
  block; `menus.js` edits are the eleven in 0.3 and nothing else; the graphics-settings code is
  not touched.
- **The Credits line** stays exactly: "Inspired by classic desert science fiction, including
  Frank Herbert's Dune. Sandwake is an original work and is not affiliated with or endorsed by
  the Dune franchise."

---

## 11. Tests (`tests/ui-polish.test.js`, Node, no DOM)

- `contrast.js`: reproduces the table in section 7 to within 0.01; asserts every rule listed
  under it (each token against the minimum shade it is allowed on).
- `fit.js`: the ten rows of section 6 give the listed `--fit` and compact flags.
- `daylight.js`: 0 at t = 0 and 0.95; 1 at 0.5; between 0.4 and 0.6 at 0.27; monotonic from
  0.25 to 0.31.
- `nav.js`: Up and Down never return a value change; menu lists wrap; settings rows clamp; Left
  from a toggle returns to the side menu; tab strip Left and Right wrap.
- `wordmark.js`: the markup has a `viewBox`, the word SANDWAKE once, `textLength`, no `href`,
  no `url(` other than `url(#...)`.
- `ui-menus.test.js`: `CREDITS_HTML` contains the acknowledgement line exactly; existing tests
  unchanged and passing.

`npm test` and `npm run build` pass before every commit; `shots/`, `dist/` and `node_modules/`
are never committed.
