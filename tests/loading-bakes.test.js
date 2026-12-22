import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { recordBakes, splitDraws, singleCallSite, STRIP_ROWS, COMPILE_SHARE } from '../src/core/preload-bakes.js';
import { bakeMicroDetail } from '../src/world/rockLook/microBake.js';
import { getRockResources } from '../src/world/rockMaterial.js';
import { createPreloader } from '../src/core/preload.js';

/** A renderer double: records real draws, compiles when told. */
function fakeRenderer() {
  let target = null;
  const r = {
    autoClear: true,
    drawn: [],
    compiles: [],
    getRenderTarget: () => target,
    setRenderTarget: (t) => (target = t),
    render(scene, cam) {
      const mesh = scene.children[0];
      r.drawn.push({ target, scissor: target?.scissor.clone(), scissorTest: target?.scissorTest, autoClear: r.autoClear, mat: mesh.material, cam });
    },
    compileAsync(scene) {
      let resolve;
      const p = new Promise((res) => (resolve = res));
      r.compiles.push({ scene, target, resolve });
      return p;
    },
  };
  return r;
}

/** Two bakes shaped like rockMaterial.js and microBake.js: a full quad, then scissored strips. */
function bakeLikeTheGame(renderer) {
  const rtA = new THREE.WebGLRenderTarget(8, 8);
  const rtB = new THREE.WebGLRenderTarget(8, 8);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial());
  const scene = new THREE.Scene();
  scene.add(quad);
  const cam = new THREE.OrthographicCamera();
  renderer.setRenderTarget(rtA);
  renderer.render(scene, cam);
  const matA = quad.material;
  const matB = new THREE.ShaderMaterial();
  quad.material = matB;
  renderer.autoClear = false;
  renderer.setRenderTarget(rtB);
  for (let s = 0; s < 2; s++) {
    rtB.scissor.set(0, s * 4, 8, 4);
    rtB.scissorTest = true;
    renderer.render(scene, cam);
  }
  rtB.scissorTest = false;
  renderer.autoClear = true;
  renderer.setRenderTarget(null);
  matA.dispose();
  matB.dispose();
  return { rtA, rtB, matA, matB, quad };
}

