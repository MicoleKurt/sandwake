/**
 * The player's own music (WP3): `music/soundtrack.mp3` if present on the player's machine
 * (the folder is git-ignored, never distributed), or a file chosen with "Use my own music…"
 * and kept in IndexedDB. Streams through an `HTMLAudioElement` into the user bus; audio.js
 * crossfades it with the score. Pure helpers (credit line, source choice, probe decision,
 * crossfade law) are named exports for the tests.
 * @module audio/userTrack
 */

/** Longest file name shown in the credit line. */
export const CREDIT_NAME_MAX = 60;

/** Warn (but allow) above this size, bytes. */
export const LARGE_FILE = 150 * 1024 * 1024;

/** Relative URL probed for a local track. */
export const PROBE_PATH = 'music/soundtrack.mp3';

/**
 * Clean a file name for display: trims, strips control characters, truncates to 60 + "…".
 * @param {string} name
 * @returns {string}
 */
export function cleanName(name) {
  // eslint-disable-next-line no-control-regex
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  return s.length > CREDIT_NAME_MAX ? `${s.slice(0, CREDIT_NAME_MAX)}…` : s;
}

/**
 * The on-screen credit for a player-supplied track (PLAN 3.9, exact wording).
 * @param {string} name file name
 * @returns {string}
 */
export function creditLine(name) {
  return `Music: ${cleanName(name)} — supplied by the player. © its respective owners. Not distributed with Sandwake.`;
}

/**
 * Which music plays: the score when the setting asks for it, else a stored file, else the
 * probed local file, else the score.
 * @param {{setting: 'auto'|'original', hasStored: boolean, hasProbe: boolean}} s
 * @returns {'original'|'stored'|'probe'}
 */
export function chooseSource({ setting, hasStored, hasProbe }) {
  if (setting === 'original') return 'original';
  if (hasStored) return 'stored';
  if (hasProbe) return 'probe';
  return 'original';
}

/**
 * Accept a probe response only if it is OK and not a text document (dev servers answer
 * missing files with index.html).
 * @param {{ok: boolean, contentType?: string|null}} r
 * @returns {boolean}
 */
export function probeAccepts({ ok, contentType }) {
  return !!ok && !String(contentType ?? '').toLowerCase().startsWith('text/');
}

/**
 * Equal-power crossfade law at position x (0 = all score, 1 = all user track).
 * @param {number} x
 * @returns {[number, number]} [score gain, user gain]
 */
export function xfade(x) {
  const c = Math.min(1, Math.max(0, x));
  return [Math.cos((c * Math.PI) / 2), Math.sin((c * Math.PI) / 2)];
}

/**
 * Crossfade curve for `setValueCurveAtTime` from position `from` to `to`.
 * @param {number} from @param {number} to @param {0|1} which 0 = score gain, 1 = user gain
 * @param {number} [n] points
 * @returns {Float32Array}
 */
export function xfadeCurve(from, to, which, n = 33) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = xfade(from + ((to - from) * i) / (n - 1))[which];
  return c;
}

/**
 * Should a picked file be accepted?
 * @param {{type: string}} file @param {(type: string) => string} canPlayType
 * @returns {boolean}
 */
export function acceptFile(file, canPlayType) {
  const type = file.type || '';
  return type.startsWith('audio/') || (type !== '' && canPlayType(type) !== '');
}

// ---------------------------------------------------------------------------------------------
// IndexedDB (database `sandwake`, store `userTrack`, key `current`)
// ---------------------------------------------------------------------------------------------

const DB = 'sandwake';
const STORE = 'userTrack';
const KEY = 'current';

