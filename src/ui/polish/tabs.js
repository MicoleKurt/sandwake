/**
 * Settings tab strip (spec 2.5): one group visible at a time, so nothing scrolls. Works on
 * whatever sections the settings form builds (no knowledge of their fields), with real
 * tablist / tab / tabpanel roles and a roving tabindex.
 * @module ui/polish/tabs
 */

let lastTab = 'Picture';
let uid = 0;

/** @param {HTMLElement} root the settings panel */
const sectionsOf = (root) => /** @type {HTMLElement[]} */ ([...root.querySelectorAll(':scope > section')]);

/**
 * Build the tab strip before the first section and show the remembered tab.
 * @param {HTMLElement} root
 */
export function enhanceSettings(root) {
  const sections = sectionsOf(root);
  if (!sections.length || root.querySelector(':scope > .sw-tabs')) return;
  const list = document.createElement('div');
  list.className = 'sw-tabs';
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', 'Settings');
  for (const sec of sections) {
    const name = sec.querySelector('h4')?.textContent?.trim() || `Group ${sections.indexOf(sec) + 1}`;
    const n = ++uid;
    sec.id ||= `sw-tabpanel-${n}`;
    sec.dataset.tab = name;
    sec.setAttribute('role', 'tabpanel');
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'sw-tab';
    tab.id = `sw-tab-${n}`;
    tab.dataset.tab = name;
    tab.textContent = name;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', sec.id);
    sec.setAttribute('aria-labelledby', tab.id);
    tab.addEventListener('click', () => selectTab(root, name, true));
    list.appendChild(tab);
  }
  sections[0].before(list);
  selectTab(root, sections.some((s) => s.dataset.tab === lastTab) ? lastTab : /** @type {string} */ (sections[0].dataset.tab), false);
}

/**
 * Show one tab. @param {HTMLElement} root @param {string} name @param {boolean} [focus]
 * @returns {HTMLElement|null} the tab button
 */
export function selectTab(root, name, focus = false) {
  let chosen = null;
  for (const sec of sectionsOf(root)) sec.classList.toggle('is-active', sec.dataset.tab === name);
  for (const tab of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('.sw-tab'))) {
    const on = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on) chosen = tab;
  }
  if (chosen) lastTab = name;
  if (chosen && focus) chosen.focus({ preventScroll: true });
  return chosen;
}

/** Step to the previous / next tab (wrapping). @param {HTMLElement} root @param {number} dir */
export function stepTab(root, dir) {
  const tabs = /** @type {HTMLElement[]} */ ([...root.querySelectorAll('.sw-tab')]);
  if (!tabs.length) return null;
  const i = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
  const t = tabs[(i + dir + tabs.length) % tabs.length];
  return selectTab(root, /** @type {string} */ (t.dataset.tab), true);
}

/** Remembered tab (Picture after a reset). @param {string} [name] */
export function rememberTab(name) {
  if (name) lastTab = name;
  return lastTab;
}