describe('recorded bakes', () => {
  it('records instead of drawing, compiles first, then replays each draw as it was', async () => {
    const r = fakeRenderer();
    const q = recordBakes(r, () => bakeLikeTheGame(r));
    const { rtA, rtB, matA, matB, quad } = q.result;
    expect(r.drawn.length).toBe(0); // nothing ran inside the call
    expect(q.draws.length).toBe(3);
    expect(q.step()).toBe(false); // starts the compile, but no draw before it is done
    expect(r.compiles.length).toBe(3);
    expect(r.compiles.map((c) => c.target)).toEqual([rtA, rtB, rtB]);
    expect(q.progress()).toEqual({ done: 0, total: 1000 });
    r.compiles[0].resolve();
    await new Promise((res) => setTimeout(res, 0));
    // Each recorded draw counts the moment its program is ready (a third of the compile share).
    expect(q.progress().done).toBe(Math.round((1000 * COMPILE_SHARE) / 3));
    expect(q.programs()).toEqual({ ready: 1, total: 3 });
    for (const c of r.compiles) c.resolve();
    await new Promise((res) => setTimeout(res, 0));
    expect(q.compiled).toBe(true);
    let disposed = 0;
    matA.addEventListener('dispose', () => disposed++);
    matB.addEventListener('dispose', () => disposed++);
    expect(q.step()).toBe(true);
    expect(r.drawn[0]).toMatchObject({ target: rtA, autoClear: true, mat: matA });
    expect(q.done).toBe(false);
    expect(q.step()).toBe(true);
    expect(q.step()).toBe(true);
    expect(q.step()).toBe(false);
    expect(r.drawn[1]).toMatchObject({ target: rtB, autoClear: false, mat: matB, scissorTest: true });
    expect([r.drawn[1].scissor.y, r.drawn[2].scissor.y]).toEqual([0, 4]);
    // State is put back after every replayed draw.
    expect(r.getRenderTarget()).toBe(null);
    expect(r.autoClear).toBe(true);
    expect(rtB.scissorTest).toBe(false);
    expect(quad.material).toBe(matB);
    expect(q.done).toBe(true);
    expect(disposed).toBe(2); // disposed again once they had been used
    expect(q.progress()).toEqual({ done: 1000, total: 1000 });
  });

  it('flush() draws everything at once (no loading screen), also with a compile still open', () => {
    const r = fakeRenderer();
    const q = recordBakes(r, () => bakeLikeTheGame(r));
    q.flush();
    expect(r.drawn.length).toBe(3);
    expect(q.done).toBe(true);
  });

  it('waits for the GPU (a fence) before the next draw and counts only finished draws', async () => {
    const r = fakeRenderer();
    let signalled = false;
    const gl = { SYNC_GPU_COMMANDS_COMPLETE: 1, SYNC_STATUS: 2, SIGNALED: 3, fences: 0, fenceSync: () => ({ id: ++gl.fences }), flush() {}, deleteSync() {}, getSyncParameter: () => (signalled ? 3 : 0) };
    r.getContext = () => gl;
    const q = recordBakes(r, () => bakeLikeTheGame(r));
    q.start();
    for (const c of r.compiles) c.resolve();
    await new Promise((res) => setTimeout(res, 0));
    expect(q.step()).toBe(true);
    expect(q.progress().done).toBe(1000 * COMPILE_SHARE); // compiled, first draw not finished yet
    expect(q.step()).toBe(false); // the GPU has not finished it
    expect(r.drawn.length).toBe(1);
    signalled = true;
    expect(q.step()).toBe(true);
    expect(q.progress().done).toBe(Math.round(1000 * (COMPILE_SHARE + (1 - COMPILE_SHARE) / 3)));
    expect(q.step()).toBe(true);
    expect(q.done).toBe(true);
    expect(q.progress()).toEqual({ done: 1000, total: 1000 });
  });

  it('splits a full-target draw on a tall target into scissored strips, leaves scissored draws alone', () => {
    const tall = new THREE.WebGLRenderTarget(64, STRIP_ROWS * 2 + 10);
    const strip = new THREE.WebGLRenderTarget(64, STRIP_ROWS * 4);
    const base = { scene: null, camera: null, autoClear: true, viewport: null, mats: [] };
    const out = splitDraws([
      { ...base, target: tall, scissorTest: false, scissor: null },
      { ...base, target: strip, scissorTest: true, scissor: new THREE.Vector4(0, 0, 64, 10) },
    ]);
    expect(out.length).toBe(4);
    expect(out.slice(0, 3).map((d) => [d.scissorTest, d.scissor.y, d.scissor.w])).toEqual([
      [true, 0, STRIP_ROWS],
      [true, STRIP_ROWS, STRIP_ROWS],
      [true, STRIP_ROWS * 2, 10],
    ]);
    expect(out[3].scissor.w).toBe(10);
  });

  it('puts renderer.render back even when the call throws', () => {
    const r = fakeRenderer();
    const render = r.render;
    expect(() => recordBakes(r, () => {
      throw new Error('bake failed');
    })).toThrow('bake failed');
    expect(r.render).toBe(render);
  });
});

