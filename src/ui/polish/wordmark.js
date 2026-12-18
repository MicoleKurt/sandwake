/**
 * The SANDWAKE wordmark (spec 2.3 and build item 2): flat bone letters, one asymmetric dune
 * rising through the feet of N, D and W (long windward slope from the left, crest under the
 * W, short steep slip face before the second A), a crest hairline and the teal wake line under it.
 * Built as a string so the static HTML can carry the same markup later.
 * @module ui/polish/wordmark
 */

/** x of the dune crest (under the W) and of the slip face's foot (the A after it), in
 * wordmark units, before measuring: the authored defaults. */
export const CREST_X = 672;
export const SLIP_END_X = 742;

/**
 * Top of the sand (viewBox 0 0 1200 240, baseline 170): a long windward slope from the left,
 * the crest under the W, then a steep slip face that is back below the baseline (and the
 * serifs) by `slipEnd`, so S, A, K and E stand whole and only N, D and W are buried.
 * @param {number} [crest] @param {number} [slipEnd]
 */
export function duneProfile(crest = CREST_X, slipEnd = SLIP_END_X) {
  const c = crest;
  const e = Math.max(c + 34, slipEnd);
  const f = (n) => n.toFixed(1);
  return `M-40 178 C200 176 430 168 ${f(c - 112)} 150 S${f(c - 14)} 137 ${f(c + 10)} 139 C${f(c + 22)} 141 ${f(e - 12)} 172 ${f(e)} 176 S1100 178 1240 180`;
}

/** The authored profile. */
export const DUNE = duneProfile();
/** Everything above the sand: the visible part of the letters. @param {string} d */
const above = (d) => `${d} V-120 H-40 Z`;
const ABOVE = above(DUNE);

/** @returns {string} the wordmark SVG markup */
export function wordmarkSvg() {
  return `<svg class="logo sw-wordmark" viewBox="0 0 1200 240" aria-hidden="true" focusable="false">
<defs>
<linearGradient id="sw-wm-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7f0e2"/><stop offset="1" stop-color="#e9dfcc"/></linearGradient>
<linearGradient id="sw-wm-crest" gradientUnits="userSpaceOnUse" x1="120" y1="0" x2="1080" y2="0"><stop offset="0" stop-color="#f3ead8" stop-opacity="0"/><stop offset=".45" stop-color="#f3ead8" stop-opacity=".75"/><stop offset="1" stop-color="#f3ead8" stop-opacity="0"/></linearGradient>
<linearGradient id="sw-wm-wake" gradientUnits="userSpaceOnUse" x1="160" y1="0" x2="1120" y2="0"><stop offset="0" stop-color="#58d6c4" stop-opacity="0"/><stop offset=".3" stop-color="#58d6c4" stop-opacity="1"/><stop offset=".85" stop-color="#58d6c4" stop-opacity="1"/><stop offset="1" stop-color="#58d6c4" stop-opacity="0"/></linearGradient>
<filter id="sw-wm-grit" x="-5%" y="-20%" width="110%" height="140%"><feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves="2" seed="7" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="2" xChannelSelector="R" yChannelSelector="G"/></filter>
<pattern id="sw-wm-grain" width="1.45" height="1.45" patternUnits="userSpaceOnUse"><circle cx=".72" cy=".72" r=".6" fill="#fff"/></pattern>
<mask id="sw-wm-dune" maskUnits="userSpaceOnUse" x="-60" y="-60" width="1320" height="360">
<g class="sw-wm-sand"><path filter="url(#sw-wm-grit)" fill="#fff" d="${ABOVE}"/><path fill="url(#sw-wm-grain)" transform="translate(0 5)" d="${ABOVE}"/></g>
</mask>
</defs>
<text class="word" x="600" y="170" text-anchor="middle" textLength="1060" lengthAdjust="spacing" font-size="150" font-weight="400" fill="url(#sw-wm-fill)" mask="url(#sw-wm-dune)">SANDWAKE</text>
<g class="sw-wm-sand">
<path class="crest" d="${DUNE}" fill="none" stroke="url(#sw-wm-crest)" stroke-width="1.25" vector-effect="non-scaling-stroke"/>
<path class="wake" d="${DUNE}" transform="translate(0 9)" fill="none" stroke="url(#sw-wm-wake)" stroke-opacity=".45" stroke-width="1.25" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/>
</g>
</svg>`;
}

/**
 * Put the wordmark into `.brand` next to the static logo (which stays for the no-polish
 * look) and move the dune so its crest sits under the W as the browser's serif set it.
 * @param {HTMLElement|null} brand
 * @returns {SVGSVGElement|null}
 */
export function mountWordmark(brand) {
  if (!brand) return null;
  let svg = /** @type {SVGSVGElement|null} */ (brand.querySelector('.sw-wordmark'));
  if (!svg) {
    const old = brand.querySelector('.logo');
    const tpl = document.createElement('template');
    tpl.innerHTML = wordmarkSvg();
    svg = /** @type {SVGSVGElement} */ (tpl.content.firstElementChild);
    if (old) old.after(svg);
    else brand.prepend(svg);
  }
  placeDune(svg);
  return svg;
}

/**
 * Fit the sand to the letters as the browser's serif set them: crest under the W (index 4),
 * slip face back below the baseline before the A that follows (index 5). Safe to call again
 * (fonts loading late). @param {SVGSVGElement} svg
 */
export function placeDune(svg) {
  try {
    const text = /** @type {SVGTextElement} */ (svg.querySelector('text'));
    const a = text.getStartPositionOfChar(4).x;
    const b = text.getEndPositionOfChar(4).x;
    const nextA = text.getStartPositionOfChar(5).x;
    if (![a, b, nextA].every(Number.isFinite) || b <= a) return;
    const crest = Math.max(CREST_X - 60, Math.min(CREST_X + 60, (a + b) / 2));
    // The A's left serif reaches a little before its advance origin.
    const slipEnd = Math.max(crest + 34, Math.min(crest + 140, nextA - 2));
    const d = duneProfile(crest, slipEnd);
    for (const p of svg.querySelectorAll('.sw-wm-sand path')) {
      p.setAttribute('d', p.closest('mask') ? above(d) : d);
    }
  } catch {
    /* not rendered yet (hidden title): keep the authored position */
  }
}
