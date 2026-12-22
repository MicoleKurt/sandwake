/**
 * Glyphs for the on-screen controls: original shapes, drawn here as SVG path data on a
 * 24 x 24 grid (stroked hairlines in the interface's ink colour; no image files).
 * @module touch/icons
 */

/** @type {Record<string, { paths: string[], fill?: string[] }>} */
export const ICONS = Object.freeze({
  // A figure's leap: a chevron lifting off a ground line.
  jump: { paths: ['M5 13.5 12 6l7 7.5', 'M8.5 19h7'] },
  // The Waker clearing the sand: a tall arc over a low wave.
  breach: { paths: ['M6.5 16C7 8.5 10 4.5 12.5 4.5S17 8 17.5 16', 'M3 19c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0'] },
  // The call: a boot coming down, and the ground answering in two arcs.
  stomp: { paths: ['M8.5 3.5v7L7 13.5h10.5c0-2-1.5-2.7-5-3.5V3.5', 'M7.5 17c3 1.3 6.5 1.3 9.5 0', 'M4.5 19.5c4.7 2.2 10.8 2.2 15.5 0'] },
  // Speed: two forward chevrons.
  surge: { paths: ['M5 6l6.5 6L5 18', 'M12.5 6 19 12l-6.5 6'] },
  // The spire's diamond (hook, dismount and wake all act on what is in front of you).
  use: { paths: ['M12 3.5 19.5 12 12 20.5 4.5 12Z'], fill: ['M12 9.2 14.5 12 12 14.8 9.5 12Z'] },
  // A call rolling outwards: three widening arcs.
  roar: { paths: ['M6 9.5c1.6 1.5 1.6 3.5 0 5', 'M10.5 6.5c3.2 3.2 3.2 7.8 0 11', 'M15 3.5c4.8 5 4.8 12 0 17'] },
  // Camera framing: corner brackets around a point.
  view: { paths: ['M4 9V5.5h4', 'M16 5.5h4V9', 'M20 15v3.5h-4', 'M8 18.5H4V15'], fill: ['M12 10.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2Z'] },
  pause: { paths: ['M9 6v12', 'M15 6v12'] },
  // Photo mode: a frame with a horizon and a sun.
  photo: { paths: ['M4 6.5h16v11H4Z', 'M4 15l4.5-3.5 3.5 2.5 3-2 5 3'], fill: ['M15.5 8.6a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z'] },
  // A folded chart with a marked spot.
  map: { paths: ['M4 6.5 9 4.5l6 2 5-2v13l-5 2-6-2-5 2Z', 'M9 4.5v13', 'M15 6.5v13'] },
  close: { paths: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'] },
  // Centre on the Caller: a ring with four ticks.
  centre: { paths: ['M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z', 'M12 3v3', 'M12 18v3', 'M3 12h3', 'M18 12h3'] },
  // Turn the phone: a tilted frame and a turning arrow.
  turn: { paths: ['M8.5 4h7v16h-7Z', 'M3.5 9.5C4 6.5 5.5 5 7 4.5', 'M3 6.5l.5 3 3-.5', 'M20.5 14.5c-.5 3-2 4.500-3.5 5', 'M21 17.500l-.5-3-3 .5'] },
});

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Build an inline SVG element for a glyph.
 * @param {string} name key of `ICONS`
 * @returns {SVGSVGElement}
 */
export function iconEl(name) {
  const svg = /** @type {SVGSVGElement} */ (document.createElementNS(SVG_NS, 'svg'));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'tc-icon');
  const def = ICONS[name];
  if (!def) return svg;
  for (const d of def.paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('class', 'tc-stroke');
    svg.appendChild(p);
  }
  for (const d of def.fill ?? []) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('class', 'tc-fill');
    svg.appendChild(p);
  }
  return svg;
}
