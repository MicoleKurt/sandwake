/**
 * Deferred GPU bakes (docs/specs/loading.md L3.2, v2/loading fix round).
 *
 * Some systems bake textures on the GPU inside their (synchronous) creation call: a quad with
 * a heavy procedural shader is drawn into a render target once. On a cold start the first
 * draw of such a program blocks the main thread until the driver has compiled it (on Windows
 * through ANGLE and the D3D compiler this took about 40 s for the rock bakes), so the loading
 * screen could not move or even repaint.
 *
 * `recordBakes(renderer, fn)` runs `fn` with `renderer.render` replaced by a recorder: every
 * draw is captured (scene, camera, target, scissor, viewport, autoClear and each mesh's
 * material at that moment) instead of executed. Nothing else changes: render targets are
 * still created, and the system gets its resources back at once (their textures are filled
 * before anything samples them). The returned queue then:
 *
 *   start()  compiles every captured program with `compileAsync` (parallel shader compile,
 *            the main thread stays free while the driver works)
 *   step()   once all programs are ready, replays one captured draw (call once per frame);
 *            the next one waits until the GPU has finished it (a WebGL2 fence, polled
 *            without blocking), so a heavy bake neither stacks GPU work nor stalls a frame,
 *            and the count of finished draws is real
 *   done / progress()  for the loading screen
 *
 * A recorded bake that calls its height function five times for the slope gets one call site
 * (`singleCallSite`), which turns the longest compile of the load from a minute into seconds.
 *
 * After the last draw the captured materials and geometries are disposed again (the system
 * already called `dispose()` on them; at that time they had no GPU resources yet).
 * No other file is changed. Pure apart from the renderer it is given.
 * @module core/preload-bakes
 */

/**
 * @typedef {Object} BakeDraw
 * @property {any} scene
 * @property {any} camera
 * @property {any} target
 * @property {boolean} autoClear
 * @property {boolean} scissorTest
 * @property {any} scissor
 * @property {any} viewport
 * @property {Array<[any, any]>} mats  [mesh, material] as they were at the draw
 */

/**
 * @param {any} renderer a THREE.WebGLRenderer (or a test double with render/getRenderTarget/
 *   setRenderTarget/compileAsync and an `autoClear` field)
 * @param {() => any} fn the call that bakes (its result is returned as `result`)
 * @param {{ oneCallSite?: boolean }} [opts] `oneCallSite`: see `singleCallSite`
 */
export function recordBakes(renderer, fn, { oneCallSite = true } = {}) {
  /** @type {BakeDraw[]} */
  const draws = [];
  let rewritten = 0;
  const render = renderer.render;
  renderer.render = function record(scene, camera) {
    const target = renderer.getRenderTarget();
    /** @type {Array<[any, any]>} */
    const mats = [];
    scene.traverse?.((o) => {
      if (o.material) {
        mats.push([o, o.material]);
        if (oneCallSite && singleCallSite(o.material)) rewritten++;
      }
    });
    draws.push({
      scene,
      camera,
      target,
      autoClear: renderer.autoClear,
      scissorTest: !!target?.scissorTest,
      scissor: target?.scissor?.clone?.() ?? null,
      viewport: target?.viewport?.clone?.() ?? null,
      mats,
    });
  };
  let result;
  try {
    result = fn();
  } finally {
    renderer.render = render;
  }
  return Object.assign(createBakeQueue(renderer, draws), { result, rewritten });
}

/**
 * The slope part of a bake shader's `main()` as the rock bakes write it: the height function
 * called once at the texel and four times around it.
 *   float h = FN( uv, cav );
 *   float hx = FN( uv + vec2( e, 0.0 ), dummy ) - FN( uv - vec2( e, 0.0 ), dummy );
 *   float hy = FN( uv + vec2( 0.0, e ), dummy ) - FN( uv - vec2( 0.0, e ), dummy );
 */
const FIVE_TAPS = new RegExp(
  [
    'float h = (\\w+)\\( uv, cav \\);',
    'float hx = \\1\\( uv \\+ vec2\\( e, 0\\.0 \\), dummy \\) - \\1\\( uv - vec2\\( e, 0\\.0 \\), dummy \\);',
    'float hy = \\1\\( uv \\+ vec2\\( 0\\.0, e \\), dummy \\) - \\1\\( uv - vec2\\( 0\\.0, e \\), dummy \\);',
  ]
    .join('\\s+')
    .replace(/ /g, '\\s*')
);

