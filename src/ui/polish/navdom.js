/**
 * DOM adapter for the arrow-key model in `nav.js`: reads where focus is, builds the model
 * for that place and applies the step. Called from the menus' keydown handler only.
 * @module ui/polish/navdom
 */
import { NAV_KEYS, next } from './nav.js';
import { selectTab, stepTab } from './tabs.js';

/** @param {Element} n */
const usable = (n) => !(/** @type {any} */ (n).disabled) && !(/** @type {HTMLElement} */ (n).hidden) && /** @type {HTMLElement} */ (n).offsetParent !== null;

/** The element that takes focus for one settings row. @param {HTMLElement} row */
function rowTarget(row) {
  const radios = /** @type {HTMLInputElement[]} */ ([...row.querySelectorAll('input[type="radio"]')]).filter(usable);
  if (radios.length) return radios.find((r) => r.checked) ?? radios[0];
  return /** @type {HTMLElement|null} */ ([...row.querySelectorAll('input, button')].find(usable) ?? null);
}

/** @param {HTMLElement} row @param {HTMLElement} target */
function rowKind(row, target) {
  if (target instanceof HTMLInputElement) {
    if (target.type === 'range') return 'range';
    if (target.type === 'radio') return 'radio';
    if (target.type === 'checkbox') return 'toggle';
  }
  return 'button';
}

/**
 * Handle an arrow / Home / End / Page key inside the title menu or the dialog.
 * @param {KeyboardEvent} e
 * @param {{ menu: HTMLElement, panel: HTMLElement|null, side: HTMLElement|null, onMove?: () => void }} where
 *   `menu`: the list that owns focus when nothing else does (title nav or the dialog's side nav)
 * @returns {boolean} true when the key was handled here
 */
export function navigate(e, where) {
  if (!NAV_KEYS.has(e.key)) return false;
  const a = /** @type {HTMLElement|null} */ (document.activeElement);
  /** @type {HTMLElement[]} */
  const els = [];
  /** @type {import('./nav.js').Entry[]} */
  const model = [];
  const confirm = a?.closest?.('.confirm');
  const panel = where.panel && !where.panel.hidden ? where.panel : null;
  const inPanel = !!(panel && a && panel.contains(a) && !confirm);

  if (confirm) {
    for (const b of confirm.querySelectorAll('button')) if (usable(b)) {
      els.push(/** @type {HTMLElement} */ (b));
      model.push({ kind: 'item', group: 'confirm' });
    }
  } else if (inPanel && panel) {
    for (const t of panel.querySelectorAll('.sw-tab')) {
      els.push(/** @type {HTMLElement} */ (t));
      model.push({ kind: 'tab', group: 'tabs', active: t.getAttribute('aria-selected') === 'true' });
    }
    const scope = panel.querySelector(':scope > section.is-active') ?? panel;
    for (const row of /** @type {NodeListOf<HTMLElement>} */ (scope.querySelectorAll('.field'))) {
      if (!usable(row)) continue;
      const t = rowTarget(row);
      if (!t) continue;
      els.push(t);
      model.push({ kind: /** @type {any} */ (rowKind(row, t)), group: 'rows' });
    }
  } else {
    for (const b of where.menu.querySelectorAll('button')) if (usable(b)) {
      els.push(/** @type {HTMLElement} */ (b));
      model.push({ kind: 'item', group: 'menu' });
    }
    // With a panel open, Right enters it: offer its tabs (or first row) to the model.
    if (panel) {
      const tab = panel.querySelector('.sw-tab[aria-selected="true"]');
      if (tab && usable(tab)) {
        els.push(/** @type {HTMLElement} */ (tab));
        model.push({ kind: 'tab', group: 'tabs', active: true });
      } else {
        const row = [...panel.querySelectorAll('.field')].find(usable);
        const t = row && rowTarget(/** @type {HTMLElement} */ (row));
        if (t) {
          els.push(t);
          model.push({ kind: /** @type {any} */ (rowKind(/** @type {HTMLElement} */ (row), t)), group: 'rows' });
        }
      }
    }
  }
  if (!els.length) return false;

  let i = a ? els.indexOf(a) : -1;
  // A radio that is not its group's stop (clicked): treat it as its row.
  if (i < 0 && a instanceof HTMLInputElement && a.type === 'radio') i = els.findIndex((n) => n instanceof HTMLInputElement && n.name === a.name);
  const step = next(model, i, e.key);
  if (step.op === 'native') return true;
  e.preventDefault();
  const target = els[step.index];
  switch (step.op) {
    case 'move':
      if (target && target !== a) {
        target.focus({ preventScroll: true });
        where.onMove?.();
      }
      break;
    case 'activate':
      if (target && panel) {
        selectTab(panel, /** @type {string} */ (target.dataset.tab), true);
        where.onMove?.();
      }
      break;
    case 'tabPrev':
    case 'tabNext':
      if (panel && stepTab(panel, step.op === 'tabNext' ? 1 : -1)) where.onMove?.();
      break;
    case 'back': {
      const back = /** @type {HTMLElement|null} */ (where.side?.querySelector('[aria-current="true"]') ?? null);
      if (back) {
        back.focus({ preventScroll: true });
        where.onMove?.();
      }
      break;
    }
    default:
      break;
  }
  return true;
}
