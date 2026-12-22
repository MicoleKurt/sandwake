# Mobile and touch: specification for the device/touch track

Goal: SANDWAKE is fully playable and good on phones and tablets, and plays exactly as it does
now on a PC with keyboard and mouse. This document is the build contract for branch
`device/touch` (base `052cbab`). File, function and event names are the ones in the code at
that commit; where another track is changing a file, the name in their worktree is given too.

Words used below: **kbm** = keyboard and mouse; **touch mode** = the game is being driven by
fingers (on-screen controls shown, no pointer lock); **safe box** = the viewport minus the
safe-area insets (notch, home indicator); **px** = CSS pixels unless "device px" is said.

---

## 0. Ownership, files and the three rules

### 0.1 Files of this track

| File | New | What it holds |
|---|---|---|
| `src/core/device.js` | new | Device profile, GPU capability probe, forced-fallback flags, mobile quality numbers (pure functions plus one singleton) |
| `src/core/input.js` | edit | Same public API, plus input mode, virtual keys, analog stick, touch look, virtual lock; creates the touch runtime |
| `src/touch/index.js` | new | `createTouchRuntime(ctx, input)`: composes the modules below; `update(dt, t)`, `dispose()` |
| `src/touch/layout.js` | new | Pure geometry: `layoutControls(w, h, safe, screen)` |
| `src/touch/stick.js` | new | Pure maths: `stickVector`, `lookDelta`, `pinchToWheel` |
| `src/touch/controls.js` | new | DOM for the on-screen controls, pointer handling, visibility by game state |
| `src/touch/icons.js` | new | Inline SVG path data for the button glyphs (original shapes, drawn in code) |
| `src/touch/prompts.js` | new | Touch wording for prompts and hints; `touchPrompt(p)` |
| `src/touch/mapGestures.js` | new | Drag to pan and pinch to zoom on the chart, plus its touch chrome |
| `src/touch/platform.js` | new | Fullscreen, orientation, wake lock, visibility pause, sound resume, gesture lockdown, history guard, lost-context handling |
| `src/touch/touch.css` | new | Styles for elements this track creates (`#touch`, `#touch-map`, `#touch-rotate`) only |
| `src/ui/mobile.css` | new | Responsive overrides of existing interface elements only; loaded last |
| `index.html` | edit | Viewport meta and mobile head tags only (section 4.1) |
| `src/main.js` | edit | One line: `import './ui/mobile.css';` as the last import (section 0.3) |
| `tools/mobile.mjs`, `tools/views/mobile.json` | new | Test harness and review views (section 8) |
| `package.json` | edit | One script line: `"mobile": "node tools/mobile.mjs"` |
| `tests/device-*.test.js`, `tests/touch-*.test.js`, `tests/input-virtual.test.js` | new | Unit tests of the pure parts (section 8.7) |
| `docs/notes/device-touch.md` | new | Notes: what was built, every hook with file, line range and exact lines, measurements, what waits for integration |

### 0.2 Three rules that shape every decision

1. **PC must not change.** Every new behaviour is behind `input.mode === 'touch'` or
   `device.mobile`. On a PC without a touch gesture neither is ever true. The existing
   `npm run playtest` must pass unchanged after every change to `src/core/input.js`.
2. **No edits to other tracks' files unless there is no other way.** The design below reaches
   every keyboard and mouse action through `ctx.input`, the public system APIs
   (`ctx.systems.menus.pause()`, `ctx.systems.map.open()` / `.close()` / `.isOpen`), events
   and `ctx.settings`. Two small hooks are needed (section 6.5); everything else that needs
   another owner's file is in section 11 with the exact patch.
3. **A thing that exists in code but does not work on screen is not done.** Every control and
   every layout rule has a check in `tools/mobile.mjs` (section 8) and a capture to look at.

### 0.3 How the touch code is wired in (no change to the system order)

`createInputSystem(ctx)` is the first system created in `boot()` and the first updated each
frame (`SYSTEM_ORDER[0] === 'input'`). It owns the touch runtime:

- `createInputSystem(ctx)` sets `ctx.device = device` (the singleton from `core/device.js`),
  calls `device.probe(ctx.renderer)` and, when `device.touch` is true or `?touch=1` is given,
  creates `createTouchRuntime(ctx, api)`. On a PC with no touch screen the runtime is never
  created and no DOM is added.
- `input.update(dt, t)` calls `touch.update(dt, t)` first, then does its own work. So touch
  state is folded into `ctx.input` before any other system reads it, and `SYSTEM_ORDER` and
  the registration block in `main.js` stay as they are.
- `main.js` gets one line, placed after `import { startWithLoader } from './ui/loading.js';`:
  `import './ui/mobile.css'; // device: keep this the last stylesheet import`.
- Code that runs before `ctx` exists (`createQuality`, `createEngine`, the loading screen)
  imports `device` from `src/core/device.js` directly.

`src/core/device.js` and `src/touch/*.js` must import cleanly in Node (the Vitest environment
is `node`): no `window`, `document` or `navigator` access at module scope without a
`typeof` guard.

---

## 1. Device profile: `src/core/device.js`

### 1.1 Exports

```js
export function classifyDevice(env)          // pure; env = plain data, see 1.2
export function pixelRatioFor(w, h, scale, profile)   // pure; section 6.2
export function tuneForDevice(values, profile = device)  // pure apart from mutating `values`; 6.3
export const MOBILE_QUALITY                  // the table of section 6.3
export const PIXEL_BUDGET                    // the table of section 6.2
export function parseFlags(search)           // pure; URL flags of 1.5
export const device                          // the singleton profile (1.3), built once at import
```

### 1.2 Detection (`classifyDevice(env)`)

`env` is gathered once at import: `{ ua, platform, maxTouchPoints, coarse, hoverNone,
anyFine, dpr, screenW, screenH, innerW, innerH, cores, memoryGB, standalone, flags }`, where
`coarse = matchMedia('(pointer: coarse)').matches`, `hoverNone = matchMedia('(hover: none)').matches`,
`anyFine = matchMedia('(any-pointer: fine)').matches`, `memoryGB = navigator.deviceMemory ?? null`
(Chrome only, clamped by the browser to 0.25..8), `cores = navigator.hardwareConcurrency || 4`,
`standalone = matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true`.

| Field | Rule |
|---|---|
| `touch` | `maxTouchPoints > 0` |
| `touchFirst` | `touch && coarse` (the primary pointer is a finger). A Windows laptop with a touch screen is `touch` but not `touchFirst` |
| `os` | `'ios'` if `/iPhone|iPod/` in `ua`; `'ipados'` if `/iPad/` in `ua` or (`/Macintosh/` in `ua` and `maxTouchPoints > 1`); `'android'` if `/Android/`; else `'windows'`, `'mac'`, `'linux'`, `'other'` |
| `browser` | `'samsung'` (`SamsungBrowser`), `'firefox'` (`Firefox` or `FxiOS`), `'chrome'` (`Chrome` or `CriOS`), `'safari'` (Safari without the others), `'other'` |
| `mobile` | `touchFirst && (os is 'ios', 'ipados' or 'android')`. This alone switches on the mobile quality profile |
| `screen` | With `short = min(screenW, screenH)` in px: `'phone'` if `mobile && short < 600`; `'tablet'` if `mobile && short >= 600`; else `'desktop'` |
| `tier` | `'low'`, `'mid'` or `'high'`, see 1.4 |
| `standalone` | as gathered |

The loading screen's own test (`touchOnly()` in `src/ui/loading.js`) stays as it is until the
integration item in section 11 replaces it.

### 1.3 The `device` object (also `ctx.device`)

```js
device = {
  touch, touchFirst, mobile, os, browser, screen, tier, standalone,
  dpr,                         // window.devicePixelRatio at import
  cores, memoryGB,             // memoryGB null when the browser does not say
  gpu: { name, family, model },// filled by probe(); family: 'adreno'|'mali'|'powervr'|'apple'|'intel'|'nvidia'|'amd'|'software'|'other'
  caps: { ... },               // filled by probe(); section 7.1
  force: Set<string>,          // forced-fallback flags from ?caps= (section 7.3)
  viewport: { w, h, orient },  // live: orient 'landscape' | 'portrait'; updated on resize
  safe: { top, right, bottom, left },   // live safe-area insets in px (1.6)
  autoStartRung,               // number: where Auto should start on this device (6.4)
  pixelRatioFor(w, h, scale),  // bound to this profile (6.2)
  workers(kind),               // worker budget: kind 'terrain' | 'map' (7.2 row 12)
  probe(renderer),             // reads the GL context once; idempotent
  onChange(fn) -> off,         // called after viewport, orient or safe changed (resize, rotation)
}
```

`device` also writes three attributes on `<html>` at import and keeps them current, so CSS can
use them from the first paint of the bundle:

| Attribute | Values | When written |
|---|---|---|
| `data-device` | `phone` `tablet` `desktop` | once at import |
| `data-mobile` | `1` (absent on desktop) | once at import |
| `data-orient` | `landscape` `portrait` | import, then on `resize` and `orientationchange` (one write per change) |

The attribute `data-input` is **not** used: the interface track writes `data-input="keys|pointer"`
on `<html>` (their `src/ui/polish/index.js`). Touch mode has its own attribute, `data-touch="1"`,
written by `input.js` when the mode changes (2.1).

### 1.4 Performance tier (a starting guess only; Auto corrects it by measurement)

Evaluated in `probe()` once the GPU name is known (`WEBGL_debug_renderer_info`, else
`gl.getParameter(gl.RENDERER)`; in the merged build read `frameTiming.gpuName` from
`core/quality.js` instead of asking twice).

| Tier | Rule (first match wins) |
|---|---|
| `low` | software renderer (`swiftshader`, `llvmpipe`); or `memoryGB !== null && memoryGB <= 2`; or `cores <= 4` on Android; or GPU `powervr`; or Adreno model < 610; or Mali `T`-series, `G31`, `G51`, `G52`, `G57`, `G71`, `G72` |
| `high` | Adreno model >= 730; or Mali `G710`, `G715`, `G720`, `G615`, `Immortalis`; or `os` is `'ipados'` with `cores >= 8` |
| `mid` | everything else, including every iPhone (Safari reports only "Apple GPU") |

`?device=phone-low|phone-mid|phone-high|tablet-mid|tablet-high|desktop` overrides `screen`,
`tier` and `mobile` for testing on this PC.

### 1.5 URL flags (all read once by `parseFlags(location.search)`)

| Flag | Effect |
|---|---|
| `?touch=1` | Force touch mode on any device; the controls then also answer to the mouse (pointer type `mouse`), so they can be tried on this PC |
| `?touch=0` | Never enter touch mode |
| `?device=<class>` | Override the class and tier (1.4) |
| `?safe=t,r,b,l` | Pretend safe-area insets in px, e.g. `?safe=0,47,21,47` (1.6) |
| `?caps=a,b,c` | Force renderer fallbacks (7.3) |

With `?debug=1` the same are reachable at run time as `ctx.debug.device` (`{ profile: device,
report(), force(flag, on) }`) and `ctx.debug.touch` (`{ force(on), layout(), state() }`, 2.9).

### 1.6 Safe-area insets

`mobile.css` declares on `:root`: `--sa-t: env(safe-area-inset-top, 0px)` and the same for
`--sa-r`, `--sa-b`, `--sa-l`. Everything positions with these four variables, never with
`env()` directly. `device.safe` reads them through one hidden probe element
(`padding: var(--sa-t) var(--sa-r) var(--sa-b) var(--sa-l)`, read with `getComputedStyle` on
`resize` only). `?safe=` writes the four variables as inline styles on `<html>`, which
overrides the stylesheet, so notch layouts can be captured in desktop Chrome.

---

## 2. Touch controls

### 2.1 `src/core/input.js`: what changes

The `Input` typedef keeps every member it has (`down`, `pressed`, `released`, `held`, `look`,
`move`, `locked`, `requestLock`, `exitLock`, `update`, `dispose`). Additions:

