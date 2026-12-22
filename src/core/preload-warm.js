/**
 * Pure helpers for the warm frames (docs/specs/loading.md L4.2): which objects are hidden,
 * grouped by top-level ancestor; forcing a group drawable for one frame and restoring every
 * value afterwards (also when the draw throws); the quiet-frame detector.
 * @module core/preload-warm
 */

/** @param {any} o */
const drawable = (o) => !!(o && (o.isMesh || o.isPoints || o.isLine || o.isSprite) && o.material);

/**
 * Hidden drawable objects of `root`, grouped by the child of `root` they live under.
 * An object counts as hidden when it or any ancestor below `root` has `visible === false`,
 * or it is an instanced mesh with `count === 0`.
 * @param {any} root a scene
 * @param {(o: any) => boolean} [skip] objects (and their subtrees) to leave alone
 * @returns {{ top: any, objects: any[] }[]}
 */
export function hiddenGroups(root, skip = () => false) {
  /** @type {Map<any, any[]>} */
  const groups = new Map();
  const walk = (o, top, hidden) => {
    if (skip(o)) return;
    const h = hidden || o.visible === false;
    if (drawable(o) && (h || (o.isInstancedMesh && o.count === 0))) {
      let list = groups.get(top);
      if (!list) groups.set(top, (list = []));
      list.push(o);
    }
    for (const c of o.children || []) walk(c, top, h);
  };
  for (const c of root.children || []) walk(c, c, false);
  return [...groups].map(([top, objects]) => ({ top, objects }));
}

/**
 * Make `objects` drawable (visible up to `root`, not frustum culled, at least one instance)
 * and return a function that puts every changed value back.
 * @param {any} root
 * @param {any[]} objects
 * @returns {() => void}
 */
export function forceDrawable(root, objects) {
  /** @type {Array<[any, string, any]>} */
  const undo = [];
  const set = (o, key, v) => {
    if (o[key] === v) return;
    undo.push([o, key, o[key]]);
    o[key] = v;
  };
  for (const o of objects) {
    for (let p = o; p && p !== root; p = p.parent) set(p, 'visible', true);
    set(o, 'frustumCulled', false);
    if (o.isInstancedMesh && o.count === 0) set(o, 'count', 1);
  }
  return () => {
    for (let i = undo.length - 1; i >= 0; i--) {
      const [o, key, v] = undo[i];
      o[key] = v;
    }
    undo.length = 0;
  };
}

/**
 * Run `draw` with `objects` forced drawable; always restores.
 * @param {any} root @param {any[]} objects @param {() => void} draw
 */
export function drawWith(root, objects, draw) {
  const restore = forceDrawable(root, objects);
  try {
    draw();
  } finally {
    restore();
  }
}

/**
 * Quiet-frame detector: a frame is quiet when the renderer created no program, texture or
 * geometry since the previous one. `push(info)` returns the run of quiet frames so far.
 */
export function createQuiet() {
  let last = '';
  let run = 0;
  return {
    /** @param {{ programs?: any[]|null, memory?: { geometries: number, textures: number } }} info */
    push(info) {
      const key = `${info.programs ? info.programs.length : 0}/${info.memory?.geometries ?? 0}/${info.memory?.textures ?? 0}`;
      run = key === last ? run + 1 : 0;
      last = key;
      return run;
    },
    reset() {
      run = 0;
      last = '';
    },
    get run() {
      return run;
    },
  };
}

/**
 * Compile what a frame would draw, without drawing it: runs `fn` with `renderer.render`
 * replaced by a call to `compileAsync` for the same scene and camera (with the render target
 * `fn` bound at that moment, so the program keys match the real draw). Materials that only a
 * real frame meets (the post chain's quads, materials a system swaps in) then compile in
 * parallel, instead of one after another inside the first real draw (measured: 25 blocking
 * program-status waits, 3.7 s of a 5.3 s frame, the bar frozen meanwhile).
 * Returns the number of new programs and a live count of finished compile jobs.
 * @param {any} renderer
 * @param {(scene: any, camera: any) => Promise<any>} compileAsync the renderer's own method
 * @param {() => void} fn
 */
export function compileFrame(renderer, compileAsync, fn) {
  const count = () => (renderer.info?.programs || []).length;
  const before = count();
  /** @type {Promise<any>[]} */
  const jobs = [];
  const render = renderer.render;
  renderer.render = function compileOnly(scene, camera) {
    try {
      jobs.push(Promise.resolve(compileAsync.call(renderer, scene, camera)).catch(() => {}));
    } catch {
      /* the real draw compiles it */
    }
  };
  try {
    fn();
  } finally {
    renderer.render = render;
  }
  let done = 0;
  for (const j of jobs) j.then(() => done++);
  return {
    /** Programs created by the compile (0: the real draw can follow at once). */
    fresh: count() - before,
    total: jobs.length,
    get done() {
      return done;
    },
    get ready() {
      return done >= jobs.length;
    },
  };
}
