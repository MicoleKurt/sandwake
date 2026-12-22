/**
 * The worker tap (docs/specs/loading.md L3.2): before any system is created, `window.Worker`
 * is replaced by a subclass that counts the messages each worker script sends back (read
 * only: it adds a listener, never changes a message). The loading screen follows the Caller's
 * head bake this way without a hook in its module. A plain `error` event (not a script error
 * with a message) is a script that failed to load: counted as `failed`, so the loading screen
 * can show the download panel instead of waiting for a cap. `restore()` puts the original back.
 * @module core/preload-workers
 */

/**
 * @typedef {Object} WorkerTap
 * @property {(match: string) => { created: number, messages: number, final: boolean, failed: number }} stats
 *   totals over every worker whose script URL contains `match`
 * @property {() => void} restore
 */

/**
 * @param {any} [scope] the global object (tests pass a fake)
 * @returns {WorkerTap}
 */
export function tapWorkers(scope = globalThis) {
  const Original = scope.Worker;
  /** @type {{ url: string, messages: number, final: boolean, failed: number }[]} */
  const seen = [];
  const noop = {
    stats: () => ({ created: 0, messages: 0, final: false, failed: 0 }),
    restore() {},
  };
  if (typeof Original !== 'function') return noop;

  class TappedWorker extends Original {
    /** @param {string|URL} url @param {any} [opts] */
    constructor(url, opts) {
      super(url, opts);
      const rec = { url: String(url), messages: 0, final: false, failed: 0 };
      seen.push(rec);
      try {
        this.addEventListener('message', (/** @type {MessageEvent} */ e) => {
          rec.messages++;
          if (e && e.data && typeof e.data === 'object' && e.data.final === true) rec.final = true;
        });
        this.addEventListener('error', (/** @type {any} */ e) => {
          if (!e || !e.message) rec.failed++;
        });
      } catch {
        /* a worker without events: nothing to count */
      }
    }
  }
  scope.Worker = TappedWorker;
  let restored = false;

  return {
    stats(match) {
      const out = { created: 0, messages: 0, final: false, failed: 0 };
      for (const r of seen) {
        if (!r.url.includes(match)) continue;
        out.created++;
        out.messages += r.messages;
        out.final = out.final || r.final;
        out.failed += r.failed;
      }
      return out;
    },
    restore() {
      if (restored) return;
      restored = true;
      if (scope.Worker === TappedWorker) scope.Worker = Original;
    },
  };
}