| Member | Meaning |
|---|---|
| `mode` | `'kbm'` or `'touch'` (read-only). Emits `input:mode { mode }` on `ctx.events` and sets or removes `data-touch="1"` on `<html>` when it changes |
| `virtual.press(code)` / `virtual.release(code)` | Same as a real key going down or up: goes through the existing `press()` / `release()`, so `down`, `pressed`, `released` and `held` all see it (the horn ring in `hud.js` reads `input.held('KeyF')`) |
| `virtual.tap(code)` | `press(code)` now, `release(code)` at the start of the second `update()` after it, so `pressed(code)` is true for exactly one frame |
| `virtual.setStick(x, y, active)` | Analog move vector, each axis -1..1, length <= 1 |
| `virtual.addLook(dx, dy)` | Adds to the look accumulators (`accDx`, `accDy`) in mouse-pixel units |
| `virtual.releaseAll()` | Releases every virtual key, zeroes the stick |

Rules inside `input.js`:

- **Move.** In `update()`: the keyboard vector is computed as now from the real keys; the stick
  vector is added; the sum is clamped to length 1. `player.js` (`input.move.x/y`) and
  `wormSystem.js` (`cmd.steer = -input.move.x; cmd.throttle = input.move.y`) already use the
  values as analog, so walking speed and steering become proportional with no change there.
  (v2-play: on foot the stick picks a pace. Below 0.58 of its reach it walks, 0.6 to 1.85 m/s; above, it jogs, 2.7 to
  4.1; once jogging it falls back to a walk below 0.52. Speeds between are skipped: nobody holds a pace there.)
- **Axis keys.** `tutorial.js` reads `input.down('KeyA'|'KeyD')` for "steered" and
  `input.down('KeyW'|'KeyS')` for "throttled". `down(code)` therefore also answers true for
  `KeyD` when stick x > 0.3, `KeyA` when x < -0.3, `KeyW` when y > 0.3, `KeyS` when y < -0.3.
  These four are reported by `down()` only (not `pressed`, `released`, `held`) and are not
  added to the keyboard vector, so nothing is counted twice.
- **Which mode.** Capture-phase listeners on `window` remember the last trusted gesture:
  `pointerdown` stores `e.pointerType`, `keydown` stores `'key'` (events with
  `e.isTrusted === false` are ignored). `requestLock()` decides the mode at that moment:
  touch if the last gesture was `'touch'`, or `'pen'` on a `touchFirst` device, or no gesture
  yet and `device.touchFirst` (scripted starts), or `?touch=1`; otherwise kbm. `?touch=0`
  forces kbm. So a hybrid device follows whatever the player used to press Begin or Resume.
- **Virtual lock.** In touch mode `requestLock()` sets `api.locked = true` and resolves
  `true` at once without touching the Pointer Lock API; `exitLock()` sets it false. In kbm
  mode both behave exactly as now. This is what lets `resumeGame()` in `game/flow.js` (which
  awaits the lock) and `createChartModes().close()` in `ui/map.js` work with no change.
- **The pointer-lock shim.** `menus.js` `lockPointer()` calls `canvas.requestPointerLock()`
  itself and treats "not a function" as success. At creation `input.js` installs an own
  accessor on the canvas element:
  `Object.defineProperty(canvas, 'requestPointerLock', { configurable: true, get: () => (api.mode === 'touch' ? undefined : nativeLock) })`
  with `nativeLock = canvas.requestPointerLock?.bind(canvas)` captured first. In kbm mode the
  page gets the native method as before; in touch mode `lockPointer()` resolves `true` and
  the "Click to resume" note never shows. `dispose()` deletes the own property. (The clean
  one-line alternative inside `menus.js` is in section 11.)
- **Mouse in touch mode.** `onMouseMove` returns early when `mode === 'touch'` (browsers send
  compatibility mouse events after a tap; they must not turn the camera).
- **Context menu.** `onContextMenu` already prevents it while `api.locked`; in touch mode it
  also prevents it whenever the target is not an `input` or `textarea` (long-press menu).
- **Blur.** `onBlur` also calls `virtual.releaseAll()` and tells the touch runtime to drop
  every active pointer.
- **Side effects of `requestLock()` in touch mode** (it is always called inside the tap on
  Begin, Continue or Resume, or just after it): `platform.enterPlay()` (section 3) asks for
  fullscreen, the landscape lock and the wake lock, and pushes the history guard.

A pure helper `createKeyState()` (press, release, tap, update, the two edge sets) is exported
from `input.js` so the frame-edge semantics can be unit tested without a DOM.

### 2.2 Screen zones and multi-touch rules (landscape)

`w`, `h` are the viewport; the safe box is `[sl, w - sr] x [st, h - sb]` with
`sl = device.safe.left` and so on. `u` is the size unit: 1 on phones, 1.15 on tablets.

- **Buttons** are DOM elements in `#touch`. A pointer that goes down on a button belongs to
  that button until it lifts or is cancelled (`setPointerCapture`); it never moves the stick
  or the camera, wherever it slides.
- **Stick zone**: `x < 0.42 w` and `y > 0.30 h`, not on a button. The first pointer down here
  becomes the move pointer. A second one here is ignored.
- **Look zone**: everywhere else not on a button (the whole right side, and the top-left
  strip). The first pointer down here becomes the look pointer. While one is active a second
  one in the zone is ignored; when the first lifts the next new touch takes over.
- Stick and look pointers are listened for on the WebGL canvas (`ctx.renderer.domElement`),
  which already receives everything that does not hit a control because `#ui` has
  `pointer-events: none`. Pointer Events are used throughout (`pointerdown`, `pointermove`,
  `pointerup`, `pointercancel`), with `touch-action: none` on the canvas and on `#touch`.
- Up to five pointers at once are supported: move + look + two buttons is the normal maximum
  (walk, turn, hold Surge, tap Breach).
- `pointercancel`, `blur`, a mode change away from play, the page being hidden and an
  orientation change all release every pointer and every virtual key.
- A tap in the look zone does nothing (no action can fire by accident).

### 2.3 The move stick

Floating origin, fixed throw.

| Quantity | Value |
|---|---|
| Throw radius `R` | `56u` px |
| Knob diameter | `52u` px |
| Rest position (ghost ring at 35 % opacity) | centre `(sl + 28 + R, h - sb - 24 - R)` |
| Origin on touch | the touch point, clamped so the ring stays in the safe box and inside the zone |
| Dead zone | 0.14 of `R`, radial |
| Full deflection | at 0.80 of `R` |
| Sprint (on foot only) | on when the finger is at >= 1.40 `R` from the origin, off again below 1.15 `R`; the knob stays clamped at `R` |

`stickVector(dx, dy, R)` returns `{ x, y, m, sprint }`: `m = hypot(dx, dy) / R` (not clamped),
`out = clamp((min(m, 1) - 0.14) / (0.80 - 0.14), 0, 1)`, direction unit vector times `out`,
screen up = `+y` (forward). On foot the vector is used linearly. While riding the x axis is
shaped `x' = sign(x) * |x|^1.5` (finer steering near the centre; full lock unchanged) and y is
linear, so pushing up speeds the Waker and pulling down slows it, as W and S do.

Sprint sets `virtual.press('ShiftLeft')` / `release`. A thin outer arc at 1.40 `R` appears
once `m > 1`, and the knob turns ember (`--ember`) while sprint is on, so the player sees why
stamina is draining. Riding ignores the sprint ring (Surge is a button).

### 2.4 Look by dragging

`lookDelta(dx, dy, dtMs, k)` converts a finger movement to mouse-pixel units, which
`camera.js` multiplies by `SENSITIVITY` (0.0022 rad per pixel) times the `mouseSensitivity`
setting and by `invertY`, exactly as for a mouse:

- Base gain: horizontal `1.73 * k`, vertical `1.30 * k` (0.0038 and 0.0029 rad per px at
  sensitivity 1: a full-width drag on an 844 px phone turns about 185 degrees). `k` is 1 on
  phones and 0.85 on tablets (bigger hands-to-screen travel).
- Acceleration: gain is multiplied by `1 + 0.6 * clamp((speed - 300) / 900, 0, 1)` with
  `speed` in px per second, so slow drags are precise and a flick turns up to 1.6 times
  further.
- Slop: the first 3 px of a drag are swallowed, then tracking is 1:1 with no smoothing and
  no inertia. The spike guard of `onMouseMove` (400 px) does not apply.
- The one sensitivity slider serves both mouse and touch (`mouseSensitivity`); its label is an
  integration item (section 11).

While riding the same drag orbits the ride camera, which recentres by itself as it does for
the mouse.

### 2.5 Buttons: the full mapping

Anchor `P = (w - sr, h - sb)` (bottom-right of the safe box). Centres are `P + offset * u`.
Diameter is the drawn size; the hit area is the drawn circle plus 6 px, never under 48 px.

| Id | Key it stands for | How | Diameter | Offset from `P` | Shown when |
|---|---|---|---|---|---|
| `jump` | `Space` | tap | `68u` | (-62, -58) | mode `foot` |
| `breach` | `Space` | tap | `68u` | (-62, -58) | mode `riding` (same place as Jump; dim while `state.worm.vigor < 35` or `state.worm.speed < 20`, still pressable) |
| `horn` | `KeyF` | hold | `60u` | (-146, -50) | mode `foot` |
| `surge` | `ShiftLeft` | hold | `60u` | (-146, -50) | mode `riding` |
| `use` | `KeyE` | tap or hold | `60u` | (-70, -142) | mode `foot`: only while a prompt whose `key === 'E'` is up (ids `tether`, `beacon`); mode `riding`: always (dim until the `dismount` prompt is up; a tap while fast still gives the game's own "Slow down to dismount" toast) |
| `roar` | `KeyF` | tap | `52u` | (-154, -130) | mode `riding` |
| `view` | mouse wheel | tap | `48u` | (-36, -214) | mode `riding` or `mounting` |
| `pause` | `Escape` / `KeyP` | tap | 44 | centre `(sl + 34, st + 34)` | any play mode |
| `photo` | `KeyH` | tap | 44 | centre `(sl + 86, st + 34)` | mode `foot` or `riding` |
| `map` | `KeyM` | tap | the minimap itself (96 phone, 148 tablet), or a 48 px button in the same corner when the minimap setting is off | top-right of the safe box, 10 px in | any play mode except `mounting` |

How each acts:

- `jump`, `breach`, `roar`: `input.virtual.tap(code)`.
- `horn`, `surge`: `virtual.press` on pointer down, `virtual.release` on up or cancel.
- `use`: `virtual.press('KeyE')` on down, `release` on up. `ride.js` reads
  `input.pressed('KeyE')` (the tether, the dismount) and `beacons.js` reads
  `input.down('KeyE')` (hold to wake), so one button serves both. Its label follows the active
  E-prompt: "Tether", "Dismount", "Wake".
- `pause`: `ctx.systems.menus.pause()`.
- `map`: `ctx.systems.map.open()`; closing is `ctx.systems.map.close()` (2.7).
- `photo`: there is no public setter for photo mode (`setPhoto` is private to `hud.js`), so
  the button dispatches `new KeyboardEvent('keydown', { code: 'KeyH', key: 'h', bubbles: true })`
  and the matching `keyup` on `window`, which `hud.js` `onKey` handles. In photo mode
  (`ui:photo { on: true }`) every control hides except one 44 px close chip at the top right
  (it fades to 35 % after 2.5 s and stays tappable); the stick and look zones keep working
  invisibly so the shot can be framed. The close chip dispatches `KeyH` again.
- `view`: dispatches `new WheelEvent('wheel', { deltaY: 100, bubbles: true })` on the canvas.
  It reaches both the base camera (listener on the canvas, `ride.zoom`) and the gameplay
  track's camera (listener on `window`, `ride.framing` 0, 1, 2). The button keeps its own
  step counter and sends `deltaY: -100` on the way back, so taps go 1, 2, 1, 0, 1, 2...
- **Minimap on or off** (`Tab` on PC) has no button: it stays the "Minimap" checkbox in
  Settings, which already exists. The `map` control is the minimap itself.
- **Hold feedback on the button**: `horn` fills a ring from `input.held('KeyF') / 1.8`
  (`HORN_TIME` in `game/ride.js`); `use` fills from the `beacon:wake:progress { p }` event.
- Labels: a 10 px uppercase word under each glyph ("Jump", "Horn", "Surge", "Breach", "Roar",
  "View") until `ctx.systems.tutorial.getState().done` is true; glyph only after that. `use`
  always carries its word.
- Feel: a button scales to 0.94 and brightens while pressed (transform and opacity only);
  `navigator.vibrate?.(8)` on press where the browser has it (Android; not iOS).

Controls by state:

| `ctx.state.mode` | Stick | Look | Buttons |
|---|---|---|---|
| `foot` | yes | yes | `jump`, `horn`, `use` (with an E-prompt), `pause`, `photo`, `map` |
| `mounting` | no | yes | `view`, `pause` |
| `riding` | yes (steer, speed) | yes (orbit) | `breach`, `surge`, `roar`, `use` (Dismount), `view`, `pause`, `photo`, `map` |
| `map` | no | no | the chart's own touch chrome (2.7) |
| `paused`, `title` | no | no | none (the menus are ordinary buttons) |

The whole `#touch` layer is hidden while `ui:photo` is on (except the close chip), during the
finale card and whenever `input.mode !== 'touch'`.

### 2.6 How riding steering should feel

- The stick is the Waker's reins: left and right are `cmd.steer` (shaped by the 1.5 power
  curve, so a small lean is a wide arc and full throw is the tightest turn the sim allows),
  up is throttle, down slows. Releasing the stick is the same as releasing all keys.
