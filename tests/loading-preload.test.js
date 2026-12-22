import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { tapWorkers } from '../src/core/preload-workers.js';
import { hiddenGroups, forceDrawable, drawWith, createQuiet, compileFrame } from '../src/core/preload-warm.js';

class FakeWorker {
  constructor(url) {
    this.url = String(url);
    this.listeners = [];
    FakeWorker.made.push(this);
  }
  addEventListener(type, fn) {
    if (type === 'message') this.listeners.push(fn);
  }
  emit(data) {
    for (const fn of this.listeners) fn({ data });
    this.onmessage?.({ data });
  }
}
FakeWorker.made = [];

describe('worker tap', () => {
  it('counts messages per script, sees the final one, leaves messages alone, restores', () => {
    const scope = { Worker: FakeWorker };
    const tap = tapWorkers(scope);
    expect(scope.Worker).not.toBe(FakeWorker);
    const w = new scope.Worker(new URL('https://x.test/assets/headBake.worker-abc.js'));
    const other = new scope.Worker('https://x.test/terrain.worker.js');
    let got = null;
    w.onmessage = (e) => (got = e.data);
    expect(w instanceof FakeWorker).toBe(true);
    const msg = { type: 'tex', level: 1 };
    w.emit(msg);
    expect(got).toBe(msg);
    expect(tap.stats('headBake')).toEqual({ created: 1, messages: 1, final: false, failed: 0 });
    w.emit({ type: 'tex', final: true });
    other.emit({ final: true });
    expect(tap.stats('headBake')).toEqual({ created: 1, messages: 2, final: true, failed: 0 });
    expect(tap.stats('nothing').created).toBe(0);
    tap.restore();
    expect(scope.Worker).toBe(FakeWorker);
  });

  it('does nothing without a Worker', () => {
    const scope = {};
    const tap = tapWorkers(scope);
    expect(tap.stats('x').created).toBe(0);
    tap.restore();
    expect(scope.Worker).toBe(undefined);
  });
});

function tree() {
  const scene = new THREE.Scene();
  const mat = new THREE.MeshBasicMaterial();
  const geo = new THREE.BoxGeometry();
  const shown = new THREE.Mesh(geo, mat);
  const storm = new THREE.Group();
  storm.visible = false;
  const stormMesh = new THREE.Mesh(geo, mat);
  storm.add(stormMesh);
  const pool = new THREE.InstancedMesh(geo, mat, 8);
  pool.count = 0;
  const waker = new THREE.Group();
  waker.name = 'waker';
  waker.visible = false;
  const body = new THREE.Mesh(geo, mat);
  body.visible = false;
  waker.add(body);
  scene.add(shown, storm, pool, waker);
  return { scene, shown, storm, stormMesh, pool, waker, body };
}

describe('warm frames', () => {
  it('groups hidden drawables by top-level ancestor', () => {
    const t = tree();
    const g = hiddenGroups(t.scene);
    const tops = g.map((x) => x.top);
    expect(tops).toContain(t.storm);
    expect(tops).toContain(t.pool);
    expect(tops).toContain(t.waker);
    expect(tops).not.toContain(t.shown);
    expect(g.find((x) => x.top === t.waker).objects).toEqual([t.body]);
  });

  it('forces a group drawable and restores every value, also when the draw throws', () => {
    const t = tree();
    const before = [t.storm.visible, t.stormMesh.frustumCulled, t.pool.count, t.waker.visible, t.body.visible];
    const all = hiddenGroups(t.scene).flatMap((x) => x.objects);
    const restore = forceDrawable(t.scene, all);
    expect(t.storm.visible && t.waker.visible && t.body.visible).toBe(true);
    expect(t.pool.count).toBe(1);
    expect(t.stormMesh.frustumCulled).toBe(false);
    restore();
    expect([t.storm.visible, t.stormMesh.frustumCulled, t.pool.count, t.waker.visible, t.body.visible]).toEqual(before);
    expect(() =>
      drawWith(t.scene, all, () => {
        expect(t.waker.visible).toBe(true);
        throw new Error('draw failed');
      })
    ).toThrow('draw failed');
    expect([t.storm.visible, t.stormMesh.frustumCulled, t.pool.count, t.waker.visible, t.body.visible]).toEqual(before);
    expect(t.scene.visible).toBe(true);
  });

  it('counts quiet frames: no new program, texture or geometry', () => {
    const q = createQuiet();
    const info = { programs: [1, 2], memory: { geometries: 5, textures: 3 } };
    expect(q.push(info)).toBe(0);
    expect(q.push(info)).toBe(1);
    expect(q.push(info)).toBe(2);
    expect(q.push({ ...info, memory: { geometries: 6, textures: 3 } })).toBe(0);
    expect(q.push({ ...info, memory: { geometries: 6, textures: 3 } })).toBe(1);
    q.reset();
    expect(q.run).toBe(0);
  });
});