/** @returns {Promise<IDBDatabase|null>} */
function openDb() {
  return new Promise((resolve) => {
    try {
      if (!globalThis.indexedDB) return resolve(null);
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Run one request in a transaction; resolves to its result, or `undefined` on failure.
 * @param {'readonly'|'readwrite'} mode @param {(s: IDBObjectStore) => IDBRequest} fn
 */
async function idb(mode, fn) {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(req.result ?? null);
      };
      tx.onerror = tx.onabort = () => {
        db.close();
        resolve(undefined);
      };
    } catch {
      db.close();
      resolve(undefined);
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------------------------

/** Hosts where a local `music/soundtrack.mp3` can exist (the build strips `dist/music/*`). */
const LOCAL_HOSTS = Object.freeze(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Probe for the local soundtrack only where it can exist: the dev server or a local host.
 * On a static host the file is never there and the 404 would log a console error.
 * @param {{dev: boolean, hostname: string}} e
 * @returns {boolean}
 */
export function shouldProbe({ dev, hostname }) {
  return !!dev || LOCAL_HOSTS.includes(String(hostname ?? '').toLowerCase());
}

/**
 * What a rejected `play()` means: `'ignore'` (the src changed while the play was pending),
 * `'retry'` (blocked outside a user gesture: try again on the next one) or `'fail'` (the file
 * cannot be decoded).
 * @param {{name?: string}|null|undefined} err
 * @returns {'ignore'|'retry'|'fail'}
 */
export function playRejection(err) {
  const n = err?.name;
  if (n === 'AbortError') return 'ignore';
  if (n === 'NotAllowedError') return 'retry';
  return 'fail';
}

/**
 * @typedef {Object} UserTrackHost
 * @property {(text: string) => void} toast
 * @property {(on: boolean) => void} onChange   the user track becomes the heard music (true) or stops being it
 * @property {() => 'auto'|'original'} setting
 */

/**
 * @typedef {{blob: Blob, name: string, type?: string, size?: number, savedAt?: number}} TrackRecord
 */

/**
 * Platform hooks; tests replace them with fakes.
 * @typedef {Object} UserTrackDeps
 * @property {() => HTMLAudioElement} createAudio
 * @property {(b: Blob) => string} objectUrl
 * @property {(u: string) => void} revokeUrl
 * @property {{get: () => Promise<any>, put: (rec: TrackRecord) => Promise<any>, del: () => Promise<any>}} db
 * @property {() => Promise<string>} probe   resolves to the local track URL, or ''
 * @property {(blob: Blob) => Promise<boolean>} validate   can this file be decoded at all?
 * @property {(fn: () => void) => void} onGesture   call `fn` once on the next user gesture
 */

/** @returns {UserTrackDeps} */
function browserDeps() {
  const createAudio = () => new Audio();
  const objectUrl = (b) => URL.createObjectURL(b);
  const revokeUrl = (u) => URL.revokeObjectURL(u);

  /** HEAD rejected: try loading metadata (5 s timeout). @param {string} url */
  const probeByElement = (url) =>
    new Promise((resolve) => {
      const a = createAudio();
      a.preload = 'metadata';
      const done = (ok) => {
        clearTimeout(timer);
        a.removeAttribute('src');
        resolve(ok ? url : '');
      };
      const timer = setTimeout(() => done(false), 5000);
      a.addEventListener('loadedmetadata', () => done(true), { once: true });
      a.addEventListener('error', () => done(false), { once: true });
      a.src = url;
    });

  return {
    createAudio,
    objectUrl,
    revokeUrl,
    db: {
      get: () => idb('readonly', (s) => s.get(KEY)),
      put: (rec) => idb('readwrite', (s) => s.put(rec, KEY)),
      del: () => idb('readwrite', (s) => s.delete(KEY)),
    },
    async probe() {
      if (typeof document === 'undefined' || typeof fetch === 'undefined') return '';
      if (!shouldProbe({ dev: !!import.meta.env?.DEV, hostname: location.hostname })) return '';
      const url = new URL(PROBE_PATH, document.baseURI).href;
      try {
        const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        if (res.status === 405) return probeByElement(url);
        return probeAccepts({ ok: res.ok, contentType: res.headers.get('content-type') }) ? url : '';
      } catch {
        return '';
      }
    },
    validate(blob) {
      return new Promise((resolve) => {
        const a = createAudio();
        const u = objectUrl(blob);
        a.preload = 'metadata';
        const done = (ok) => {
          clearTimeout(timer);
          a.removeAttribute('src');
          revokeUrl(u);
          resolve(ok);
        };
        const timer = setTimeout(() => done(false), 10000);
        a.addEventListener('loadedmetadata', () => done(true), { once: true });
        a.addEventListener('error', () => done(false), { once: true });
        a.src = u;
      });
    },
    onGesture(fn) {
      const go = () => {
        window.removeEventListener('pointerdown', go, true);
        window.removeEventListener('keydown', go, true);
        fn();
      };
      window.addEventListener('pointerdown', go, true);
      window.addEventListener('keydown', go, true);
    },
  };
}

/**
 * User-track controller. Probing and IndexedDB start immediately (no audio needed); the
 * media element is wired to `out` on `onUnlock`.
 *
 * State machine: `source` is what should play ('original' | 'stored' | 'probe'); `heard` is
 * which side of the crossfade the host was last told (true = user track). Every load of a
 * new src gets a token, so a failure is handled once and only for the src that failed. A
 * newly picked file is decoded in a scratch element before it replaces anything, and the
 * previous record is kept until the new one has actually played.
 * @param {AudioContext|null} _ac  unused before unlock; the live context arrives in `onUnlock`
 * @param {UserTrackHost} [host]
 * @param {Partial<UserTrackDeps>} [deps]
 */
export function createUserTrack(_ac, host, deps = {}) {
  const D = { ...browserDeps(), ...deps };
  /** @type {AudioContext|null} */
  let ac = null;
  /** @type {AudioNode|null} */
  let out = null;
  /** @type {HTMLAudioElement|null} */
  let el = null;
  /** @type {MediaElementAudioSourceNode|null} */
  let node = null;
  let objectUrl = '';
  /** @type {Blob|null} */
  let objectUrlBlob = null;
  let probeUrl = '';
  /** @type {TrackRecord|null} */
  let stored = null;
  /** The record a just-picked file replaced, kept until the new one has played. @type {TrackRecord|null} */
  let prev = null;
  let source = /** @type {'original'|'stored'|'probe'} */ ('original');
  let name = /** @type {string|null} */ (null);
  let heard = false;
  let ready = false;
  let curUrl = '';
  let token = 0;
  let failedToken = -1;
  let retryArmed = false;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let pauseTimer = null;
  /** @type {HTMLInputElement|null} */
  let picker = null;

  const toast = (t) => host?.toast(t);

  /** Tell the host which side of the crossfade is heard, on change only. @param {boolean} on */
  function setHeard(on) {
    if (heard === on) return;
    heard = on;
    host?.onChange(on);
  }

  async function init() {
    const [rec, url] = await Promise.all([D.db.get(), D.probe()]);
    if (rec && rec.blob) stored = { ...rec, name: rec.name || 'my music' };
    probeUrl = url || '';
    ready = true;
    choose();
  }

  /** Re-evaluate the source and (re)start or stop playback. */
  function choose() {
    if (!ready) return;
    const next = chooseSource({ setting: host?.setting() ?? 'auto', hasStored: !!stored, hasProbe: !!probeUrl });
    source = next;
    if (next === 'original') {
      name = stored?.name ?? (probeUrl ? 'soundtrack.mp3' : null);
      stopPlayback();
      return;
    }
    name = next === 'stored' ? stored.name : 'soundtrack.mp3';
    startPlayback();
  }

  function ensureElement() {
    if (el || !ac || !out) return;
    el = D.createAudio();
    el.loop = true;
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.addEventListener('error', () => {
      if (curUrl && el.src === curUrl) fail(token);
    });
    node = ac.createMediaElementSource(el);
    node.connect(out);
  }

  /** Object URL for the stored blob (one at a time). */
  function storedUrl() {
    if (objectUrlBlob !== stored.blob) {
      if (objectUrl) D.revokeUrl(objectUrl);
      objectUrl = D.objectUrl(stored.blob);
      objectUrlBlob = stored.blob;
    }
    return objectUrl;
  }

  function startPlayback() {
    if (!ac || !out || source === 'original') return;
    ensureElement();
    if (pauseTimer) clearTimeout(pauseTimer);
    pauseTimer = null;
    const url = source === 'stored' ? storedUrl() : probeUrl;
    if (curUrl !== url) {
      curUrl = url;
      token++;
      el.src = url;
    }
    const tk = token;
    Promise.resolve()
      .then(() => el.play())
      .then(
        () => {
          if (tk !== token) return;
          if (source === 'original') {
            el.pause();
            return;
          }
          prev = null;
          setHeard(true);
        },
        (err) => {
          if (tk !== token) return;
          const what = playRejection(err);
          if (what === 'ignore') return;
          if (what === 'retry') {
            if (retryArmed) return;
            retryArmed = true;
            D.onGesture(() => {
              retryArmed = false;
              if (source !== 'original') startPlayback();
            });
            return;
          }
          fail(tk);
        },
      );
  }

  function stopPlayback() {
    setHeard(false);
    if (!el) return;
    // The element keeps playing under the 2.5 s crossfade, then pauses.
    const e = el;
    if (pauseTimer) clearTimeout(pauseTimer);
    pauseTimer = setTimeout(() => {
      pauseTimer = null;
      if (!heard) e.pause();
    }, 2700);
  }

  /** The current src cannot be played: drop it (once), fall back, and tell the player. @param {number} tk */
  async function fail(tk) {
    if (tk !== token || failedToken === tk) return;
    failedToken = tk;
    toast('That file could not be played.');
    curUrl = '';
    if (source === 'stored') {
      if (objectUrl) D.revokeUrl(objectUrl);
      objectUrl = '';
      objectUrlBlob = null;
      if (prev) {
        // A just-picked file failed: the track it replaced comes back.
        stored = prev;
        prev = null;
        await D.db.put(stored);
      } else {
        stored = null;
        await D.db.del();
      }
    } else if (source === 'probe') {
      probeUrl = '';
    }
    choose();
  }

  /**
   * Use a picked file: check it decodes, persist it in IndexedDB (session-only if
   * unavailable), play it. A file that does not decode changes nothing.
   * @param {File} file
   * @returns {Promise<boolean>} accepted
   */
  async function useFile(file) {
    const can = (t) => {
      try {
        return D.createAudio().canPlayType(t);
      } catch {
        return '';
      }
    };
    if (!acceptFile(file, can) || !(await D.validate(file))) {
      toast('That file could not be played.');
      return false;
    }
    if (file.size > LARGE_FILE) toast('That is a large file; it is kept in this browser only.');
    const rec = { blob: file, name: file.name, type: file.type, size: file.size, savedAt: Date.now() };
    const ok = await D.db.put(rec);
    if (ok === undefined) toast('Your music will play for this session only.');
    if (stored && !prev) prev = stored;
    stored = rec;
    ready = true;
    choose();
    return true;
  }

  return {
    /** Display name of the current or available user track, or null. */
    get name() {
      return name;
    },
    /** True while the user track is the heard music (the crossfade is on its side). */
    get playing() {
      return heard;
    },
    /** True when a user track exists (stored or probed), whether or not it is selected. */
    get available() {
      return !!stored || !!probeUrl;
    },
    /** Credit line for the current user track (pause menu, HUD), or null. */
    get credit() {
      return name && (heard || source !== 'original') ? creditLine(name) : null;
    },
    /** Start probing and reading IndexedDB. */
    init,
    /**
     * Wire the media element into the user bus (call from the unlock gesture).
     * @param {AudioContext} ctx @param {AudioNode} bus
     */
    onUnlock(ctx, bus) {
      ac = ctx;
      out = bus;
      if (source !== 'original') startPlayback();
    },
    /** Re-read the music setting. */
    refresh() {
      choose();
    },
    /**
     * Open the "Use my own music…" file picker (call from a click).
     * @returns {Promise<boolean>} whether a file was accepted
     */
    pickFile() {
      return new Promise((resolve) => {
        if (!picker) {
          picker = document.createElement('input');
          picker.type = 'file';
          picker.accept = 'audio/*,.mp3,.ogg,.m4a,.wav,.flac';
          picker.style.display = 'none';
          document.body.appendChild(picker);
        }
        picker.value = '';
        picker.onchange = () => {
          const f = picker.files?.[0];
          resolve(f ? useFile(f) : false);
        };
        picker.click();
      });
    },
    useFile,
    /** "Remove my music": delete the stored record and fall back. */
    async remove() {
      const wasStored = source === 'stored';
      stored = null;
      prev = null;
      if (objectUrl) D.revokeUrl(objectUrl);
      objectUrl = '';
      objectUrlBlob = null;
      if (wasStored) curUrl = '';
      await D.db.del();
      choose();
    },
    /** Pause/resume the element with tab visibility. @param {boolean} hidden */
    setHidden(hidden) {
      if (!el || !heard) return;
      if (hidden) el.pause();
      else el.play().catch(() => {});
    },
    update() {},
    dispose() {
      if (pauseTimer) clearTimeout(pauseTimer);
      if (el) {
        el.pause();
        el.removeAttribute('src');
      }
      node?.disconnect();
      if (objectUrl) D.revokeUrl(objectUrl);
      picker?.remove();
    },
  };
}
