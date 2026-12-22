# Phones and tablets: the touch test, and what it cannot tell

`npm run mobile` (`tools/mobile.mjs`) plays the game on an emulated phone or tablet with real
touches. The contract is `docs/specs/mobile.md`; this note says how to run it, what a PASS
means and what is still owed on real devices.

## Running it

```
npm run mobile                            iPhone-class phone, 844 x 390, ratio 3
npm run mobile -- --device android        800 x 360, ratio 3
npm run mobile -- --device tablet         1180 x 820, ratio 2
npm run mobile -- --device all            the three in turn, one page at a time
npm run mobile -- --step ride,dismount    only those steps; the start always runs
```

Steps: `title`, `begin`, `words`, `walk`, `walk-look`, `jump`, `stomp`, `hook`, `ride`,
`dismount`, `chart`, `pause`, `beacon`, `turn`, `reload`, `words-all`. Captures go to
`shots/mobile/<device>/`. Any page error fails the step it happened in and the run.

Not built from spec section 8: the forced fallbacks (`--caps`), the processor throttle, the lost
context step, the settings step, the hidden page and browser gesture steps, and the PC smoke run
(use `npm run playtest` for the PC).

## How it works

- Fingers go through the browser's protocol (`Input.dispatchTouchEvent`), so the page gets
  trusted touch and pointer events. `touchStart` and `touchMove` list every finger that is down.
  `touchEnd` lists the fingers that LIFT; an empty list lifts all. Listing the fingers that
  stay down lifts the wrong one.
- Where to press comes from `ctx.debug.touch.layout()` and from the menu buttons' own boxes. A
  menu button that something covers fails the step.
- Limits run on the play clock (`tools/play-clock.mjs`): slow frames do not use them up.
- The debug API only shortens travel. A step line ends with `[debug help: ...]` when it was used.
  Run alone, `ride` and `dismount` get on the Waker through the debug API; in a full run `hook`
  does it with a tap.
- The word check reads the text in the page. Words drawn on a canvas (the chart, the compass)
  are not read.
- `reload` first goes to open sand: Continue moves a Caller saved beside a spire to clear ground
  on purpose (`safeSpot` in `src/core/save.js`), 16 m in one run.

## What it proves, and what it cannot

It proves the touch path with two fingers, the controls and menus at these sizes, the wording, the
start without pointer lock, the pause in portrait, and Continue.

It runs in desktop Chrome on this PC's graphics chip. So it says nothing about:

- the speed, heat or memory of a real phone, or its graphics driver;
- iOS Safari itself: its toolbars and gestures, sound and the silent switch, no fullscreen;
- how the controls feel under real thumbs.

## Owed on real devices

Ten minutes each on one recent iPhone, one mid-range Android phone and one tablet: a call, a ride,
the chart, a trip to another app and back, and landscape both ways round.

## Review views

`tools/views/mobile.json` holds three calm frames of the control art on a PC-size page:
`npm run shots -- --views tools/views/mobile.json --query=touch=1`.