describe('preloader', () => {
  it('shadows renderer.compileAsync while it lives and puts it back on dispose', async () => {
    const { createPreloader } = await import('../src/core/preload.js');
    const original = () => 'real';
    const renderer = { compileAsync: original, info: { memory: { geometries: 0, textures: 0 }, programs: [] } };
    const scene = new THREE.Scene();
    const calls = [];
    const report = new Proxy({}, { get: (_, k) => (k === 'isDone' ? () => false : (...a) => calls.push([k, ...a])) });
    const tap = { stats: () => ({ created: 0, messages: 0, final: false }), restore: () => calls.push(['restore']) };
    const pre = createPreloader({ renderer, scene, camera: new THREE.PerspectiveCamera(), systems: {}, state: { mode: 'title' } }, report, { tap });
    expect(renderer.compileAsync).not.toBe(original);
    await expect(renderer.compileAsync()).resolves.toBe(undefined);
    expect(pre.active).toBe(true);
    pre.dispose();
    expect(renderer.compileAsync).toBe(original);
    expect(calls.some((c) => c[0] === 'restore')).toBe(true);
    expect(pre.active).toBe(false);
  });

  it("opens on the Caller's cap only once his game-camera head is in, or 12 s after the terrain", async () => {
    const { createPreloader } = await import('../src/core/preload.js');
    let now = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      for (const late of [false, true]) {
        now = 1000;
        const done = new Set();
        const report = new Proxy({}, { get: (_, k) => (k === 'isDone' ? (id) => done.has(id) : k === 'finish' ? (id) => done.add(id) : k === 'failed' ? () => false : () => {}) });
        const tap = { stats: (m) => ({ created: 1, messages: m === 'headBake' ? 2 : 1, final: false, failed: 0 }), restore() {} };
        const renderer = { compileAsync: () => {}, info: { memory: { geometries: 0, textures: 0 }, programs: [] } };
        let head = false;
        const ctx = { renderer, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), systems: {}, state: { mode: 'title' }, callerReady: () => head };
        const pre = createPreloader(ctx, report, { tap });
        const at = (s) => {
          now = 1000 + s * 1000;
          pre.frame(0.016, s);
        };
        at(0);
        at(25);
        expect(done.has('caller')).toBe(false); // past the 20 s cap, but only the placeholder is there
        if (late) {
          done.add('terrain');
          at(26);
          at(37);
          expect(done.has('caller')).toBe(false);
          at(39);
        } else {
          head = true;
          at(26);
        }
        expect(done.has('caller')).toBe(true);
        pre.dispose();
      }
    } finally {
      clock.mockRestore();
    }
  });
});

describe('compileFrame', () => {
  it('compiles what a frame would draw with the target bound at each draw, and draws nothing', async () => {
    const drawn = [];
    let target = null;
    /** @type {any[]} */
    const programs = [];
    const calls = [];
    /** @type {Array<() => void>} */
    const resolves = [];
    const renderer = {
      info: { programs },
      getRenderTarget: () => target,
      setRenderTarget: (t) => (target = t),
      render: (s) => drawn.push(s),
    };
    const compileAsync = function (scene) {
      calls.push({ scene, target: this.getRenderTarget() });
      programs.push({});
      return new Promise((res) => resolves.push(res));
    };
    const render = renderer.render;
    const c = compileFrame(renderer, compileAsync, () => {
      renderer.setRenderTarget('rtA');
      renderer.render('main');
      renderer.setRenderTarget(null);
      renderer.render('quad');
    });
    expect(drawn).toEqual([]);
    expect(renderer.render).toBe(render);
    expect(calls).toEqual([{ scene: 'main', target: 'rtA' }, { scene: 'quad', target: null }]);
    expect(c.fresh).toBe(2);
    expect(c.ready).toBe(false);
    resolves[0]();
    await new Promise((res) => setTimeout(res, 0));
    expect(c.done).toBe(1);
    resolves[1]();
    await new Promise((res) => setTimeout(res, 0));
    expect(c.ready).toBe(true);
  });

  it('puts render back when the frame throws, and a frame with nothing new reports fresh 0', () => {
    const renderer = { info: { programs: [] }, render: () => {} };
    const render = renderer.render;
    expect(() => compileFrame(renderer, () => Promise.resolve(), () => { throw new Error('x'); })).toThrow('x');
    expect(renderer.render).toBe(render);
    const c = compileFrame(renderer, () => Promise.resolve(), () => renderer.render('s'));
    expect(c.fresh).toBe(0);
  });
});