- Surge is under the right thumb as a hold, so the left thumb keeps steering; the camera
  needs no attention because the ride camera recentres. Breach sits where Jump was, so the
  same thumb position means "leap" on foot and on the Waker.
- Nothing about the sim changes: the same `cmd` fields are fed, only analog instead of -1, 0, 1.

### 2.7 The chart on touch (`src/touch/mapGestures.js`)

`map.js` pans with `mousedown` on its canvas (`.sw-map__canvas`) plus `mousemove` and
`mouseup` on `window`, and zooms with `wheel` on the canvas (it reads `clientX`, `clientY`,
`deltaY`, `deltaMode`, `button`). The touch module turns fingers into exactly those events,
so `map.js` is not edited:

- Pointer events are listened for on `.sw-map` (found once; it is created by
  `createMapSystem`). Every handled `pointerdown` is `preventDefault()`ed, which also stops
  the browser's own compatibility mouse events for that touch.
- **One finger**: on down dispatch `new MouseEvent('mousedown', { button: 0, clientX, clientY, bubbles: true })`
  on the canvas; on move dispatch `mousemove` on `window`; on up dispatch `mouseup` on `window`.
- **Two fingers**: end the drag (`mouseup`), then for each move compute the ratio of the new
  finger distance to the previous one and dispatch
  `new WheelEvent('wheel', { clientX: midX, clientY: midY, deltaY, deltaMode: 0, bubbles: true, cancelable: true })`
  on the canvas with `deltaY = pinchToWheel(ratio) = -100 * ln(ratio) / ln(1.15)` (the inverse
  of `Math.pow(1.15, -deltaY / 100)` in `onWheel`), clamped to +-300 per event as `onWheel`
  clamps to three notches. The chart point between the fingers stays put because `zoomAt`
  keeps the point under `clientX, clientY` fixed. Moving the midpoint while pinching also
  pans: the midpoint's movement is sent as a one-finger drag between wheel events.
- When one of two fingers lifts, a new drag starts at the remaining finger (`mousedown`).
- **Touch chrome** (`#touch-map`, shown while `ctx.systems.map.isOpen`): a 48 px Close button
  at the top right of the safe box (12 px in) calling `ctx.systems.map.close()`; a 48 px
  Centre button at the bottom right calling `input.virtual.tap('KeyC')` (the chart reads
  `inp.pressed('KeyC')`); a hint chip bottom centre, "Drag to move · Pinch to zoom", that
  fades after 3 s. `mobile.css` hides the chart's own key hint (`.sw-map__hint`) in touch mode.
- The Android back gesture and the history guard (3.6) close the chart first.

### 2.8 Wording on touch: prompts, tutorial, hints

No prompt in touch mode may name a key, the mouse, a click or a wheel.

Prompts reach the HUD as `ui:prompt { id, key, text }`. `hud.js` shows `key` as key caps and
also uses it to choose the hold ring (`top.key === 'F'`, `top.key === 'E'`), so `key` must not
change. The touch runtime therefore:

1. subscribes to `ui:prompt` when the input system is created. The input system is the first
   system, and `createEvents().on` appends, so this listener runs before the HUD's;
2. in touch mode replaces `p.text` with `touchPrompt(p).text` for the duration of the emit and
   restores the original in a microtask (`queueMicrotask`), because `hud.js` copies the fields
   when it pushes and some emitters reuse one object (`PROMPT` in `world/beacons.js`). A frozen
   payload is left alone;
3. remembers the active prompts by id (`ui:prompt` / `ui:prompt:clear`) and gives the control
   named by the newest one the class `is-hint` (a slow 1.2 s pulse of the ring);
4. `mobile.css` hides the key caps in touch mode (`#hud-prompt kbd`) and keeps the hold ring.

`touchPrompt` table (`src/touch/prompts.js`), matched on `key` and the original text:

| From `key` / text | Touch text | Control pulsed |
|---|---|---|
| `''` / "Move the mouse — look around" | "Drag on the right — look around" | none (a swipe hint is drawn once across the look zone) |
| `W A S D` / "Walk" | "Left stick — walk" | stick |
| `Shift` / "Sprint" | "Push the stick past its ring — sprint" | stick |
| `''` / "Walk out onto open sand" | unchanged | none |
| `F` / "Hold — sound the horn" | "Hold Horn — sound the horn" | `horn` |
| `F` / "Sounding the horn" (pushed by `hud.js` itself) | unchanged (key caps hidden) | `horn` |
| `''` / "Get close to the ridge behind its head" | unchanged | none |
| `E` / "Throw tether" | "Tap Tether" | `use` |
| `W S` / "Speed" | "Stick up and down — speed" | stick |
| `A D` / "Steer" | "Stick left and right — steer" | stick |
| `Shift` / "Surge" | "Hold Surge" | `surge` |
| `Space` / "Breach" | "Tap Breach" | `breach` |
| `''` / "Follow the diamond on the compass" | unchanged | none |
| `M` / "Map" | "Tap the small map — open the chart" | `map` |
| `S` / "Slow down" | "Pull the stick back — slow down" | stick |
| `E` / "Dismount" | "Tap Dismount" | `use` |
| `E` / "Hold — wake the spire" | "Hold Wake — wake the spire" | `use` |
| `''` / "Climb the plinth and wake the beacon" | unchanged | none |
| any other prompt | text unchanged, key caps hidden | the control for its `key`, if any |

Other key wording and what replaces it in touch mode:

| Where | PC text | Touch |
|---|---|---|
| `#hud-photo-hint` (`hud.js`) | "H — leave photo mode" | hidden by `mobile.css`; the close chip is the hint |
| `.sw-map__hint` (`map.js`) | "M / Esc close, Drag pan, Wheel zoom, C centre on you" | hidden; the chart chrome of 2.7 |
| `.lock-note` (`menus.js`) | "Click to resume" | never shown (the virtual lock always succeeds) |
| Key legends added by the interface track (`.legend`) | arrow and Enter hints | hidden by `mobile.css` in touch mode |
| Settings label (`menus.js` `SETTINGS_LAYOUT`) | "Mouse sensitivity" | integration item: "Look sensitivity" |
| Toasts | none of the toasts in `ride.js`, `tutorial.js`, `beacons.js` name a key | unchanged |

`tutorial.js` needs no change: step 1 completes on 40 degrees of look (`input.look`, fed by
the drag), step 2 on distance walked, step 7 on `down('KeyW'|'KeyS')` then `down('KeyA'|'KeyD')`
(the axis keys of 2.1), the rest on game events.

### 2.9 Debug surface for the harness

With `?debug=1`: `ctx.debug.touch.layout()` returns the live rectangles
`{ stick: { x, y, r }, lookZone: { x, y, w, h }, buttons: { jump: { x, y, r, visible }, ... }, map: {...} }`
in px, so `tools/mobile.mjs` asks the page where to press instead of hard-coding numbers;
`ctx.debug.touch.state()` returns `{ mode, stick: { x, y, sprint }, pointers, held: [...] }`;
`ctx.debug.touch.force(on)` switches touch mode without a gesture.

---

## 3. Starting and running on a phone

### 3.1 Start and resume without pointer lock

Covered by the virtual lock and the shim of 2.1. Paths, all unchanged in their own files:

- Begin / Continue: `menus.js` `begin()` and `continueGame()` call `ctx.input.requestLock()`
  inside the tap, then `startGame(ctx)` after the 600 ms fade.
- Resume: `tryResume()` awaits `lockPointer()` (resolves `true` through the shim), then
  `resumeGame(ctx)`, whose own `requestLock()` resolves `true`.
- The chart: `open()` calls `input.exitLock()`, `close()` calls `input.requestLock()`.
- `menus.js` pauses on `pointerlockchange`; that event never fires in touch mode, so pausing
  comes from the Pause button, the page being hidden, a rotation to portrait and the back
  gesture (below).

### 3.2 Fullscreen and orientation (`platform.enterPlay()`)

Called from `requestLock()` in touch mode. Each step is tried and its failure ignored:

1. Fullscreen, unless `device.standalone` or already fullscreen:
   `(el.requestFullscreen ?? el.webkitRequestFullscreen)?.call(el, { navigationUI: 'hide' })`
   on `document.documentElement`. Works in Chrome on Android and Safari on iPad. iPhone
   Safari has no element fullscreen; there the page simply fills the browser's viewport, and
   the only true fullscreen is "Add to Home Screen" (head tags in 4.1, manifest in section 11).
2. After fullscreen resolves: `screen.orientation?.lock?.('landscape')`. Works on Android in
   fullscreen; not on iOS.
3. Wake lock (3.3).
4. History guard (3.6).

Leaving fullscreen during play (`fullscreenchange` with no `document.fullscreenElement` while
the mode is `foot`, `riding` or `mounting`) calls `ctx.systems.menus.pause()`.

### 3.3 Screen wake lock

`navigator.wakeLock?.request('screen')` in `enterPlay()`; the sentinel is kept. The browser
drops it when the page is hidden, so it is requested again on `visibilitychange` to visible
while the mode is a play mode or `map`. It is released on `game:pause` and when the mode
returns to `title`. Touch mode only.

### 3.4 Sound on the first touch

`audio.js` unlocks on `pointerdown` and `keydown`. For a finger, `pointerdown` is not a
user-activation event (activation comes with `pointerup` / `touchend`), so the context made on
the first touch can stay suspended on iOS and some Android browsers. `platform.js` adds
capture listeners on `window` for `pointerup`, `touchend` and `click`: if
`ctx.systems.audio?.ac` exists, its `state` is not `'running'` and the page is not hidden, call
`ac.resume()`. That also revives sound after a phone call or a trip to another app (state
`'interrupted'` on iOS). The proper two-line change in `audio.js` is in section 11.

### 3.5 Pause when hidden

In touch mode, on `visibilitychange` to hidden, on `pagehide` and on window `blur`: release
all pointers and virtual keys, and if the mode is `foot`, `riding` or `mounting` call
`ctx.systems.menus.pause()`. (`save.js` already saves on both events; `audio.js` already
suspends; the quality controller already treats the gap as a disturbance.) On return the
player sees the pause menu and taps Resume, which is also the gesture that restores sound,
fullscreen and the wake lock. On PC nothing is added: losing pointer lock already pauses.

### 3.6 History guard (the back gesture and the Android back button)