/**
 * Give a recorded bake material one call site for its height function instead of five.
 * The Direct3D compiler inlines every call, so five copies of a large noise function are
 * optimised together: 58 s for the micro-detail program, against 2.3 s for one copy in a
 * loop (Chrome, D3D11). The loop runs to a uniform so it cannot be unrolled back into five
 * copies. The arithmetic is the same: compared texel by texel, under 0.1 % of the channel
 * values differ, by rounding (docs/notes/v2-loading.md, review 3).
 * ShaderMaterial source only, before its program exists. A shader that is not written this
 * way is left alone and compiles as it is. Returns true when the material was changed.
 * @param {any} m
 */
export function singleCallSite(m) {
  if (!m || !m.isShaderMaterial || typeof m.fragmentShader !== 'string') return false;
  const hit = FIVE_TAPS.exec(m.fragmentShader);
  const main = m.fragmentShader.search(/void\s+main\s*\(/);
  if (!hit || main < 0 || hit.index < main) return false;
  const loop = `float h = 0.0, hx = 0.0, hy = 0.0;
	for ( int k = 0; k < uBakeTaps; k++ ) {
		vec2 o = k == 0 ? vec2( 0.0 ) : k == 1 ? vec2( e, 0.0 ) : k == 2 ? vec2( -e, 0.0 ) : k == 3 ? vec2( 0.0, e ) : vec2( 0.0, -e );
		float s = ${hit[1]}( uv + o, dummy );
		if ( k == 0 ) { h = s; cav = dummy; }
		else if ( k == 1 ) hx = s;
		else if ( k == 2 ) hx -= s;
		else if ( k == 3 ) hy = s;
		else hy -= s;
	}`;
  const f = m.fragmentShader;
  m.fragmentShader = `${f.slice(0, main)}uniform int uBakeTaps; // v2/loading: one call site\n${f.slice(main, hit.index)}${loop}${f.slice(hit.index + hit[0].length)}`;
  m.uniforms.uBakeTaps = { value: 5 };
  return true;
}

/** Share of a bake queue's progress that is the program compile (the rest is the replay). */
export const COMPILE_SHARE = 0.6;

/** Rows per replayed strip: a full-target draw on a large target is replayed in strips. */
export const STRIP_ROWS = 128;

/**
 * Split each full-target draw (no scissor) on a target taller than STRIP_ROWS into scissored
 * strips, so one heavy bake becomes several short GPU jobs (each fenced, each counted). A
 * strip clears only its own rows (the clear follows the scissor), so the result is the same.
 * @param {BakeDraw[]} draws
 * @returns {BakeDraw[]}
 */
export function splitDraws(draws) {
  /** @type {BakeDraw[]} */
  const out = [];
  for (const d of draws) {
    const tg = d.target;
    const h = tg?.height ?? 0;
    if (!tg || d.scissorTest || h <= STRIP_ROWS || !tg.scissor?.clone) {
      out.push(d);
      continue;
    }
    for (let y = 0; y < h; y += STRIP_ROWS) {
      const scissor = tg.scissor.clone();
      scissor.set(0, y, tg.width, Math.min(STRIP_ROWS, h - y));
      out.push({ ...d, scissorTest: true, scissor });
    }
  }
  return out;
}

/**
 * @param {any} renderer
 * @param {BakeDraw[]} recorded
 */
export function createBakeQueue(renderer, recorded) {
  const draws = splitDraws(recorded);
  let started = false;
  let compiled = 0;
  let compileFailed = false;
  let drawn = 0;
  /** Draws the GPU has finished (fence signalled). */
  let finished = 0;
  /** @type {any} */
  let fence = null;
  let disposed = false;
  /** @type {any} */
  const gl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
  const canFence = !!(gl && typeof gl.fenceSync === 'function');

  /** True when the last replayed draw is done on the GPU (or fences are not available). */
  function gpuDone() {
    if (!fence) return true;
    let ok = true;
    try {
      ok = gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED;
    } catch {
      ok = true;
    }
    if (ok) {
      try {
        gl.deleteSync(fence);
      } catch {
        /* lost context */
      }
      fence = null;
      finished = drawn;
    }
    return ok;
  }
  const t = { compileMs: 0, drawMs: 0, perDraw: /** @type {number[]} */ ([]) };
  let t0 = 0;

  /** Put each mesh's material back to what it was at the draw. */
  function useMats(d) {
    /** @type {Array<[any, any]>} */
    const undo = [];
    for (const [o, m] of d.mats) {
      if (o.material !== m) {
        undo.push([o, o.material]);
        o.material = m;
      }
    }
    return () => {
      for (const [o, m] of undo) o.material = m;
    };
  }

  function withTarget(d, fn) {
    const prev = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    const tg = d.target;
    const keep = tg ? { scissorTest: tg.scissorTest, scissor: tg.scissor?.clone?.(), viewport: tg.viewport?.clone?.() } : null;
    const undoMats = useMats(d);
    try {
      if (tg) {
        tg.scissorTest = d.scissorTest;
        if (d.scissor) tg.scissor.copy(d.scissor);
        if (d.viewport) tg.viewport.copy(d.viewport);
      }
      renderer.autoClear = d.autoClear;
      renderer.setRenderTarget(tg);
      return fn();
    } finally {
      renderer.setRenderTarget(prev);
      renderer.autoClear = prevAuto;
      if (tg && keep) {
        tg.scissorTest = keep.scissorTest;
        if (keep.scissor) tg.scissor.copy(keep.scissor);
        if (keep.viewport) tg.viewport.copy(keep.viewport);
      }
      undoMats();
    }
  }

  function disposeAll() {
    if (disposed) return;
    disposed = true;
    const mats = new Set();
    const geos = new Set();
    for (const d of draws) {
      for (const [o, m] of d.mats) {
        mats.add(m);
        if (o.geometry) geos.add(o.geometry);
      }
    }
    for (const m of mats) m.dispose?.();
    for (const g of geos) g.dispose?.();
  }

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  return {
    draws,
    /** Start compiling every captured program (no draw yet). Safe to call twice. */
    start() {
      if (started) return;
      started = true;
      t0 = now();
      if (!draws.length) return;
      for (const d of recorded) {
        let job;
        try {
          job = withTarget(d, () => renderer.compileAsync(d.scene, d.camera));
        } catch (e) {
          job = Promise.reject(e);
        }
        const i = t.perDraw.length;
        t.perDraw.push(-1);
        Promise.resolve(job).then(
          () => {
            t.perDraw[i] = Math.round(now() - t0);
            compiled++;
            if (compiled === recorded.length) t.compileMs = Math.round(now() - t0);
          },
          () => {
            compileFailed = true; // the draw compiles it then (blocking, but it still bakes)
            compiled++;
          },
        );
      }
    },
    /** Every program compiled (or failed to compile asynchronously). */
    get compiled() {
      return compiled >= recorded.length;
    },
    get compileFailed() {
      return compileFailed;
    },
    /** Replay the next captured draw once every program is ready. Returns true when a draw ran. */
    step() {
      if (!started) this.start();
      if (!gpuDone()) return false;
      if (drawn >= draws.length || compiled < recorded.length) return false;
      const d = draws[drawn++];
      const a = now();
      withTarget(d, () => renderer.render(d.scene, d.camera));
      t.drawMs += now() - a;
      if (canFence) {
        try {
          fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          gl.flush();
        } catch {
          fence = null;
        }
      }
      if (!fence) finished = drawn;
      if (drawn === draws.length) disposeAll();
      return true;
    },
    /** Replay everything now (no loading screen: tests and tools). */
    flush() {
      if (!started) this.start();
      compiled = recorded.length;
      if (fence) {
        try {
          gl.deleteSync(fence);
        } catch {
          /* lost context */
        }
        fence = null;
      }
      while (drawn < draws.length) {
        const d = draws[drawn++];
        withTarget(d, () => renderer.render(d.scene, d.camera));
      }
      finished = drawn;
      disposeAll();
    },
    /** Every draw replayed and finished on the GPU. */
    get done() {
      if (drawn >= draws.length) gpuDone();
      return finished >= draws.length;
    },
    /**
     * Finished units, as a fraction in thousandths: COMPILE_SHARE for the programs (each
     * recorded draw counts once, the moment its program is ready, so draws that share one
     * slow program all land together) and the rest for the strips finished on the GPU.
     */
    progress() {
      const c = Math.min(compiled, recorded.length) / Math.max(1, recorded.length);
      const d = draws.length ? finished / draws.length : 1;
      return { done: Math.round(1000 * (COMPILE_SHARE * c + (1 - COMPILE_SHARE) * d)), total: 1000 };
    },
    /** Recorded draws whose program is ready, and how many there are (the step line). */
    programs: () => ({ ready: Math.min(compiled, recorded.length), total: recorded.length }),
    timings: () => ({ ...t, perDraw: [...t.perDraw], drawMs: Math.round(t.drawMs), draws: recorded.length, strips: draws.length }),
  };
}
