/**
 * Game flow entry points shared by the menus and main.js: start, pause, resume.
 * Menus import these; nothing here imports a system's internals.
 * @module game/flow
 */
import { FIRST_CAMP, heightAt } from '../world/heightfield.js';

/**
 * Start (or continue) the game on foot. Call from a user gesture so pointer lock works.
 * @param {import('../main.js').Ctx} ctx
 * @param {{ x?: number, z?: number, yaw?: number, continued?: boolean }} [opts]
 *   start position (defaults to First Camp) and facing
 */
export function startGame(ctx, opts = {}) {
  const p = ctx.state.player;
  const x = opts.x ?? FIRST_CAMP.x;
  const z = opts.z ?? FIRST_CAMP.z;
  p.position.set(x, heightAt(x, z), z);
  p.velocity.set(0, 0, 0);
  p.yaw = opts.yaw ?? FIRST_CAMP.yaw;
  p.onGround = true;
  p.stamina = 100;
  ctx.state.mode = 'foot';
  ctx.world.time.paused = false;
  ctx.systems.camera?.setMode('foot');
  ctx.input.requestLock();
  ctx.events.emit('game:start', { continued: !!opts.continued });
}

let modeBeforePause = 'foot';

/**
 * Pause gameplay (systems check `ctx.state.mode`). Releases pointer lock.
 * @param {import('../main.js').Ctx} ctx
 */
export function pauseGame(ctx) {
  const m = ctx.state.mode;
  if (m === 'paused' || m === 'title') return;
  modeBeforePause = m;
  ctx.state.mode = 'paused';
  ctx.world.time.paused = true;
  ctx.input.exitLock();
  ctx.events.emit('game:pause');
}

/**
 * Resume from pause. Call from a user gesture so pointer lock works. Play resumes only once
 * the lock is confirmed (browsers refuse a re-lock shortly after an Esc exit; the game then
 * stays paused and the next click tries again). With `?debug=1` it resumes at once, so
 * scripted runs work without a gesture.
 * @param {import('../main.js').Ctx} ctx
 * @returns {Promise<boolean>} true when play resumed
 */
export async function resumeGame(ctx) {
  if (ctx.state.mode !== 'paused') return false;
  const lock = ctx.input.requestLock();
  if (!ctx.debug && !(await lock)) return false;
  if (ctx.state.mode !== 'paused') return false; // something else changed the mode meanwhile
  ctx.state.mode = modeBeforePause;
  ctx.world.time.paused = false;
  ctx.events.emit('game:resume');
  return true;
}