On the first `enterPlay()`: `history.pushState({ sandwake: 1 }, '')`. On `popstate`:

- chart open: `ctx.systems.map.close()`, push the state again;
- play mode: `ctx.systems.menus.pause()`, push the state again;
- paused or title: do nothing (the entry is used up, so the next back leaves the page; the
  game is never a trap).

### 3.7 Lost WebGL context

Phones take the context away when the tab is in the background for a while or memory is
short. Today `loading.js` answers `webglcontextlost` with `fail('lost')`: a failure panel and
a Reload button. Recovery is specified in two phases.

**Phase 1 (this track, no other files):** in `platform.js`, a `webglcontextlost` listener on
the canvas, for `device.mobile` only:

1. `ctx.systems.save?.saveNow?.('pagehide')` if a game is in progress;
2. `sessionStorage.setItem('sandwake.lost', String(Date.now()))`;
3. when the page is visible (now, or at the next `visibilitychange`), and the previous
   automatic reload was more than 30 s ago (`sandwake.lostReload` in `sessionStorage`, to rule
   out a reload loop): `location.reload()`.

After the reload the loading screen runs as usual. On the title, if `sandwake.lost` is set and
`ctx.systems.save.has()` is true, the touch runtime shows a one-line note above the menu,
"Graphics memory was reclaimed while you were away. Continue returns you to your journey.",
and clears the flag. The player loses nothing but the reload time.

**Phase 2 (integration, section 11):** restore in place. three.js rebuilds its GL state on
`webglcontextrestored`, and every `DataTexture` and geometry uploads again from its CPU copy.
What is lost for good is content that exists only on the GPU: the Waker's hide bake
(`bakeHideTextures` in `worm/wormMaterial.js`), the rock bake (`bakeTarget` in
`world/rockMaterial.js`) and the dressing bake (`world/dressing.js`, the half-float target).
With a `render:restored` event and a re-bake in those three owners, the game is back in one or
two seconds; the loading screen then only fails when the context has not returned 4 s after
the page became visible.

`tools/mobile.mjs` exercises both with `WEBGL_lose_context` (section 8.4).

---

## 4. Browser gestures, safe area, orientation

### 4.1 `index.html` head (the only edits there)

Replace the viewport tag and add the tags after it:

```html
<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
<meta name="mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<meta name="apple-mobile-web-app-title" content="Sandwake" />
<meta name="format-detection" content="telephone=no" />
```

Desktop browsers ignore all of these. `viewport-fit=cover` is what makes the safe-area insets
non-zero, so the game can draw under the notch while the controls stay clear of it. The
description meta ("for desktop browsers ... needs a keyboard and a mouse") and the manifest
belong to release preparation (section 11).

### 4.2 Gesture by gesture

| Browser gesture | How it is stopped | Where |
|---|---|---|
| Page scroll, rubber-band | `html, body` already `overflow: hidden` and the layout is `position: fixed`; add `overscroll-behavior: none` on `html, body` | `mobile.css` |
| Pull to refresh | `overscroll-behavior: none` (Chrome, Safari 16+); and non-passive `touchmove` listeners that `preventDefault()` on the canvas and `#touch` | `mobile.css`, `platform.js` |
| Pinch zoom | the viewport tag (Android); `touch-action: none` on the canvas, `#touch`, `.sw-map`; `gesturestart`, `gesturechange` `preventDefault()` on `document` (iOS ignores `user-scalable=no`) | `index.html`, `touch.css`, `platform.js` |
| Double-tap zoom | `touch-action: manipulation` on `html` (menus keep normal taps and vertical panning); `none` on the play surfaces | `mobile.css` |
| Text selection, the magnifier | `user-select: none; -webkit-user-select: none; -webkit-touch-callout: none` on `#app`, `#ui`, `#touch` when `data-mobile` is set; inputs keep selection | `mobile.css` |
| Long-press menu | `contextmenu` prevented in touch mode (2.1); `-webkit-touch-callout: none` | `input.js`, `mobile.css` |
| Tap highlight | `-webkit-tap-highlight-color: transparent` on `html` | `mobile.css` |
| Landscape text inflation (iOS) | `-webkit-text-size-adjust: 100%; text-size-adjust: 100%` on `html` | `mobile.css` |
| Back swipe | cannot be switched off from a page. Reduced by: fullscreen on Android (the system then needs a deliberate swipe); the history guard, so a back gesture pauses instead of leaving; no control within 12 px of the safe box edge and none outside the safe box; non-passive `touchstart` `preventDefault()` on the canvas, which stops the edge swipe in some iOS versions. Installed to the Home Screen there is no back swipe | `platform.js`, `layout.js` |
| System gestures (notification shade, app switcher, Reachability) | cannot be stopped; they hide the page or blur the window, which pauses the game (3.5) | `platform.js` |

Scrolling stays alive where it is wanted: `#pause .panel` (settings, credits) and the loading
screen's failure panels get `touch-action: pan-y; overscroll-behavior: contain`.

### 4.3 Safe area and the notch

Every position in sections 2 and 5 is measured from the safe box. The WebGL canvas, the
title vista, the pause shade, the chart and the loading cover fill the whole screen, under the
notch. Nothing a finger must reach and nothing that must be read is outside the safe box. In
landscape iOS reports the notch inset on both sides; both are honoured, so the layout does
not jump when the phone is turned the other way round.

### 4.4 Orientation: landscape is the play orientation

Tablets (`data-device="tablet"`) play in either orientation: the control anchors are the two
bottom corners and the HUD fits at 820 px wide. The rules below are for phones.

| State when the phone is in portrait | What happens |
|---|---|
| Loading | The loading screen works as it is (one column, 24 px padding plus the insets) |
| Title | Fully usable: portrait title layout (5.2). Under the menu a line reads "Turn your phone sideways to play." with a small turn glyph (an element this track appends to `#title`, styled in `mobile.css`) |
| Settings or Credits opened from the title | Fully usable: one column, the whole dialog scrolls (5.5) |
| Begin, Continue or Resume tapped in portrait | On Android the fullscreen landscape lock turns the screen and play starts. Where the lock is not available (iPhone) the game starts and the portrait guard below pauses it on the next frame |
| Play (`foot`, `riding`, `mounting`) and the phone turns to portrait | The portrait guard calls `ctx.systems.menus.pause()` at once. All pointers and virtual keys are released |
| Paused in portrait | The pause menu is fully usable in its portrait layout. A banner across the top of the safe box (`#touch-rotate`, 56 px, not blocking) reads "Rotate to landscape to play — the game is paused." Resume tapped in portrait resumes for one frame and is paused again by the guard; the banner pulses once |
| Chart open in portrait | The chart stays (it is already a pause) and pans and zooms as usual; the same banner shows |
| Back to landscape | The banner goes; the player taps Resume |

Orientation is `device.viewport.orient` (`innerWidth >= innerHeight` means landscape), updated
on `resize` and `orientationchange`; the guard runs from `touch.update()`.

---

## 5. Layout

All sizes in px. `mobile.css` holds only overrides of existing elements; every rule there is
prefixed `:root[data-mobile][data-device][data-orient]` followed by the element's existing
selector (for example `:root[data-mobile][data-device='phone'][data-orient='landscape'] #ui #hud-minimap`),
with `[data-touch]` added where a rule is about touch mode rather than screen size. Three
attributes on the prefix outrank both the base rules and the interface track's
`:root[data-polish][data-compact]` rules whatever the bundle order; `!important` is used only
against inline styles written by scripts. Rules for elements this track creates live in
`touch.css`.

Reference devices and their safe insets (top, right, bottom, left):

| Name | Viewport | Insets | Class |
|---|---|---|---|
| A | 844 x 390 | 0, 47, 21, 47 | phone, landscape |
| B | 932 x 430 | 0, 59, 21, 59 | phone, landscape |
| C | 667 x 375 | 0, 0, 0, 0 | phone, landscape |
| D | 1180 x 820 | 0, 0, 20, 0 | tablet, landscape |
| E | 390 x 844 | 47, 0, 34, 0 | phone, portrait |

General rules: tap targets at least 44 px in both directions with at least 8 px between
neighbours; text never under 12 px (11 px for tracked uppercase labels); nothing readable or
tappable outside the safe box; no horizontal scrolling anywhere
(`document.documentElement.scrollWidth <= innerWidth`).

### 5.1 Loading (`#boot`; markup and bar belong to the loading engineer)

`mobile.css` adds only: column padding `max(24px, var(--sa-t)) max(24px, var(--sa-r)) max(24px, var(--sa-b)) max(24px, var(--sa-l))`,
and `touch-action: pan-y` on the cover so the failure panels scroll. Requirements for the
loading engineer's layout at A to E: wordmark, bar, stage label and percentage all visible
without scrolling (at C the column has 375 px of height); bar at least 240 px wide; the
percentage at least 14 px; the "Continue anyway" touch note is removed (section 11).

### 5.2 Title (`#title`)

| Element | Phone landscape (A, B, C) | Phone portrait (E) | Tablet (D) |
|---|---|---|---|
| `.brand` | `top: max(12px, 5vh)`; `width: min(46vw, 420px)`, centred. At A: 388 wide, 84 tall, y 20 to 104 | `top: calc(var(--sa-t) + 9vh)`; `width: 84vw` | unchanged |
| `.tagline` | kept, padding reduced to `10px 24px`, 12 px | kept | unchanged |
| `nav` | `left: calc(var(--sa-l) + 24px)`; `top: 44%`; rows 44 px. Four rows end at 348 (A) and 341 (C), inside the safe box | centred column, `width: min(320px, 82vw)`, `top: 44vh`, rows 48 px | unchanged |
| `.status` | above the first row, 12 px | same | unchanged |
| `.foot-note` | hidden (height under 520) | bottom centre, `bottom: calc(var(--sa-b) + 16px)` | unchanged |
| turn note | not shown | under the menu, 13 px | not shown |
| lost-context note (3.7) | above the menu, 13 px, max two lines | same | same |