describe('preloader and silent workers', () => {
  afterEach(() => vi.restoreAllMocks());

  function setup(stats) {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const calls = [];
    const done = new Set();
    const report = {
      sync() {},
      async() {},
      enter() {},
      note() {},
      complete() {},
      finish: (id, soft, why) => {
        done.add(id);
        calls.push(['finish', id, soft, why]);
      },
      isDone: (id) => done.has(id),
      fail: (kind, why) => calls.push(['fail', kind, why]),
      failed: () => calls.some((c) => c[0] === 'fail'),
    };
    const renderer = { compileAsync: () => Promise.resolve(), getRenderTarget: () => null, setRenderTarget() {}, initTexture() {}, info: { memory: { geometries: 0, textures: 0 }, programs: [] } };
    const systems = { world: { terrain: { stats: { tiles: 12, pending: 12, ready: false } } } };
    const tap = { stats: (m) => stats(m), restore() {} };
    const pre = createPreloader({ renderer, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), systems, state: { mode: 'title' } }, report, { tap });
    return { pre, calls, advance: (s) => (now += s * 1000) };
  }

  it('a terrain worker that never sent a message ends with the download panel, not a soft cap', () => {
    const { pre, calls, advance } = setup((m) => ({ created: m === 'terrain.worker' ? 1 : 0, messages: 0, final: false, failed: 0 }));
    pre.frame(0.016, 0);
    advance(60);
    pre.frame(0.016, 0);
    expect(calls.some((c) => c[0] === 'fail')).toBe(false);
    advance(31);
    pre.frame(0.016, 0);
    expect(calls.find((c) => c[0] === 'fail')?.[1]).toBe('fetch');
    expect(calls.some((c) => c[0] === 'finish' && c[1] === 'terrain')).toBe(false);
    pre.dispose();
  });

  it('a worker that answered but is slow is still finished by its cap', () => {
    const { pre, calls, advance } = setup((m) => ({ created: m === 'terrain.worker' ? 1 : 0, messages: m === 'terrain.worker' ? 5 : 0, final: false, failed: 0 }));
    pre.frame(0.016, 0);
    advance(91);
    pre.frame(0.016, 0);
    expect(calls.some((c) => c[0] === 'fail')).toBe(false);
    expect(calls.some((c) => c[0] === 'finish' && c[1] === 'terrain' && c[2] === true)).toBe(true);
    pre.dispose();
  });

  it('a worker script that failed to load fails at once', () => {
    const { pre, calls } = setup((m) => ({ created: 1, messages: 0, final: false, failed: m === 'headBake' ? 1 : 0 }));
    pre.frame(0.016, 0);
    expect(calls.find((c) => c[0] === 'fail')?.[1]).toBe('fetch');
    pre.dispose();
  });
});

describe('one call site for the slope taps', () => {
  /** A renderer double with what the rock bakes ask for. */
  const bakeRenderer = () =>
    /** @type {any} */ ({
      capabilities: { getMaxAnisotropy: () => 8 },
      autoClear: true,
      t: null,
      render() {},
      getRenderTarget() {
        return this.t;
      },
      setRenderTarget(x) {
        this.t = x;
      },
      getScissorTest: () => false,
      setScissorTest() {},
      compileAsync: () => Promise.resolve(),
    });
  const calls = (m, fn) => m.fragmentShader.slice(m.fragmentShader.search(/void\s+main/)).split(`${fn}(`).length - 1;

  // Guards the real shaders: if the rocks track rewrites their main(), the rewrite no longer
  // applies, the load is a minute longer on a first visit, and this fails.
  it('applies to the real micro-detail bake', () => {
    const r = bakeRenderer();
    const q = recordBakes(r, () => bakeMicroDetail(r));
    expect(q.rewritten).toBe(1); // four strips share the material
    const m = q.draws[0].mats[0][1];
    expect(calls(m, 'microH')).toBe(1);
    expect(m.uniforms.uBakeTaps.value).toBe(5);
  });

  it('applies to the real shared detail bakes', () => {
    const r = bakeRenderer();
    const q = recordBakes(r, () => getRockResources(r));
    const mats = new Set(q.draws.map((d) => d.mats[0][1]));
    for (const m of mats) expect(calls(m, 'rockH') + calls(m, 'microH') + calls(m, 'wallAt') + calls(m, 'debris')).toBe(1);
    // (the wall and debris bakes are written with the loop already)
    expect(q.rewritten).toBe(mats.size - 2);
  });

  it('leaves any other shader alone, and a rewritten one is not rewritten again', () => {
    const src = 'void main() { gl_FragColor = vec4( 1.0 ); }';
    const other = new THREE.ShaderMaterial({ fragmentShader: src });
    expect(singleCallSite(other)).toBe(false);
    expect(other.fragmentShader).toBe(src);
    expect(singleCallSite(new THREE.MeshBasicMaterial())).toBe(false);
    const r = bakeRenderer();
    const m = recordBakes(r, () => bakeMicroDetail(r)).draws[0].mats[0][1];
    expect(singleCallSite(m)).toBe(false);
  });
});
