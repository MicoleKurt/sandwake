/**
 * Persistent player settings (localStorage) with per-key change listeners.
 * @module core/settings
 */

const STORAGE_KEY = 'sandwake.settings.v1';

/** Default values. Every key the game reads must be listed here. */
export const DEFAULT_SETTINGS = Object.freeze({
  /** 'low' | 'medium' | 'high' | 'ultra' | 'auto' */
  quality: 'auto',
  /** multiplier on the preset render scale, 0.5..1.5 */
  renderScale: 1,
  masterVolume: 0.8,
  musicVolume: 0.7,
  sfxVolume: 0.9,
  mouseSensitivity: 1,
  invertY: false,
  minimap: true,
  /** HUD scale, 0.8..1.4 (WP3) */
  hudScale: 1,
  /** 'system' | 'on' | 'off' (WP3) */
  reducedMotion: 'system',
  /** 'auto' | 'original' (WP3: which music source to prefer) */
  musicSource: 'auto',
});

/**
 * @typedef {Object} Settings
 * @property {(key: string) => any} get
 * @property {(key: string, value: any) => void} set  persists and notifies listeners
 * @property {(key: string, fn: (value: any, key: string) => void) => () => void} on
 *   listen to one key ('*' for all); returns an unsubscribe function
 * @property {() => void} reset  restore defaults
 * @property {(dt: number, t: number) => void} update
 * @property {() => void} dispose
 */

function load() {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * @param {import('../main.js').Ctx} _ctx
 * @returns {Settings}
 */
export function createSettingsSystem(_ctx) {
  /** @type {Record<string, any>} */
  const values = { ...DEFAULT_SETTINGS };
  const stored = load();
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in stored && typeof stored[key] === typeof DEFAULT_SETTINGS[key]) values[key] = stored[key];
  }
  /** @type {Map<string, Set<Function>>} */
  const listeners = new Map();

  function persist() {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(values));
    } catch {
      // Storage full or blocked: settings still apply for this session.
    }
  }

  function notify(key, value) {
    for (const k of [key, '*']) {
      const set = listeners.get(k);
      if (!set) continue;
      for (const fn of [...set]) fn(value, key);
    }
  }

  return {
    get: (key) => values[key],
    set(key, value) {
      if (values[key] === value) return;
      values[key] = value;
      persist();
      notify(key, value);
    },
    on(key, fn) {
      let set = listeners.get(key);
      if (!set) listeners.set(key, (set = new Set()));
      set.add(fn);
      return () => set.delete(fn);
    },
    reset() {
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (values[key] !== DEFAULT_SETTINGS[key]) {
          values[key] = DEFAULT_SETTINGS[key];
          notify(key, values[key]);
        }
      }
      persist();
    },
    update() {},
    dispose() {
      listeners.clear();
    },
  };
}