The wordmark and the menu do not overlap at any of A to E (at A the logo block ends near
y 150 and the menu starts at 172). The inline confirm ("Start over? Your progress will be
erased.") keeps both buttons 44 px high and inside the safe box.

### 5.3 HUD in play (phone landscape; numbers for A, with C where it differs)

| Element | Position and size | Notes |
|---|---|---|
| Pause, Photo buttons (`#touch`) | 44 px each at `(sl + 12, st + 12)` and `(sl + 64, st + 12)` | A: x 59 to 155, y 12 to 56 |
| Beacon tally `#hud-objective` | `left: calc(var(--sa-l) + 14px)`; `top: 64px`; the word label hidden below 740 px of width, diamonds kept | under the two buttons, above the stick zone (which starts at y 117) |
| Compass `#hud-compass` | top centre, `top: 12px`; width stays as `hud.js` computes it (`min(520, 0.44 * innerWidth)`): 371 at A (x 236 to 608), 293 at C (x 187 to 480) | clear of the buttons on the left and the minimap on the right at A, B and C |
| Minimap `#hud-minimap` | 96 x 96; `top: 10px`; `right: calc(var(--sa-r) + 10px)` | A: x 691 to 787. It is also the Map control (a transparent hit area in `#touch` over it) |
| Toast `#hud-toast` | `top: 74px`, centred; `max-width: calc(100vw - 2 * (var(--sa-r) + 126px))`; padding `10px 28px`; 13 px; wraps to two lines (`white-space: normal`, centred) instead of an ellipsis | never under the minimap or the buttons |
| Region and beacon card `#hud-card` | unchanged position (30 %); the title uses its 26 px floor | fits 667 px |
| Vigor gauge `#hud-gauge` | bottom centre, `bottom: calc(var(--sa-b) + 6px)`, scaled 0.7 (140 x 84) | between the thumbs |
| Stamina ring `#hud-stamina` | bottom centre, `bottom: calc(var(--sa-b) + 58px)`, 36 px | above the prompt |
| Prompt `#hud-prompt` | bottom centre; `bottom: calc(var(--sa-b) + 14px)` on foot, `calc(var(--sa-b) + 98px)` while `#ui[data-mode='riding']`; padding `8px 24px`; text 14 px; key caps hidden in touch mode; `max-width` = the free band minus 24 px | the free band between the stick's sprint ring and the left-most button is 408 px at A and 325 px at C |
| Music credit `#hud-credit` | `left: calc(var(--sa-l) + 14px)`; `bottom: calc(var(--sa-b) + 150px)`; `max-width: 40vw`; 12 px | above the stick, shown for 6 s only |
| Move stick | rest centre `(sl + 84, h - sb - 80)`: A (131, 289), C (84, 295) | section 2.3 |
| Action buttons | section 2.5. At A, `P = (797, 369)`: Jump or Breach at (735, 311), Horn or Surge (651, 319), Use (727, 227), Roar (643, 239), View (761, 155) | smallest gap between two buttons 20 px; View's top edge (131) is 25 px under the minimap (106) |

`hudScale` (the HUD size setting) keeps multiplying the HUD as it does now; it does not scale
the controls. The interface track's `--fit` clamps at 0.85 on every phone, so their compact
rules apply; the numbers above are final positions, to be met by overriding whichever rules
are in force after the merge.

Tablet (D): the HUD keeps the desktop layout (the viewport is not compact). Only the safe-area
terms are added, the minimap becomes the Map control, and the controls use `u = 1.15`: stick
rest centre (92, 712), `P = (1180, 800)`.

`pure` check: `layoutControls(w, h, safe, screen)` returns every control rectangle and the HUD
keep-out rectangles above; a unit test asserts for A, B, C and D that no two rectangles
overlap, every control is inside the safe box and at least 44 px, and no HUD rectangle
intersects the stick's rest ring or a button.

### 5.4 Pause (`#pause`)

Phone landscape: padding `max(12px, var(--sa-t)) max(16px, var(--sa-r)) max(12px, var(--sa-b)) max(16px, var(--sa-l))`;
`grid-template-columns: 200px 1fr`; `gap: 20px`; `h2` 28 px with 8 px under it; side buttons
44 px. Heading plus five buttons (Resume, Map, Settings, Credits, Quit to title) is 256 px
tall and fits the 351 px available at C. `backdrop-filter: none` and a shade of
`rgba(14, 10, 7, 0.86)` on phones and tablets (a blur over a live WebGL canvas costs frame
time on mobile GPUs).

Phone portrait: one column; the side menu becomes a wrapping row of 48 px buttons, two per
row; `#pause` itself scrolls (`overflow-y: auto`, `touch-action: pan-y`); the rotate banner
sits above it.

### 5.5 Settings and Credits (`#pause .panel`)

- Panel: `max-height: calc(100dvh - 24px - var(--sa-t) - var(--sa-b))`, `overflow-y: auto`,
  `touch-action: pan-y`, `overscroll-behavior: contain`, momentum scrolling.
- `.field`: columns `9em 1fr 3.2em` on phones; rows at least 44 px.
- Sliders: the input is 44 px high (hit area), thumb at least 28 px; dragging a slider must
  not scroll the panel (`touch-action: pan-x` on the range input).
- Segmented radios (`.seg label`): at least 44 px high; the five Quality options share the
  row at 13 px and may wrap to two rows in portrait.
- Toggles: 44 px hit area. "Use my own music…", "Remove", "Reset progress" and both confirm
  buttons: 44 px high.
- Credits: 14 px text, line height 1.6, scrolls. The credit text is not changed (the agreed
  acknowledgement line stays exactly as written).

### 5.6 Chart (`.sw-map`)

Full screen in both orientations; `touch-action: none`. Close 48 px at the top right of the
safe box, Centre 48 px at the bottom right, hint chip bottom centre at
`bottom: calc(var(--sa-b) + 14px)`; the chart's own key hint hidden in touch mode. Pan and
pinch per 2.7.

### 5.7 What a capture must show at each size

| View | A, B, C | D | E |
|---|---|---|---|
| loading | bar and percentage centred, nothing clipped | same | same, one column |
| title | wordmark top centre, menu lower left, four 44 px rows | desktop layout | portrait column, turn note |
| play on foot | stick ghost, Jump, Horn, pause, photo, minimap, compass, tally; centre of the screen clear | same, larger | banner over the pause menu |
| play riding | stick, Breach, Surge, Roar, Dismount, View; gauge between the thumbs; prompt above it | same | n/a |
| pause | two columns, five rows, no blur | desktop layout, no blur | one column, scrolls |
| settings | scrolls by finger, 44 px controls | same | one column |
| credits | readable, scrolls | same | same |
| chart | sheet fills the screen, Close and Centre in the corners | same | same |

---

## 6. Graphics on phones, keeping the realistic look

### 6.1 What stays and what scales

**Stays on every phone tier (these are the look):**

- the lighting model: `MeshStandardMaterial` with the game's patches, the sun and sky light
  table, HDR rendering into a half-float target, the one tone pass (exposure, ACES, grade,
  sRGB) in `fx/post.js`;
- sand shading: the ripple, grain and macro layers, glitter, the wake points, the per-tile
  slope detail;
- shadows: at least one sun cascade around the player and the Waker, plus the baked far
  terrain shadow, so dunes always shade themselves to the horizon;
- atmosphere: aerial perspective and fog from `installAtmosphere()`, the sky, time of day,
  storms;
- the Waker's hide: the baked hide textures and the plate and core materials;
- film finish: vignette, grain and the dither that stops sky banding.

**Scales:**

- internal resolution (a pixel budget, 6.2) and Auto's render-scale rungs;
- shadow map size, number of cascades and their reach;
- terrain view distance and split factor; scatter density and ring (already keyed by preset
  name in `world/scatter.js`);
- particle budget;
- post passes: MSAA off on phones (FXAA instead), ambient occlusion and sun shafts only on the
  top presets, bloom from Medium up, heat shimmer from High up;
- bake sizes that are keyed by preset name (Waker hide, ripple texture, chart relief).

### 6.2 Internal resolution: a pixel budget instead of a fixed ratio cap

Phones have device pixel ratios of 2 to 3.5. The current cap (`maxPixelRatio` 1 on Low and
Medium) would render an 844 x 390 screen at 0.33 megapixels; uncapped it would be 2.9. The
rule for `device.mobile` is a budget of rendered pixels:

`PIXEL_BUDGET` (megapixels): phone low 0.60, phone mid 0.90, phone high 1.50; tablet low 0.80,
tablet mid 1.20, tablet high 2.00.

```js
pixelRatioFor(w, h, scale, profile):
  cap = clamp(sqrt(budgetPixels / (w * h)), 1, min(profile.dpr, 2))
  return clamp(cap * scale, 0.5, profile.dpr)
```

`scale` is `quality.renderScale * settings.get('renderScale')` as in `engine.js` today. The
scale multiplies **after** the cap. That matters: with the present formula
(`min(dpr * scale, maxPixelRatio * max(1, scale))`) every scale below 1 is swallowed by the
cap on a high-density screen, so the four Low rungs of the performance engineer's
`AUTO_LADDER` (0.6, 0.67, 0.75, 0.85) would all render the same picture on a phone.

Resulting internal sizes at scale 1 (Auto's rungs then multiply both sides):

| Device | mid tier | low tier | high tier |
|---|---|---|---|
| A, 844 x 390 at 3 | ratio 1.65: 1396 x 645 | 1.35: 1139 x 527 | 2.00: 1688 x 780 |
| C, 667 x 375 at 2 | 1.90: 1265 x 711 | 1.55: 1033 x 581 | 2.00: 1334 x 750 |
| D, 1180 x 820 at 2 | 1.11: 1314 x 913 | 1.00: 1180 x 820 | 1.44: 1696 x 1179 |

### 6.3 The mobile values (`MOBILE_QUALITY`, applied by `tuneForDevice`)

`tuneForDevice(values)` does nothing unless `device.mobile`. Otherwise it overwrites these
fields of `ctx.quality` right after the preset has been applied. Preset names stay the same
(`low`, `medium`, `high`, `ultra`), so everything that keys off `quality.name` or
`quality.preset` (terrain, sand, scatter, dressing, ambient, the Waker's bake and parallax
steps, the chart relief) keeps working. Fields not listed keep the desktop preset's value.

| Field | low | medium | high | ultra |
|---|---|---|---|---|
| `shadowMapSize` | 1024 | 1024 | 1536 | 2048 |
| `shadowCascades` | `[70]` | `[36, 150]` | `[24, 110]` | `[22, 100, 320]` |
| `shadowRange` | 70 | 150 | 110 | 320 |
| `viewDistance` | 3000 | 4400 | 6500 | 8000 |
| `lodSplit` | 1.3 | 1.5 | 1.75 | 1.9 |
| `particleBudget` | 400 | 1200 | 2500 | 4000 |
| `bloom` | false | true | true | true |
| `fxaa` | true | true | true | true |
| `msaa` | 0 | 0 | 0 | 0 |
| `grain` | true | true | true | true |
| `heatShimmer` | false | false | true | true |
| `sunShafts` / `shaftSamples` | false / 0 | false / 0 | false / 0 | true / 24 |
| `aoSamples` | 0 | 0 | 8 | 12 |
| `textureSize` | 512 | 1024 | 1024 | 1024 |
| `maxPixelRatio` | set to the live cap of 6.2, for readers of the field | | | |

On a `low` tier device (`device.tier === 'low'` or the `lowmem` flag) three further clamps
apply whatever the preset: `shadowMapSize <= 1024`, at most two cascades, `msaa = 0`.

Why these: Low keeps one sharp cascade (14 cm texels at 70 m, against 18 cm on desktop Low)
because a crisp shadow under the Caller reads as quality more than reach does. Medium keeps
bloom, because the sun and the glints are what bloom here (threshold above 1.5 in exposed
luminance) and it is a small part of the frame. Big soft particles are the worst overdraw on
tile-based GPUs, hence the lower particle budgets.

### 6.4 Meeting the performance engineer's Auto

Auto (`createAutoTuner`, `AUTO_LADDER`, `autoStartRung` in their `core/quality.js`) stays the
one controller. The mobile profile only feeds it:

| What | Desktop (theirs) | On `device.mobile` |
|---|---|---|
| Default setting | `quality: 'auto'` | the same |
| Starting rung | from the GPU name; Adreno, Mali, PowerVR and Apple already start at rung 2 (Low at 0.75) | from the tier: low 0 (Low at 0.6), mid 2 (Low at 0.75), high 4 (Medium at 0.85): `device.autoStartRung` |
| What a rung means | preset plus render scale | the same preset names with the values of 6.3; the render scale now multiplies the pixel-budget cap of 6.2 |
| Target on Low rungs (`AUTO.targetLowMs`) | 25 ms (40 fps) | 33.4 ms (30 fps): a 60 Hz phone panel can show 60 or 30 evenly, not 40 |
| Target on Medium and above (`AUTO.targetMs`) | 18.2 ms | the same: a phone only leaves Low when it can hold about 60 |
| Stepping up (`AUTO.upHold`) | 6 s of headroom | 10 s: phones rarely expose the GPU timer, so an up-step is a probe, and a preset step rebuilds materials |
| Memory of the last rung | `sandwake.auto.v1` | the same |

Frame-rate targets per device class (what "smooth" means here; steady pacing first):

| Class | Target | Expected rung |
|---|---|---|
| Phone, low tier | 30 fps steady, never under 24 for more than a moment | Low at 0.6 to 0.75 |
| Phone, mid tier | 30 fps steady; 60 where the device holds it on Low | Low at 0.75 to 0.85 |
| Phone, high tier | 60 fps on Low or Medium; 30 on High | Medium at 0.85 to 1 |
| Tablet, mid tier | 30 fps steady | Low at 0.85 to Medium |
| Tablet, high tier | 60 fps | Medium to High |
| PC | the performance engineer's targets, unchanged | theirs |

Main-thread budget on phones: the game loop's JavaScript at most 16 ms per frame on a mid
phone (half of a 33 ms frame). It is estimated here with processor throttling (section 8.5).

### 6.5 The two hooks this track makes in the performance engineer's files

Both are additive, marked `// device:`, and to be listed with line ranges in
`docs/notes/device-touch.md`.

**H1, `src/core/quality.js`** (2 lines). An import, and one line inside `apply()` directly
after `Object.assign(values, QUALITY_PRESETS[name], { preset: name, name, auto });` (that line
is identical in the base and in their worktree; in theirs the render-scale override and the
`emit` follow it, which is the right order):

```js
import { tuneForDevice } from './device.js'; // device: mobile quality profile
...
    tuneForDevice(values); // device: phone and tablet values (docs/specs/mobile.md 6.3)
```

**H2, `src/core/engine.js`** (2 lines, plus 1 changed for a test flag). An import, and one
line in `resize()` after `pixelRatio` is computed:

```js
import { device } from './device.js'; // device: phone and tablet pixel budget
...
    if (device.mobile) pixelRatio = device.pixelRatioFor(width, height, scale); // device: budget; scale after the cap (mobile.md 6.2)
```

and in the renderer options `reversedDepthBuffer: !device.force.has('noreversez'), // device: test the fallback`.

The starting rung, the two `AUTO` constants and half-rate pacing live in code that exists only
in the performance engineer's worktree: section 11.

---

## 7. Renderer capability audit for phone GPUs

The game needs WebGL2, so everything that is core in OpenGL ES 3.0 can be relied on. The list
below is what the code uses beyond that, or uses in amounts that phones may not have.

### 7.1 `device.caps` (filled by `device.probe(renderer)`)

```js
caps = {
  halfFloatColor,   // EXT_color_buffer_half_float or EXT_color_buffer_float, confirmed by a 4x4 RGBA16F framebuffer being complete
  floatColor,       // EXT_color_buffer_float
  floatLinear,      // OES_texture_float_linear
  reverseZ,         // EXT_clip_control
  fragmentHighp,    // getShaderPrecisionFormat(FRAGMENT_SHADER, HIGH_FLOAT).precision >= 23
  maxTextureSize, max3DTextureSize, maxRenderbufferSize, maxSamples,
  maxFragmentTextures, maxVertexTextures, maxCombinedTextures,   // MAX_TEXTURE_IMAGE_UNITS and friends
  maxFragmentUniformVectors, maxVertexUniformVectors,
  anisotropy,       // 1 when EXT_texture_filter_anisotropic is missing
  timerQuery,       // EXT_disjoint_timer_query_webgl2
  parallelCompile,  // KHR_parallel_shader_compile
  memoryClass,      // 'low' | 'mid' | 'high' (from tier and memoryGB)
}
```

`ctx.debug.device.report()` returns `caps`, the GPU name, the forced flags and, per linked
program, its sampler count and an estimate of its uniform vectors (from
`gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS)` over `renderer.info.programs`).

### 7.2 Feature by feature

| # | Feature and where | Risk on phones | Check | Fallback | Flag |
|---|---|---|---|---|---|
| 1 | Rendering into half-float colour targets: the scene target (`fx/post.js`, `HalfFloatType`), `UnrealBloomPass`, `fx/ao.js` (`rtA`, `rtB`), `fx/shafts.js`, the dressing bake (`world/dressing.js`), the Waker height bake (`rtH` in `worm/wormMaterial.js`, with mipmaps) | Needs an extension. Present on current Adreno, Mali and Apple GPUs; absent on a few old ES 3.0 drivers. Without it: incomplete framebuffer, black screen | `caps.halfFloatColor` | Draw the scene straight to the canvas with the renderer's own ACES tone mapping and sRGB output (already configured in `engine.js`): no bloom, grade or grain, but a correct picture. The performance engineer's `post.bypass` does exactly this. Bakes fall back to `UnsignedByteType` (integration) | `nohdr` |
| 2 | Multisampled half-float target (`samples: quality.msaa`, 4 on High and Ultra) | Memory: four times a 16-bit target plus a multisampled float depth; slow resolve on some drivers | none needed | `msaa = 0` and FXAA on every mobile preset (6.3) | `nomsaa` |
| 3 | Float depth texture on the scene target and on the Caller's own shadow map (`DepthTexture(..., FloatType)` in `post.js` and `player/riderMesh.js`) | Core in ES 3.0. No risk | none | none | none |
| 4 | Reversed depth (`reversedDepthBuffer: true` in `engine.js`) | Needs `EXT_clip_control`, missing on many phones and on older iOS. three.js then falls back to normal depth by itself, and the shaders already branch on `USE_REVERSED_DEPTH_BUFFER` (`post.js`, `ao.js`, `shafts.js`, `beacons.js`; `riderMesh.js` asks `depth.getReversed()`). What changes is precision: float depth without reversal flickers on distant terrain with `near = 0.25` and a far plane of several kilometres | `caps.reverseZ` | When false on `device.mobile`, set `ctx.camera.near = 0.5` and `updateProjectionMatrix()` once from the touch runtime (the foot camera keeps 0.45 m clearance and a 5.4 m arm). Judge on captures that the ground under a low camera is not cut and that the far dunes do not flicker | `noreversez` |
| 5 | Linear filtering of 32-bit float textures | Needs `OES_texture_float_linear`, often missing on phones. Today no `FloatType` texture is filtered: the Waker spine textures (`worm/wormMaterial.js`, `worm/wormSystem.js`) are `NearestFilter`, depth textures are compared or point sampled. Half-float linear filtering (sand tile detail, the far terrain shadow, bloom) is core | The harness walks the scene's textures and fails on any `FloatType` texture whose filters are not nearest | Rule for all tracks: never set a linear filter on a `FloatType` texture; use `HalfFloatType` (`world/halfFloat.js` packs it) | `nofloatlinear` (makes the harness check a failure instead of a warning) |
| 6 | `highp` in fragment shaders (`precision highp float` in `ao.js`, `post.js`, `shafts.js`, `rockMaterial.js`, `sky.js`, `wormMaterial.js`; world-space maths everywhere) | ES 3.0 requires `highp` in fragment shaders, so it compiles. A driver with a poor `highp` would break hashes and large-coordinate patterns (ripples at +-6 km) | `caps.fragmentHighp` and `renderer.capabilities.precision === 'highp'` | None is possible: when false the game should show the "cannot draw the world" message instead of a broken picture (the loading engineer's gate, section 11) | `mediump` (integration: passes `precision: 'mediump'` to the renderer, to see what would break) |
| 7 | Texture size limits | Phones: 4096 on old devices, usually 8192 or more. Largest in use: shadow maps 2048, Waker hide bake 2048 on High and Ultra, ripple 2048 on High and Ultra, strata 4 x 2048, far terrain shadow 768 | `caps.maxTextureSize` | Everything in the mobile presets is at most 2048; clamp any size to `caps.maxTextureSize`. The hard floor is 2048 (below it, the same gate as row 6) | `tex4096`, `tex2048` |
| 8 | Vertex texture fetch: the Waker's spine (`tSpine`, a 32-bit float `DataTexture` read in the vertex shader) | ES 3.0 guarantees 16 vertex texture units and unfiltered float textures. No risk under WebGL2 | `caps.maxVertexTextures >= 1` | none needed | none |
| 9 | Derivatives (`dFdx`, `dFdy`, `fwidth` in `riderMesh.js`, `beacons.js`, `glassbloom.js`, `rockMaterial.js`, `sandMaterial.js`, `scatter.js`, `wormMaterial.js`) | Core in GLSL ES 3.00. No risk | none | none | none |
| 10 | Samplers in one program. The sand has 8 of its own (`uGrain uMacro uRipple uRock uRockJ uSalt uStrata uTileDetail`), 2 for the far terrain shadow and one per sun cascade: 11 to 13, 14 with four cascades | Most phone GPUs allow 16 per fragment shader (desktop 32). One more feature on the sand would fail to link on phones only | `report()` lists samplers per program; the harness fails above 16 | Budget rule for all tracks: at most 16 samplers in any fragment shader, counting shadow maps. Mobile presets use at most 2 cascades below Ultra | `units16` (turns the report into a failure on this PC) |
| 11 | Uniform arrays: `uWakePoints[16]` (sand), `uRkCap[8]` (rock), `uWG[14]` (weather), `uFootA[2]`, `uFootB[2]`, plus three.js light and shadow uniforms | ES 3.0 guarantees only 224 fragment uniform vectors (desktop 1024 or more) | `report()` estimates vectors per program; the harness fails above 224 | Keep arrays small; move anything larger into a texture | `uniforms224` |
| 12 | Workers: terrain `min(3, cores - 1)` (`world/terrain.js`), chart survey `min(4, cores - 2)` (`ui/map.js`), one texture bake, one far-shadow bake: up to nine on an eight-core phone | Heat, memory (each module worker has its own heap) and main-thread starvation on big.LITTLE chips | `device.workers(kind)` | Phones: terrain 2, chart 1 (low tier: 1 and 1); tablets: terrain 2, chart 2. One-line hooks in `terrain.js` and `map.js` (integration). Module workers and `OffscreenCanvas` need Safari 16.4, the same floor as WebGL2 here | `workers1`, `workers2` |
| 13 | GPU memory of bakes and targets (estimates for a mid phone at 0.9 megapixels, Medium) | A phone tab is killed, or loses its context, well before a desktop would | `report()` adds the sum; the harness prints it and fails above 350 MB | See the table in 7.4 and the clamps in 6.3 | `lowmem` |
| 14 | 2D canvas limits (the chart: relief sheet 1024 or 2048 px, zoom tiles, fog, hatching; the compass and minimap) | iOS limits one canvas to about 16.7 megapixels and all canvases together to a few hundred megabytes | sheet size from `ctx.systems.map` stats | Low and Medium already use the 1024 sheet; keep `relief <= 2048` and cap the zoom-tile cache on phones (integration, `ui/map.js`) | `lowmem` |
| 15 | GPU timer (`EXT_disjoint_timer_query_webgl2`, used by the performance engineer's frame timing) | Usually absent on phones | `caps.timerQuery` | Their tuner already falls back to frame intervals; see 6.4 for the slower up-step | none |
| 16 | Parallel shader compile (`compileAsync` in `loading.js` and `menus.js`) | `KHR_parallel_shader_compile` missing on some phones: compiles block the main thread | `caps.parallelCompile` | The loader already caps the wait; no change | none |
| 17 | Anisotropic filtering (`anisotropy` 4 or 8 in several files) | Extension may be missing | `caps.anisotropy` | three.js clamps to the maximum already | none |
| 18 | Point sprites (`gl_PointSize` in `fx/ambient.js`, clamped 1 to 3) | None at that size | none | none | none |
| 19 | Backdrop blur behind the pause menu (CSS) | Costly over a live canvas | none | Off on phones and tablets (5.4) | none |

### 7.3 Forcing a fallback here (`?caps=`)

`device.force` is the set of names given in `?caps=a,b,c` (or `ctx.debug.device.force(name, on)`
followed by a reload). `probe()` applies them to `caps` so every reader sees the forced value:

| Flag | What it forces | Works |
|---|---|---|
| `nohdr` | `caps.halfFloatColor = false`; the touch runtime sets `ctx.systems.post.bypass = true` on the first update | after the merge with the performance track (their `bypass`); listed for integration until then |
| `nomsaa` | `msaa = 0` in `tuneForDevice` on any device | now |
| `noreversez` | `reversedDepthBuffer: false` in `engine.js` (hook H2), `caps.reverseZ = false`, near plane 0.5 | now |
| `nofloatlinear` | `caps.floatLinear = false`; the harness check becomes a failure | now |
| `mediump` | renderer `precision: 'mediump'` | integration (one more word in `engine.js`) |
| `tex4096`, `tex2048` | `caps.maxTextureSize` lowered; readers clamp | now for this track's values; bake owners at integration |
| `units16`, `uniforms224` | the report's limits become failures | now |
| `workers1`, `workers2` | `device.workers()` returns 1 or 2 | integration (the two worker hooks) |
| `lowmem` | `device.tier = 'low'`, `caps.memoryClass = 'low'` and the clamps of 6.3 | now |

`tools/mobile.mjs --caps` loads the game once per flag and captures a frame (section 8.4).

### 7.4 Memory estimate (mid phone, Medium, 0.9 megapixels internal)

| Item | Estimate |
|---|---|
| Scene targets (two half-float colour targets, each with a float depth texture) | 22 MB |
| Bloom chain (half resolution and five levels, both directions) | 7 MB |
| Sun shadow maps, 2 x 1024 | 8 MB |
| Caller's own shadow map 1024 (depth plus colour) | 8 MB |
| Terrain textures (ripple 1024, rock joints and salt 1024, grain, macro, rock 512, with mipmaps) | 21 MB, and the same again in JavaScript arrays |
| Sand tile detail (97 x 97 half-float per tile) | 8 to 22 MB by tile count |
| Far terrain shadow (512 and 768, half-float) | 7 MB |
| Waker hide bake at 1024 (one half-float and two 8-bit textures with mipmaps, plus 512) | 23 MB (at 2048: about 90 MB, which is why High must not reach 2048 on a phone; integration) |
| Rock, dressing, scatter, beacon, noise textures | about 25 MB |
| Geometry (terrain tile pool, scatter instances, Waker, Caller) | 40 to 80 MB |
| Total on the GPU | about 170 to 220 MB; budget 350 MB |

---

## 8. Test harness: `tools/mobile.mjs`

Same shape as `tools/playtest.mjs`: its own Vite server on a free port, the installed Chrome
or Edge through `playwright-core` with `--use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist --mute-audio`,
`?debug=1`, steps that print `PASS` or `FAIL` with seconds and a detail, a capture per step in
`shots/mobile/<device>/NN-name.png` (written at CSS size, `scale: 'css'`), and a non-zero exit
on any failure, page exception, console error or failed request.

```
npm run mobile                                  the default device (A), every step
npm run mobile -- --device iphone-se            one device; --device all runs A to E in turn
npm run mobile -- --steps begin,walk,map        only those steps (start-up always runs)
npm run mobile -- --headed                      watch it
npm run mobile -- --throttle 4 --repeat 3       main-thread cost (8.5)
npm run mobile -- --caps                        the forced-fallback runs (8.4)
npm run mobile -- --desktop                     the desktop regression smoke (8.6)
npm run mobile -- --fast                        debug shortcuts for the long waits (summon, mount)
```

One browser at a time; every wait has a long timeout (the machine is shared and slow); a step
that depends on game time waits on the game clock, not the wall clock, as the play-test does.

### 8.1 Emulated devices

Each is a Playwright context with `viewport`, `deviceScaleFactor`, `isMobile: true`,
`hasTouch: true` and `userAgent`, plus through a CDP session
`Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 })`. Safe insets come
from the `?safe=` flag (1.6).

| Name | Viewport | Ratio | User agent | `?safe=` |
|---|---|---|---|---|
| `iphone-14` (A) | 844 x 390 | 3 | iPhone, Safari | `0,47,21,47` |
| `iphone-14-pro-max` (B) | 932 x 430 | 3 | iPhone, Safari | `0,59,21,59` |
| `iphone-se` (C) | 667 x 375 | 2 | iPhone, Safari | none |
| `ipad-air` (D) | 1180 x 820 | 2 | iPad, Safari | `0,0,20,0` |
| `iphone-14-portrait` (E) | 390 x 844 | 3 | iPhone, Safari | `47,0,34,0` |
| `pixel-7` | 915 x 412 | 2.625 | Android, Chrome | none |

### 8.2 Real touch events

All input goes through the browser's own protocol, so the page receives trusted touch and
pointer events: `Input.dispatchTouchEvent` with `type` `touchStart`, `touchMove`, `touchEnd`
or `touchCancel` and a `touchPoints` list (`{ x, y, id, radiusX: 12, radiusY: 12, force: 1 }`),
which allows several fingers at once. Helpers: `tap(x, y)`, `hold(x, y, gameSeconds)`,
`drag(from, to, ms, id)`, `stick(dx, dy)` / `stickRelease()`, `pinch(cx, cy, d0, d1, ms)`,
`both(a, b)` for two gestures at the same time. Coordinates come from
`ctx.debug.touch.layout()` and from `getBoundingClientRect()` of menu buttons, never from
constants.

### 8.3 The play-through

| # | Step | What it does | Passes when |
|---|---|---|---|
| 01 | `loading` | Loads the page | `window.__sandwakeLoad.state` leaves `'loading'`; no horizontal scroll; if the "Continue anyway" touch note still shows, it is tapped and reported as `WARN (integration)` |
| 02 | `title` | Looks at the title | Every visible menu button is at least 44 px high, inside the safe box and does not intersect `.brand`; `html` has `data-mobile` and the right `data-device`, `data-orient` |
| 03 | `begin` | Taps Begin (or Continue) | Within 8 s: `ctx.state.mode === 'foot'`, `ctx.input.mode === 'touch'`, `ctx.input.locked === true`, `document.pointerLockElement === null`, `html[data-touch]`, the stick ghost, Jump, Horn, Pause, Photo and the Map control visible; `ctx.systems.audio.ac.state === 'running'` |
| 04 | `look` | Drags 200 px right, then 80 px up, in the look zone | Camera yaw changes by the amount `lookDelta` predicts, within 20 %; pitch changes with the right sign; `Invert Y` flips it |
| 05 | `walk` | Stick up 60 % for 2 s of game time; then 30 %; then past the sprint ring; then walk and look at once with two fingers | The Caller moves more than 4 m along the camera's forward; the 30 % speed is lower than the 60 % one; `input.down('ShiftLeft')` and falling stamina in the sprint ring; yaw and position both change in the two-finger part |
| 06 | `jump` | Taps Jump | `player:jump` is emitted once |
| 07 | `wording` | Reads the tutorial prompt on screen | `#hud-prompt .ptext` matches none of `/mouse|click|wheel|key|press/i`; no key cap in `#hud` is visible; the control named by the prompt has `is-hint` |
| 08 | `horn` | Moves to open sand (debug teleport), holds Horn for 2.2 s of game time | The button's ring is partly filled in the mid-hold capture; `horn:sound { ok: true }` |
| 09 | `mount` | Waits for `worm:arrive` (with `--fast`: `ctx.debug.summon()`), moves beside the saddle (debug teleport), waits for the Use button labelled "Tether", taps it | `ride:mount:start`, then `ride:mount:done`; mode `riding`; the riding buttons are shown and Jump and Horn are gone |
| 10 | `ride` | Stick up for 3 s, then right for 2 s, then holds Surge for 2 s, then taps View twice | Speed rises; heading turns the way `cmd.steer = -move.x` says; `worm:surge:start`; the camera's distance to the saddle changes after View |
| 11 | `breach` | When vigor >= 35 and speed >= 20, taps Breach | `worm:breach:start` |
| 12 | `dismount` | Stick down until speed < 12, taps Use ("Dismount") | `ride:dismount`; mode `foot` |
| 13 | `map` | Taps the minimap; drags 150 px with one finger; pinches out from 100 px to 220 px; taps Centre; taps Close | Mode `map` and `.sw-map` visible with the key hint hidden; the chart canvas changes after the drag and after the pinch (hash of its pixels); the page did not zoom (`visualViewport.scale === 1`); after Close mode `foot` and `input.locked === true` |
| 14 | `pause` | Taps Pause | `#pause` visible; every side button at least 44 px; no "Click to resume" note |
| 15 | `settings` | Opens Settings, scrolls the panel by finger, drags the HUD size slider, changes Quality to Low and back | `scrollTop` changes; the setting changes; no page error after the quality change |
| 16 | `resume` | Taps Resume | Mode `foot`, `input.locked === true`, controls back |
| 17 | `hidden` | Makes the page report hidden (`document.hidden` and `visibilitychange`) and visible again | Mode `paused` while hidden; nothing held (`ctx.debug.touch.state().held` is empty) |
| 18 | `rotate` | Sets the viewport to portrait during play, then back | Mode `paused`; `#touch-rotate` visible; the pause menu's buttons are at least 44 px and inside the safe box; after turning back the banner is gone |
| 19 | `gestures` | Two-finger pinch on the canvas; double tap; 900 ms press; drag down from the top edge | `visualViewport.scale === 1`; `scrollY === 0`; the `contextmenu` event was prevented; `getSelection().toString() === ''`; computed `touch-action` is `none` on the canvas and `#touch` |
| 20 | `layout` | Reads `ctx.debug.touch.layout()` and the HUD rectangles on foot and riding | No two controls overlap; all inside the safe box; none under 44 px; no HUD element intersects a control; text sizes at least 12 px (11 px for labels) |

The portrait device (E) runs `loading`, `title`, opens Settings and Credits from the title,
then `begin` and expects the pause menu with the rotate banner.

### 8.4 Context loss and forced fallbacks

- `lost`: during play, `gl.getExtension('WEBGL_lose_context').loseContext()`. Passes when the
  save was written, the page reloads by itself, the title shows the note with Continue, and
  after Continue the Caller is within 5 m of where the context was lost. After phase 2 a
  second variant calls `restoreContext()` and expects play to go on without a reload and the
  Waker's hide to be drawn (not black).
- `--caps`: for each flag of 7.3 that works in the current build, load `iphone-se` with
  `?caps=<flag>`, start, wait for the terrain, capture `shots/mobile/caps/<flag>.png`. Passes
  when there is no page error, no WebGL error in the console, the frame is not black (mean
  luminance of a 64 x 64 read-back above a floor), and `ctx.debug.device.report()` shows the
  forced value. The capture is opened and judged by eye as well: the fallback must look right.
- Always: `report()` is printed; the run fails if any program has more than 16 samplers or an
  estimate above 224 fragment uniform vectors, if a `FloatType` texture is linearly filtered,
  or if the memory estimate is above 350 MB.

### 8.5 Processor throttle: main-thread cost per frame

`Emulation.setCPUThrottlingRate({ rate })` with rates 1, 4 (mid phone) and 6 (low phone). The
harness wraps every `ctx.systems[name].update` (as `tools/perf.mjs --cpu` does) and sums the
time per frame; in the merged build it reads `frameTiming.cpuMs` instead. Two scenes: on foot
at First Camp and riding at cruise. Each window is 5 s after a 3 s warm-up, repeated
(`--repeat`, default 3), and the output gives the median and 95th percentile of each run and
the spread across runs. A single run is never a result.

| Rate | Pass | Warn | Fail (only with `--strict`) |
|---|---|---|---|
| 4 | median <= 16 ms | <= 22 ms | above |
| 6 | median <= 22 ms | <= 30 ms | above |

The same run reports what the touch layer itself costs: the frame median with `#touch`
removed against with it, which must differ by less than 0.3 ms.

### 8.6 Desktop regression

- `npm run playtest` (the existing scripted play-through with real keyboard and mouse) must
  pass unchanged. Run it after every change to `src/core/input.js` and before every commit
  that touches it.
- `npm run mobile -- --desktop`: a desktop context (1600 x 900, no touch). Passes when
  `html` has no `data-touch` and no `data-mobile`; `#touch` is not in the document;
  `typeof canvas.requestPointerLock === 'function'`; a click on Begin starts the game and
  `ctx.input.mode === 'kbm'`; W moves the Caller; Escape opens the pause menu; `ctx.quality`
  equals the desktop preset values exactly (the mobile overlay did not apply); the pixel
  ratio equals the present formula.
- `npm test` and `npm run build` before every commit.

### 8.7 Unit tests (Vitest, Node)

| File | Covers |
|---|---|
| `tests/device-profile.test.js` | `classifyDevice` for iPhone, iPad reporting as Macintosh, Android phone and tablet, Windows touch laptop, plain desktop; tier rules; `parseFlags` |
| `tests/device-quality.test.js` | `pixelRatioFor` at A, C and D for each tier (the table of 6.2) and that scale multiplies after the cap; `tuneForDevice` leaves desktop values untouched and writes the table of 6.3 on mobile; the low-tier clamps |
| `tests/input-virtual.test.js` | `createKeyState`: press, release, tap lasts one frame, `held`, the axis keys from the stick, stick plus keyboard clamped to length 1 |
| `tests/touch-stick.test.js` | `stickVector` dead zone, full deflection, sprint hysteresis, riding curve; `lookDelta` gain, acceleration, slop; `pinchToWheel` is the inverse of the chart's wheel factor |
| `tests/touch-layout.test.js` | `layoutControls` at A, B, C, D: no overlaps, inside the safe box, at least 44 px, clear of the HUD rectangles |
| `tests/touch-prompts.test.js` | every row of the wording table; no touch text matches `/mouse|click|wheel|key|press/i`; `key` is never changed; with a real `createEvents()` bus, a listener registered later sees the touch text and the payload object is restored afterwards |

### 8.8 `tools/views/mobile.json`

Views for `npm run shots` (which captures a 1600 x 900 desktop page) to review the control art
on a calm frame: `mobile-controls-foot`, `mobile-controls-ride`, `mobile-map`, each using
`js` to call `ctx.debug.touch.force(true)` and to set the state. Real phone-size captures come
from `tools/mobile.mjs`.

### 8.9 What emulation proves, and what it cannot

Proves: the touch event path (real trusted touch and pointer events, several fingers), every
control and menu at phone sizes and ratios, the layouts and safe-area arithmetic, the wording,
the no-pointer-lock start, pause on hidden, the gesture lockdown as Chrome implements it, the
quality values and pixel budget chosen for a mobile profile, the forced renderer fallbacks,
context loss and recovery, and how main-thread cost grows when the processor is slowed.

Cannot prove: the speed of a real phone GPU (this PC's GPU is used, and it is shared); real
driver behaviour (shader compiler limits, precision, extension sets of Adreno, Mali, Apple);
iOS Safari itself (its viewport and toolbar behaviour, its gesture rules, audio unlock and the
silent switch, its canvas memory limit, the absence of fullscreen); heat and throttling over
a long session; memory pressure and when a phone really drops the context; the feel of the
controls under real thumbs. `docs/notes/device-touch.md` must say this plainly and list the
real-device checks still owed: one recent iPhone, one mid Android phone (Adreno or Mali), one
tablet, each for ten minutes of play including a ride, the chart, a trip to another app and
back, and both ways round in landscape.

---

## 9. Build order, largest gain first

1. **Playable at all.** `core/device.js` (profile, flags), `input.js` (mode, virtual keys,
   stick, look, virtual lock, the pointer-lock shim), `touch/stick.js`, a first
   `touch/controls.js` with the stick, the look zone and Jump, Horn, Use, Pause, and the
   sound resume on `pointerup`. With this a phone can start, walk, look, call and mount.
   Unit tests for the pure parts. Run `npm run playtest`.
2. **The harness skeleton**: devices, real touch events, steps 01 to 06, captures. Everything
   after this is built against it.
3. **Stop the browser fighting the player**: the head tags, `touch-action`, overscroll,
   selection and long-press, pinch and double-tap, safe-area variables, pause on hidden,
   fullscreen, landscape lock, wake lock, history guard.
4. **Smooth**: hooks H1 and H2, the mobile quality table and pixel budget, `caps` and the
   near-plane fallback. Throttle measurements.
5. **Riding and the rest of the mapping**: Breach, Surge, Roar, Dismount, View, Photo, the
   state table of 2.5, hold rings, labels until the tutorial is done.
6. **Layout**: `mobile.css` for the title, HUD, pause, settings, credits at A to E; the
   portrait rules and the rotate banner; `layoutControls` and its test.
7. **The chart**: pan, pinch, Close, Centre.
8. **Wording**: the prompt table and the hidden key hints.
9. **Capability audit**: `report()`, the forced flags, the `--caps` runs, the memory estimate.
10. **Lost context, phase 1**, and the `lost` step.
11. Polish: vibration on press, the first-look swipe hint, tablet tuning.

## 10. Traps

- **`data-input` is taken** by the interface track. Use `data-touch`, `data-mobile`,
  `data-device`, `data-orient`.
- **Render scale under a ratio cap does nothing on a high-density screen.** Without H2, Auto's
  four Low rungs are one and the same on a phone.
- **A finger's `pointerdown` does not unlock audio.** Resume the context on `pointerup`,
  `touchend` or `click`.
- **Android has a Pointer Lock API.** Calling it from a tap can succeed, show a system hint,
  and later fire `pointerlockchange`, which `menus.js` treats as "pause". Touch mode must
  never reach the native call: that is what the shim is for.
- **Compatibility mouse events** follow every tap (`mousemove`, `mousedown`, `mouseup`,
  `click`). `input.js` ignores mouse movement in touch mode; the chart module prevents them
  with `preventDefault()` on `pointerdown`.
- **Synthetic key and wheel events are untrusted** (`isTrusted === false`). `input.js` must
  not count them as "the player used the keyboard"; the interface track's modality switch may
  (integration note). They are used only for Photo and View, where no public API exists.
- **The prompt rewrite depends on listener order** (input first) and on restoring the payload.
  The harness step `wording` is the guard; if another track starts pushing prompts without
  the event bus, use the one-line HUD hook in section 11.
- **The 16-sampler limit** fails only on phones. The sand is at 11 to 13 already.
- **`msaa` on a half-float target** multiplies memory by four; it must stay 0 on phones.
- **Bake sizes keyed by preset name** (`BAKE_SIZE` in `wormMaterial.js`: 2048 on High) ignore
  the mobile table until their owners clamp them.
- **iOS ignores `user-scalable=no`**; the `gesturestart` handler and `touch-action` do the work.
- **iPhone Safari has no element fullscreen and no orientation lock.** The portrait guard and
  the banner are the only tools there.
- **The viewport changes size while playing on iOS** (toolbars come and go). The engine
  already follows `resize`; `device.viewport`, `device.safe` and `layoutControls` must follow
  the same event, and every pointer is released on an orientation change.
- **`100vh` is not the visible height on iOS.** Use the fixed, `inset: 0` layout that exists,
  and `100dvh` only inside `mobile.css`.
- **A backdrop blur over the canvas** is expensive on phones; so is a full-rate render loop
  behind the pause menu (integration).
- **A reload loop** after a lost context is possible if the device cannot hold a context at
  all: the 30 s guard in `sessionStorage` stops it, and the loader's failure panel remains.
- **The ringer switch silences Web Audio on an iPhone.** That is the platform's rule; it is
  not a bug to fix, but the notes should say so.
- **Never conclude from one measurement here.** The machine is shared and busy.

## 11. For integration (waits for the merged build or needs another owner's file)

Each item names the owner and the exact change. None is needed for the track to be playable
and testable on its own branch.

| # | Owner, file | Change |
|---|---|---|
| I1 | Loading engineer, `src/ui/loading.js`, `index.html`, `src/ui/loading.css` | Remove the touch gate: `touchOnly()`, `confirmTouch()` and its call in `startWithLoader`, the `touchOnly()` branch in `complete()`, the `.b-touch` paragraph and its CSS. Phones then load straight to the title |
| I2 | Loading engineer, `src/ui/loading.js` | Capability gate after the renderer exists (stage `world`): when `device.caps.fragmentHighp` is false, or `maxTextureSize < 2048`, or `maxFragmentTextures < 16`, fail with the "needs WebGL2" panel reworded for "this graphics chip". When `caps.halfFloatColor` is false, start with the direct path (I6) instead of failing |
| I3 | Loading engineer, `src/ui/loading.js` `onLost()` | On `device.mobile`: do not fail at once. Wait for `webglcontextrestored`; fail only if the context has not returned 4 s after the page is visible. Emit `render:restored` on `ctx.events` when it returns. Reword the phone message ("The phone took back graphics memory...") |
| I4 | Waker visuals, `src/worm/wormMaterial.js`; rocks, `src/world/rockMaterial.js`; dressing, `src/world/dressing.js` | Listen for `render:restored` and run the existing bake again (`bakeHideTextures(renderer, bakeSize)`, the `bakeTarget` users, the half-float dressing target). Also in `wormMaterial.js`: clamp `BAKE_SIZE[preset]` to 1024 when `device.mobile` and to `device.caps.maxTextureSize`; use `UnsignedByteType` for `rtH` when `!device.caps.halfFloatColor` |
| I5 | Performance engineer, `src/core/quality.js` (their version) | First line of `autoStartRung(gpuName)`: `if (device.mobile) return device.autoStartRung; // device:`. After the `AUTO` object: `if (device.mobile) Object.assign(AUTO, { targetLowMs: 33.4, upHold: 10 }); // device:`. Consider no preset up-step while `ctx.state.mode === 'riding'` |
| I6 | Performance engineer, `src/fx/post.js` | Let `build()` skip the composer when `bypass` is set at creation, so a device without half-float colour targets never allocates one; `nohdr` then exercises it |
| I7 | Performance engineer, `src/core/engine.js` | Half-rate pacing on `device.mobile`: when Auto's median interval sits between 20 and 31 ms, run the loop body on every second animation frame, so the player gets an even 33 ms instead of a 16 / 33 ms mix. And render at most 10 frames a second while `ctx.state.mode === 'paused'` on phones (heat, battery). Optional: `precision: device.force.has('mediump') ? 'mediump' : undefined` |
| I8 | Terrain, `src/world/terrain.js`; gameplay, `src/ui/map.js` | Worker counts: `Math.min(device.workers('terrain'), ...)` and `Math.min(device.workers('map'), ...)` around the existing expressions. In `map.js`, cap the zoom-tile cache on `device.mobile` |
| I9 | Gameplay, `src/audio/audio.js` | Add `pointerup` and `touchend` to the two unlock listeners (two lines), so `platform.js` no longer has to reach for `audio.ac` |
| I10 | Gameplay, `src/ui/hud.js` | A public `photo` setter (or `setPhoto(on)`) on the HUD system, replacing the synthetic `KeyH`. Optional one-line alternative to the prompt rewrite: in the `ui:prompt` listener, `prompts.push(ctx.input.promptFor ? ctx.input.promptFor(p) : p); // device: touch wording` |
| I11 | Gameplay, `src/player/camera.js` | A public `cycleFraming()` on the camera system, replacing the synthetic wheel event |
| I12 | Interface, `src/ui/menus.js` | `lockPointer()`: first line `if (ctx.input.mode === 'touch') return Promise.resolve(true); // device:`, after which the canvas shim in `input.js` can go. `SETTINGS_LAYOUT`: label `'Look sensitivity'` when `device.touchFirst` (or for everyone) |
| I13 | Interface, `src/ui/polish/index.js` and CSS | Ignore untrusted key events in the modality switch; confirm that every `mobile.css` override still lands on the restyled selectors (title lockup, pause columns, HUD ribbons, chart chrome) at A to E, and that `.legend` hides in touch mode |
| I14 | Release preparation, `index.html`, `README.md`, `docs/RELEASE.md`, `public/` | Description meta and README no longer say "desktop only" or "needs a keyboard and a mouse". Add `public/manifest.webmanifest` (`name` "Sandwake", `display` "fullscreen", `orientation` "landscape", `background_color` and `theme_color` "#0e0a07", `start_url` "./", the existing `favicon.svg` as the icon) and `<link rel="manifest" href="./manifest.webmanifest" />`; teach `tools/check-release.mjs` about it |
| I15 | Plan owner, `docs/PLAN.md` | Section 3.7 gains a touch column (the table of 2.5); section 6.2 gains `ctx.device` and the new `ctx.input` members; section 6.3 gains `input:mode { mode }` and `render:restored` |
| I16 | Everyone | After the merge: `npm run mobile -- --device all`, `npm run mobile -- --caps`, `npm run playtest`, then the real-device checks of 8.9 |
