/**
 * Debug flags for the loading screen (docs/specs/loading.md L8). Pure.
 *
 *   ?loadhold=N   hold the screen at N percent (label of the stage N falls in); the game is
 *                 not booted
 *   ?loadstep=id  override the label with that stage's
 *   ?loadfail=k   show a failure panel: nogl | fetch | lost | error | timeout
 *   ?loadwait=1   with loadhold: the shader-compile wait (its step line and the first-visit hint)
 * @module ui/loading/flags
 */
import { STAGES, stageAtPercent, stageById, BAKE_WAIT_LABEL, HINTS } from './stages.js';

export const FAIL_KINDS = Object.freeze(['nogl', 'fetch', 'lost', 'error', 'timeout']);

/**
 * @param {string} search location.search
 * @returns {{ hold: number|null, step: string|null, fail: string|null, wait: boolean }}
 */
export function parseFlags(search) {
  const p = new URLSearchParams(search || '');
  let hold = null;
  if (p.has('loadhold')) {
    const n = Number(p.get('loadhold'));
    if (Number.isFinite(n)) hold = Math.max(0, Math.min(100, Math.round(n)));
  }
  const s = p.get('loadstep');
  const step = s && stageById(s) ? s : null;
  const f = p.get('loadfail');
  const fail = f && FAIL_KINDS.includes(f) ? f : null;
  const wait = p.get('loadwait') === '1';
  return { hold, step, fail, wait };
}

/**
 * What a held screen shows.
 * @param {{ hold: number|null, step: string|null, wait?: boolean }} flags
 * @returns {{ percent: number, stageId: string|null, label: string, hint: string }}
 */
export function heldView(flags) {
  const percent = flags.hold ?? 0;
  if (flags.wait && percent < 100) return { percent, stageId: 'textures', label: BAKE_WAIT_LABEL, hint: HINTS.first };
  const st = flags.step ? stageById(flags.step) : stageAtPercent(percent, STAGES);
  return { percent, stageId: st ? st.id : null, label: st ? st.label : 'Ready', hint: '' };
}
