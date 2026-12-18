/**
 * Tiny synchronous event bus (PLAN 6.3 lists the event names).
 * @module core/events
 */

/**
 * @typedef {Object} EventBus
 * @property {(name: string, fn: (payload?: any) => void) => () => void} on
 *   subscribe; returns an unsubscribe function
 * @property {(name: string, fn: (payload?: any) => void) => () => void} once
 *   subscribe for a single call
 * @property {(name: string, payload?: any) => void} emit  call listeners synchronously
 */

/**
 * Create an event bus. Emitting does not allocate; listener lists are copied on change so
 * listeners may unsubscribe while an event is being emitted.
 * @returns {EventBus}
 */
export function createEvents() {
  /** @type {Map<string, Array<(payload?: any) => void>>} */
  const map = new Map();

  function on(name, fn) {
    const list = map.get(name);
    map.set(name, list ? [...list, fn] : [fn]);
    return () => {
      const cur = map.get(name);
      if (!cur) return;
      const next = cur.filter((f) => f !== fn);
      if (next.length) map.set(name, next);
      else map.delete(name);
    };
  }

  function once(name, fn) {
    const off = on(name, (payload) => {
      off();
      fn(payload);
    });
    return off;
  }

  function emit(name, payload) {
    const list = map.get(name);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      try {
        list[i](payload);
      } catch (err) {
        console.error(`[events] listener for "${name}" failed`, err);
      }
    }
  }

  return { on, once, emit };
}
