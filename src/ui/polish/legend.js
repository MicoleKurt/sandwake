/**
 * Key legend bar (spec 2.3, 2.4): `[up][down] Choose   [Enter] Select`, drawn with the shared
 * key cap. Decorative (aria-hidden); shown only in keys modality by CSS.
 * @module ui/polish/legend
 */

/**
 * @typedef {{ keys: string[], label: string, cls?: string }} LegendItem
 * @param {LegendItem[]} items @param {string} [cls]
 * @returns {HTMLParagraphElement}
 */
export function buildLegend(items, cls = '') {
  const p = document.createElement('p');
  p.className = `legend ${cls}`.trim();
  p.setAttribute('aria-hidden', 'true');
  for (const it of items) {
    const span = document.createElement('span');
    span.className = `legend-item ${it.cls ?? ''}`.trim();
    for (const k of it.keys) {
      const kbd = document.createElement('kbd');
      kbd.textContent = k;
      if (k.length > 1) kbd.className = 'wide';
      span.appendChild(kbd);
    }
    const label = document.createElement('span');
    label.className = 'legend-label';
    label.textContent = it.label;
    span.appendChild(label);
    p.appendChild(span);
  }
  return p;
}

/** Title-menu legend. */
export const TITLE_LEGEND = [
  { keys: ['\u2191', '\u2193'], label: 'Choose', cls: 'arrows' },
  { keys: ['Enter'], label: 'Select', cls: 'arrows' },
];

/** Pause legend: Esc always; arrows only in keys modality (class `arrows`). */
export const PAUSE_LEGEND = [
  { keys: ['Esc'], label: 'Resume', cls: 'esc esc-resume' },
  { keys: ['Esc'], label: 'Back', cls: 'esc esc-back' },
  { keys: ['\u2191', '\u2193'], label: 'Choose', cls: 'arrows' },
  { keys: ['Enter'], label: 'Select', cls: 'arrows' },
];
