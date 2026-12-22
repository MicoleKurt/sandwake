# Sandwake brand

The brand files live in `public/brand/`. Every SVG is written by hand; the PNGs are rendered
from them by `node tools/brand/build.mjs` (the installed Chrome or Edge through
playwright-core, no other dependency) and committed. `node tools/brand/preview.mjs` renders
review sheets (large and small sizes, dark and light grounds) into `shots/brand/`.
`tests/brand-assets.test.js` and `tests/brand-meta.test.js` keep the files honest.

## Concept: the wake in the sand

The mark is the Waker's back breaking the surface: a gold arc of seven ring segments rising
from one long sand line and going under it again, with a short faint line behind it, the
wake. The wordmark is a light, wide-spaced monoline SANDWAKE drawn as strokes. Warm sand and
gold on near-black. No teeth, eye, figure, planet, sun disc or emblem frame; no lettering,
symbol or imagery taken from any film, book or game.

## Mark (`logo-mark.svg`, viewBox 0 0 96 96)

Everything sits in a group moved up 8 units so the drawing is centred in its box.

| Part | Geometry | Paint |
|---|---|---|
| Arc | centre (48, 64), radius 28, from 188° to 352° over the top: `M20.27 67.9 A28 28 0 0 1 75.73 67.9`, length 80.1 | stroke 9, butt caps, `stroke-dasharray="9.56 2.2"` (seven segments, six gaps), gold gradient along x: #b8842f at x 20, #e8b860 at 48, #f6dc9a at 76 |
| Arc clip | the region above the dune line: dune path closed with `V0 H6 Z` | both ends of the arc are cut by the sand |
| Dune line | `M6 70 C26 70 40 60 54 58 C64 57 70 66 90 68` | Bone, stroke 2.5, round caps |
| Wake | `M62 76 C70 75.2 78 77 87 77` | Gold, stroke 1.75, round caps, opacity 0.6 |

Clear space: 12 units of the 96 box (one eighth of the mark's width) on every side.
Minimum size: 20 px for the full mark; below that use the favicon drawing.

## Wordmark (`wordmark.svg`, viewBox 0 0 830 124)

Strokes only, Bone, width 8, butt caps, miter joins (limit 10), cap height 100. The letters
sit in a group at (14, 12), clipped to the band y -4 to 104, so every pointed join (A apex,
N and W vertices, K arms) and every slanted stem end is cut flat at the cap line or the
baseline. Slanted strokes run 6 units past the band so the cut is clean.

| Letter | x | Path (letter space) |
|---|---|---|
| S | 0 | `M52 14 C44 4 32 0 26 0 C10 0 2 12 2 24 C2 40 14 46 28 50 C42 54 54 60 54 76 C54 90 42 100 28 100 C16 100 6 94 0 84` |
| A | 90 | `M-2.28 106 L38 0 L78.28 106 M14 68 H62` |
| N | 197 | `M0 100 V0 L70 100 V0` |
| D | 301 | `M0 0 H26 C54 0 68 22 68 50 C68 78 54 100 26 100 H0 Z` |
| W | 403 | `M-1.56 -6 L26 100 L52 22 L78 100 L105.56 -6` |
| A | 538 | as the first A |
| K | 648 | `M0 0 V100 M68.2 -6 L2 58 M22 40 L68.2 106` |
| E | 746 | `M54 0 H0 V100 H54 M0 50 H44` |

Optical spacing against the plan's even 34-unit gaps: A–N closed by 3 (the open top of A),
so N, D and W sit 3 left of the plan; W–A closed by 3 more (the open wedge between the
diagonals), so A, K and E sit 6 left. Drawn width 806, centred in the 830 box.

## Full logo (`logo.svg`, viewBox 0 0 880 330)

The mark at scale 2.3, placed at (329.6, -38.5) so the arc's top is at y 34 and the mark is
centred on x 440; the wordmark group at (39, 192), also centred on 440. Mark above, wordmark
below, about 50 units between the wake and the cap line. Transparent; drawn for dark grounds
only (this round).

## Icons

| File | Drawing |
|---|---|
| `favicon.svg` (copied to `public/favicon.svg`) | tab size: 64 box, Night rounded square (radius 14); arc radius 22.5 centred on (32, 45.5), stroke 11, three wide segments (`18.5 6.5`, offset -1.1 so the middle one is centred); dune line stroke 5; no wake. Five thin segments merged into one arc at 16 px; three stay apart |
| `icon-any.svg` | the full drawing for installed icons: 64 box, arc radius 21, stroke 8, five segments (`10 2.5`); dune line stroke 4 |
| `icon.svg` | 512 full bleed Night with a faint Ember glow, the mark at scale 4 (62% of the box wide), inside the maskable safe circle |
| `favicon-16.png`, `favicon-32.png` | from `favicon.svg`, transparent corners |
| `icon-192.png`, `icon-512.png` | from `icon-any.svg`, transparent corners |
| `apple-touch-icon.png` (180), `icon-maskable-512.png` | from `icon.svg`, opaque, square |
| `site.webmanifest` | name and short name Sandwake, `start_url` and `scope` `../`, `display` standalone with `display_override` `["fullscreen", "standalone"]`, orientation `any` (the portrait layout down to 360 px is supported), Night background and theme, icons 192, 512 and maskable 512 |

## Social card (`social-card.svg` → `social-card.png`, 1280×640)

The published `social-card.png` is made from an in-game picture (`docs/screenshots/hero.png`) with the
wordmark over it: `node tools/brand/card.mjs`. The drawn `social-card.svg` below is kept as the
plain alternative.

Night to Umber sky, an Ember glow centred at (800, 400), four dune ridges far to near
(Umber 3, Umber 2, Umber 1, Night) with thin Dune crest lines fading toward the viewer and a
Gold-deep crest on the nearest, a small segmented arc breaking the far ridge at the right
third with its wake, a soft vignette. The logo is 640 wide (centred, top at y 140), the line
"Call the Waker. Ride the Vael Erg." in the sans stack at 26 px, Dust, tracking 0.12em,
centred at y 412. Everything important sits inside an 80 px margin. Checked as a thumbnail
at 600, 320 and 160 px wide. A real in-game screenshot may replace the dune scene later;
keep the logo and line placement.

The page's `og:image` and `twitter:image` point at
`https://micolekurt.github.io/sandwake/brand/social-card.png`; `npm run check-release` fails
if that file is missing from `dist/` or is not 1280×640.

## Palette

| Name | Hex | Use |
|---|---|---|
| Night | #0e0a07 | ground, theme colour, icon ground |
| Umber 1, 2, 3 | #1a120b, #22170d, #2c1d10 | dune ridges and sky, far to near |
| Ember | #7a3d16 | horizon glow, at low alpha only |
| Bone | #f3ead8 | wordmark, dune line, main text |
| Dust | #c9bda6 | secondary text |
| Dune | #d9b77e | sand crests in the social card |
| Gold deep, Gold, Gold light | #b8842f, #e8b860, #f6dc9a | the arc gradient, progress line, accents |
| Wake teal | #58d6c4 | in-game accent only, never in the logo |

Contrast on Night (tested): Bone, Dust, Gold and Gold light are all above 7:1.

## Type

No font files, ever. The wordmark is drawn paths. Text uses the game's system stacks (from
`src/ui/styles.css`):

