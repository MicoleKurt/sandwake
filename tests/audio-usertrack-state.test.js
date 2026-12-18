import { describe, it, expect } from 'vitest';
import { createUserTrack, shouldProbe, playRejection } from '../src/audio/userTrack.js';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** A fake media element whose play() outcome is set per URL. */
function fakeEnv({ bad = new Set(), playErr = {} } = {}) {
  const els = [];
  class FakeAudio extends EventTarget {
    constructor() {
      super();
      this.src = '';
      this.paused = true;
      this.plays = 0;
      els.push(this);
    }
    play() {
      this.plays++;
      const err = playErr[this.src];
      if (err) return Promise.reject(Object.assign(new Error(err), { name: err }));
      if (bad.has(this.src)) {
        // A broken file: the element reports an error and the play promise rejects.
        this.dispatchEvent(new Event('error'));
        return Promise.reject(Object.assign(new Error('x'), { name: 'NotSupportedError' }));
      }
      this.paused = false;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
    removeAttribute(k) {
      if (k === 'src') this.src = '';
    }
    canPlayType() {
      return 'maybe';
    }
  }
  const db = { rec: null, puts: 0 };
  const gestures = [];
  const log = { toasts: [], changes: [] };
  const deps = {
    createAudio: () => new FakeAudio(),
    objectUrl: (b) => `blob:${b.name}`,
    revokeUrl: () => {},
    db: {
      get: async () => db.rec,
      put: async (r) => {
        db.rec = r;
        db.puts++;
        return null;
      },
      del: async () => {
        db.rec = null;
        return null;
      },
    },
    probe: async () => '',
    validate: async (b) => !b.undecodable,
    onGesture: (fn) => gestures.push(fn),
  };
  const host = {
    toast: (t) => log.toasts.push(t),
    onChange: (on) => log.changes.push(on),
    setting: () => 'auto',
  };
  const ac = { createMediaElementSource: () => ({ connect() {}, disconnect() {} }) };
  return { deps, host, ac, db, log, els, gestures, FakeAudio };
}

const file = (name, extra = {}) => ({ name, type: 'audio/mpeg', size: 1000, ...extra });

async function playing(env, deps = env.deps) {
  const ut = createUserTrack(null, env.host, deps);
  await ut.init();
  ut.onUnlock(env.ac, {});
  await flush();
  return ut;
}

describe('user track state machine', () => {
  it('plays a picked file and announces it once', async () => {
    const env = fakeEnv();
    const ut = await playing(env);
    expect(await ut.useFile(file('a.mp3'))).toBe(true);
    await flush();
    expect(ut.playing).toBe(true);
    expect(env.log.changes).toEqual([true]);
    expect(env.db.rec.name).toBe('a.mp3');
  });

  it('an undecodable pick changes nothing while another track plays', async () => {
    const env = fakeEnv();
    const ut = await playing(env);
    await ut.useFile(file('a.mp3'));
    await flush();
    expect(await ut.useFile(file('b.mp3', { undecodable: true }))).toBe(false);
    await flush();
    expect(ut.playing).toBe(true);
    expect(ut.name).toBe('a.mp3');
    expect(env.db.rec.name).toBe('a.mp3');
    expect(env.log.changes).toEqual([true]);
    expect(env.log.toasts).toEqual(['That file could not be played.']);
  });

  it('a pick that fails at play time brings the previous track back, with one toast', async () => {
    const env = fakeEnv({ bad: new Set(['blob:b.mp3']) });
    const ut = await playing(env);
    await ut.useFile(file('a.mp3'));
    await flush();
    await ut.useFile(file('b.mp3'));
    await flush();
    expect(env.log.toasts).toEqual(['That file could not be played.']);
    expect(ut.name).toBe('a.mp3');
    expect(env.db.rec.name).toBe('a.mp3');
    expect(ut.playing).toBe(true);
    expect(env.els[0].src).toBe('blob:a.mp3');
  });

  it('a failing track with nothing to fall back to returns to the score', async () => {
    const env = fakeEnv({ bad: new Set(['blob:a.mp3']) });
    env.db.rec = { blob: { name: 'a.mp3' }, name: 'a.mp3' };
    const ut = await playing(env);
    expect(env.log.toasts).toHaveLength(1);
    expect(ut.playing).toBe(false);
    expect(ut.available).toBe(false);
    expect(env.db.rec).toBe(null);
  });

  it('a stored track that dies while heard fades back to the score', async () => {
    const env = fakeEnv();
    const ut = await playing(env);
    await ut.useFile(file('a.mp3'));
    await flush();
    expect(ut.playing).toBe(true);
    env.els[0].dispatchEvent(new Event('error'));
    await flush();
    expect(env.log.changes).toEqual([true, false]);
    expect(ut.playing).toBe(false);
  });

  it('a stored failure falls back to the local soundtrack and keeps it', async () => {
    const env = fakeEnv({ bad: new Set(['blob:b.mp3']) });
    const deps = { ...env.deps, probe: async () => 'http://localhost/music/soundtrack.mp3' };
    const ut = await playing(env, deps);
    expect(ut.name).toBe('soundtrack.mp3');
    expect(ut.playing).toBe(true);
    await ut.useFile(file('b.mp3'));
    await flush();
    expect(env.log.toasts).toHaveLength(1);
    expect(ut.name).toBe('soundtrack.mp3');
    expect(ut.available).toBe(true);
    expect(ut.playing).toBe(true);
    expect(env.log.changes).toEqual([true]);
  });

  it('AbortError is ignored and NotAllowedError retries on the next gesture', async () => {
    const env = fakeEnv({ playErr: { 'blob:a.mp3': 'AbortError' } });
    env.db.rec = { blob: { name: 'a.mp3' }, name: 'a.mp3' };
    const ut = await playing(env);
    expect(env.log.toasts).toHaveLength(0);
    expect(env.db.rec.name).toBe('a.mp3');

    const env2 = fakeEnv({ playErr: { 'blob:a.mp3': 'NotAllowedError' } });
    env2.db.rec = { blob: { name: 'a.mp3' }, name: 'a.mp3' };
    const ut2 = await playing(env2);
    expect(ut2.playing).toBe(false);
    expect(env2.log.toasts).toHaveLength(0);
    expect(env2.gestures).toHaveLength(1);
    // The gesture now allows playback.
    env2.els[0].play = () => Promise.resolve();
    env2.gestures[0]();
    await flush();
    expect(ut2.playing).toBe(true);
    expect(env2.db.rec.name).toBe('a.mp3');
    expect(ut.playing).toBe(false);
  });

  it('remove falls back to the score and announces it', async () => {
    const env = fakeEnv();
    const ut = await playing(env);
    await ut.useFile(file('a.mp3'));
    await flush();
    await ut.remove();
    await flush();
    expect(env.log.changes).toEqual([true, false]);
    expect(ut.available).toBe(false);
    expect(env.db.rec).toBe(null);
  });
});

describe('pure helpers', () => {
  it('probes only where a local soundtrack can exist', () => {
    expect(shouldProbe({ dev: true, hostname: 'example.github.io' })).toBe(true);
    expect(shouldProbe({ dev: false, hostname: 'localhost' })).toBe(true);
    expect(shouldProbe({ dev: false, hostname: '127.0.0.1' })).toBe(true);
    expect(shouldProbe({ dev: false, hostname: 'example.github.io' })).toBe(false);
  });
  it('classifies play() rejections', () => {
    expect(playRejection({ name: 'AbortError' })).toBe('ignore');
    expect(playRejection({ name: 'NotAllowedError' })).toBe('retry');
    expect(playRejection({ name: 'NotSupportedError' })).toBe('fail');
    expect(playRejection(undefined)).toBe('fail');
  });
});
