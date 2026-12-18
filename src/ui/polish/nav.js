/**
 * Arrow-key focus model for menus and settings (spec section 4). Pure: no DOM.
 *
 * A model is a plain array of entries `{ kind, group, active? }`:
 *  - kind 'item'  : an entry in a menu list (group 'menu', 'side' or 'confirm')
 *  - kind 'tab'   : a settings tab (group 'tabs'; `active` marks the selected tab)
 *  - kind 'range' | 'radio' | 'toggle' | 'button' : a settings row (group 'rows')
 *
 * `next(model, index, key)` returns `{ index, op }`:
 *  - 'move'     focus model[index]
 *  - 'activate' focus and select model[index] (tabs)
 *  - 'native'   let the browser handle the key (slider steps, radio choice)
 *  - 'back'     return to the side-menu item that opened the panel
 *  - 'tabPrev' | 'tabNext'  switch settings tab
 *  - 'none'     swallow the key
 * Up and Down never change a value: they only ever move between entries.
 * @module ui/polish/nav
 */

/** Keys the model understands. */
export const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

const ROW = new Set(['range', 'radio', 'toggle', 'button']);

/** @typedef {{ kind: 'item'|'tab'|'range'|'radio'|'toggle'|'button', group?: string, active?: boolean }} Entry */
/** @typedef {{ index: number, op: 'move'|'activate'|'native'|'back'|'tabPrev'|'tabNext'|'none' }} Step */

/** Indices of the entries matching `pred`. @param {Entry[]} model @param {(e: Entry) => boolean} pred */
function where(model, pred) {
  const out = [];
  for (let i = 0; i < model.length; i++) if (pred(model[i])) out.push(i);
  return out;
}

/** Indices of the settings rows. @param {Entry[]} model */
export const rows = (model) => where(model, (e) => ROW.has(e.kind));

/** @param {number[]} list @param {number} at @param {number} d */
const wrap = (list, at, d) => list[(list.indexOf(at) + d + list.length) % list.length];

/**
 * @param {Entry[]} model @param {number} index current entry (-1 when nothing in the model has focus)
 * @param {string} key KeyboardEvent.key
 * @returns {Step}
 */
export function next(model, index, key) {
  const none = { index, op: /** @type {const} */ ('none') };
  const cur = model[index];
  if (!cur) {
    // Nothing focused yet: the first entry takes focus on any navigation key.
    return model.length ? { index: 0, op: 'move' } : none;
  }
  const tabs = where(model, (e) => e.kind === 'tab');
  const activeTab = tabs.find((i) => model[i].active) ?? tabs[0];
  const r = rows(model);

  if (cur.kind === 'item') {
    const group = where(model, (e) => e.kind === 'item' && e.group === cur.group);
    if (key === 'ArrowDown') return { index: wrap(group, index, 1), op: 'move' };
    if (key === 'ArrowUp') return { index: wrap(group, index, -1), op: 'move' };
    if (key === 'Home') return { index: group[0], op: 'move' };
    if (key === 'End') return { index: group[group.length - 1], op: 'move' };
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      if (cur.group === 'confirm') return { index: wrap(group, index, key === 'ArrowRight' ? 1 : -1), op: 'move' };
      if (key === 'ArrowRight') {
        if (activeTab !== undefined) return { index: activeTab, op: 'move' };
        if (r.length) return { index: r[0], op: 'move' };
      }
    }
    return none;
  }

  if (cur.kind === 'tab') {
    if (key === 'ArrowRight' || key === 'PageDown') return { index: wrap(tabs, index, 1), op: 'activate' };
    if (key === 'ArrowLeft' || key === 'PageUp') return { index: wrap(tabs, index, -1), op: 'activate' };
    if (key === 'Home') return { index: tabs[0], op: 'activate' };
    if (key === 'End') return { index: tabs[tabs.length - 1], op: 'activate' };
    if (key === 'ArrowDown' && r.length) return { index: r[0], op: 'move' };
    return none;
  }

  // A settings row.
  const at = r.indexOf(index);
  if (key === 'ArrowDown') return at < r.length - 1 ? { index: r[at + 1], op: 'move' } : none;
  if (key === 'ArrowUp') {
    if (at > 0) return { index: r[at - 1], op: 'move' };
    return activeTab !== undefined ? { index: activeTab, op: 'move' } : none;
  }
  if (key === 'Home') return { index: r[0], op: 'move' };
  if (key === 'End') return { index: r[r.length - 1], op: 'move' };
  if (key === 'PageUp') return { index, op: 'tabPrev' };
  if (key === 'PageDown') return { index, op: 'tabNext' };
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    if (cur.kind === 'range' || cur.kind === 'radio') return { index, op: 'native' };
    return key === 'ArrowLeft' ? { index, op: 'back' } : none;
  }
  return none;
}
