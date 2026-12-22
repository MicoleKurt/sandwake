/**
 * Touch wording for prompts and hints (docs/specs/mobile.md 2.8). In touch mode no prompt
 * may name a key, the mouse, a click or a wheel. `key` is never changed: the HUD uses it to
 * choose the hold ring, and `mobile.css` hides the key caps.
 * @module touch/prompts
 */

/**
 * Rows of the wording table: matched on `key` and the original text.
 * `control` names the on-screen control the prompt is about ('stick' or a button id).
 * @type {ReadonlyArray<{ key: string, from: string, text: string, control: string|null, swipe?: boolean }>}
 */
export const TOUCH_PROMPTS = Object.freeze([
  { key: '', from: 'Move the mouse — look around', text: 'Drag on the right — look around', control: null, swipe: true },
  { key: 'W A S D', from: 'Move', text: 'Left stick — move', control: 'stick' },
  { key: 'Shift', from: 'Run', text: 'Push the stick all the way — run', control: 'stick' },
  { key: 'C', from: 'Walk with uneven steps', text: 'Push the stick lightly — walk with uneven steps', control: 'stick' },
  { key: 'F', from: 'Hold — stomp to call', text: 'Hold Stomp — call the Waker', control: 'horn' },
  { key: 'F', from: 'Stomping', text: 'Stomping', control: 'horn' },
  { key: 'E', from: 'Throw the hooks', text: 'Tap Hook — throw the hooks', control: 'use' },
  { key: 'W S', from: 'Speed', text: 'Stick up or down — speed', control: 'stick' },
  { key: 'A D', from: 'Steer', text: 'Stick left or right — steer', control: 'stick' },
  { key: 'Shift', from: 'Surge', text: 'Hold Surge', control: 'surge' },
  { key: 'Space', from: 'Breach', text: 'Tap Breach', control: 'breach' },
  { key: 'M', from: 'Map', text: 'Tap the small map — open the chart', control: 'map' },
  { key: 'S', from: 'Slow down', text: 'Pull the stick down — slow down', control: 'stick' },
  { key: 'E', from: 'Dismount. Hold A or D to choose the side', text: 'Tap Dismount. Stick left or right picks the side', control: 'use' },
  { key: 'E', from: 'Hold — wake the spire', text: 'Hold Wake — wake the spire', control: 'use' },
]);

/** Toasts that name a key, and what they say in touch mode. @type {Readonly<Record<string, string>>} */
export const TOUCH_TOASTS = Object.freeze({
  'Walking (C to jog)': 'Walking. Push the stick further to jog.',
  'Jogging (C to walk)': 'Jogging. Push the stick lightly to walk.',
});

/** Touch wording of a toast; any other toast is unchanged. @param {string} text */
export const touchToast = (text) => (Object.prototype.hasOwnProperty.call(TOUCH_TOASTS, text) ? TOUCH_TOASTS[text] : text);

/** The control a bare key stands for, for prompts the table does not list. */
const KEY_CONTROL = Object.freeze({
  E: 'use',
  F: 'horn',
  Space: 'jump',
  Shift: 'stick',
  M: 'map',
  'W A S D': 'stick',
  'W S': 'stick',
  'A D': 'stick',
  S: 'stick',
});

/**
 * Touch wording of a prompt.
 * @param {{ id?: string, key?: string, text?: string }} p a `ui:prompt` payload
 * @returns {{ text: string, control: string|null, swipe: boolean }}
 */
export function touchPrompt(p) {
  const key = p?.key ?? '';
  const text = p?.text ?? '';
  for (const row of TOUCH_PROMPTS) {
    if (row.key === key && row.from === text) return { text: row.text, control: row.control, swipe: !!row.swipe };
  }
  return { text, control: KEY_CONTROL[key] ?? null, swipe: false };
}