- Serif: `'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', 'URW Palladio L', P052, Georgia, serif`
- Sans: `'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', 'Noto Sans', Arial, sans-serif`

Labels and taglines: sans, wide tracking (0.12em to 0.18em). Never set the name SANDWAKE in
a font: use `wordmark.svg` or `logo.svg`.

## Light-ground logo (`logo-light.svg`, viewBox 0 0 880 330)

Same geometry as `logo.svg`, for light grounds (Bone or white paper, docs, slides): wordmark
and dune line in Night, arc gradient Ember (#7a3d16) to Gold deep (#b8842f), wake line
Ember at opacity 0.6. Never put the dark-ground `logo.svg` on a light ground, or this one
on Night.

## Do and do not

Do
- Use `logo.svg` on Night or on a dark, quiet part of a screenshot; `logo-light.svg` on a
  light ground.
- Keep the clear space; scale the files, never redraw them.
- Use the mark alone where the name is already shown (favicon, loading screen progress).

Do not
- Recolour the arc, put the wake teal in it, or add a sun, eye, teeth or a figure.
- Stretch, outline, shadow or rotate the logo; set the dark-ground files on a light ground.
- Set the name in a font, or crowd the mark into a frame or badge.

## Files

`public/brand/`: `logo.svg`, `logo-light.svg`, `logo-mark.svg`, `wordmark.svg`, `favicon.svg`,
`icon-any.svg`, `icon.svg`, `social-card.svg`, `favicon-16.png`, `favicon-32.png`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`,
`icon-maskable-512.png`, `social-card.png`, `site.webmanifest`. `public/favicon.svg` (copy).
Tools: `tools/brand/render.mjs` (browser launch and render helpers), `tools/brand/build.mjs`
(PNGs and the favicon copy), `tools/brand/preview.mjs` (review sheets),
`tools/brand/shoot-title.mjs` (title screen captures after the hand-over).

In the game the title screen carries the same lockup inline in `index.html` (`#title .brand
svg.sw-brand-logo`): the paths of `logo.svg` with the mark moved flush left over the S
(translate 25.2 instead of 329.6, viewBox 30 38 816 262) for the left-aligned title.
