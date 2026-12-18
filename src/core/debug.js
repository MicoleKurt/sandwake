/**
 * Debug API and overlay, enabled with `?debug=1` (PLAN 5).
 *
 * Exposes `window.__sandwake = ctx` and `ctx.debug` with:
 *   teleport(x, z)   move the player (starts the game if still on the title screen)
 *   setTime(t)       set the day fraction (0.25 sunrise, 0.5 noon, 0.75 sunset)
 *   storm(d, w)      start a storm lasting d seconds (default 75) after w seconds of warning
 *                    (default 0: at once; with a warning the wind rises and the wall rolls in)
 *   summon({distance}) spawn a Waker on sand (default 150 m) heading for the player
 *   mount()          mount instantly (spawns a circling Waker 30 m away if none)
 *   lightAll()       light every Beacon Spire (ignitions, then the finale)
 * The ride and beacon systems may also assign these directly; the versions here forward
 * to them so they work whichever runs first.
 * The overlay shows fps, terrain tiles, position, surface and region.
 * @module core/debug
 */
import { startGame } from '../game/flow.js';

/**
 * @param {import('../main.js').Ctx} ctx
 * @returns {null | { teleport: (x: number, z: number) => void, setTime: (t: number) => void,
 *   storm: (duration?: number, warning?: number) => void, summon: (opts?: { distance?: number }) => boolean, mount: () => void, lightAll: () => void,
 *   update: (rawDt: number) => void, dispose: () => void }}
 */
export function createDebug(ctx) {
  const params = new URLSearchParams(window.location.search);
  if (params.get('debug') !== '1') return null;

  const el = document.createElement('pre');
  el.id = 'sandwake-debug';
  Object.assign(el.style, {
    position: 'fixed',
    left: '8px',
    top: '8px',
    margin: '0',
    padding: '6px 8px',
    font: '11px/1.35 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    color: '#f4ead8',
    background: 'rgba(20, 14, 10, 0.55)',
    borderRadius: '4px',
    pointerEvents: 'none',
    zIndex: '50',
    whiteSpace: 'pre',
  });
  document.body.appendChild(el);

  let frames = 0;
  let acc = 0;
  let fps = 0;
  let textTimer = 0;

  const api = {
    teleport(x, z) {
      if (ctx.state.mode === 'title') {
        startGame(ctx, { x, z });
        return;
      }
      const p = ctx.state.player;
      const g = ctx.systems?.scatter?.groundAt?.(x, z) ?? ctx.world.heightAt(x, z);
      p.position.set(x, Math.max(g, ctx.world.heightAt(x, z)) + 0.2, z);
      p.velocity.set(0, 0, 0);
      ctx.events.emit('player:teleport', { x, z });
    },
    setTime(t) {
      ctx.world.time.t = ((t % 1) + 1) % 1;
    },
    storm(duration = 75, warning = 0) {
      const weather = ctx.systems.world?.weather;
      if (weather?.triggerStorm) weather.triggerStorm(duration, warning);
      else ctx.events.emit('debug:storm');
    },
    /** @param {{ distance?: number }} [opts] @returns {boolean} */
    summon(opts) {
      return ctx.systems.ride?.summonNow ? ctx.systems.ride.summonNow(opts) : false;
    },
    mount() {
      ctx.systems.ride?.mountNow?.();
    },
    lightAll() {
      // Lights every unlit spire through the beacon system (ignitions, then the finale).
      ctx.systems.beacons?.lightAll();
    },
    update(rawDt) {
      frames++;
      acc += rawDt;
      if (acc >= 0.5) {
        fps = frames / acc;
        frames = 0;
        acc = 0;
      }
      textTimer -= rawDt;
      if (textTimer > 0) return;
      textTimer = 0.2;
      const p = ctx.state.player.position;
      const terrain = ctx.systems.world?.terrain?.stats;
      const region = ctx.world.regionAt(p.x, p.z);
      el.textContent =
        `fps ${fps.toFixed(0)}  quality ${ctx.quality.preset}${ctx.quality.auto ? ' (auto)' : ''}\n` +
        `tiles ${terrain ? `${terrain.visible}/${terrain.tiles} pending ${terrain.pending}` : '-'}  ` +
        `particles ${ctx.systems.particles?.count ?? 0}\n` +
        `pos ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}  ${ctx.state.player.surface}\n` +
        `region ${region.name}  time ${ctx.world.time.t.toFixed(3)}  mode ${ctx.state.mode}`;
    },
    dispose() {
      el.remove();
    },
  };
  window.__sandwake = ctx;
  return api;
}
