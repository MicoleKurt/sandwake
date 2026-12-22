/**
 * The buildings of the desert (v2-structures plan 4): the drowned town, the way-station and
 * the lone works. Created, updated and disposed by the dressing system, which owns the layout.
 *
 * Drawing: walls are unique, so each site is merged into 38 m chunks, one draw each, with
 * baked occlusion. Level 0 (full kit) near, level 1 (plain walls, openings, roofs) in the
 * middle distance and as the shadow caster of both, one outline mesh a site beyond that; the
 * levels dither into each other by distance in the shader. Loose bricks and stones are
 * instanced across all sites. The sand among the walls is the terrain's own material.
 *
 * Ground: `ctx.world.heightAt` is wrapped with the drift grid of each site (a cell table
 * answers "no building here" in one lookup) and `ctx.world.rockDistance` with a keep-out disc
 * per site, so the Waker steers round people's houses as it does round rock.
 * @module world/structures
 */
import * as THREE from 'three';
import { atmoRefs, tierOf } from '../beaconLook/stoneMaterial.js';
import { driftJob, driftMesh } from './drift.js';
import { Mesher, DETAIL, buildBuilding, planRubble, stoneBox } from './kit.js';
import { LAYER } from './masonGen.js';
import { createStructureMaterial } from './material.js';
import { createSolidGrid, solidsOf } from './collide.js';
import { cliffCandidates, planCliff } from './cliff.js';
import { groundLook, readGroundLook } from './propSand.js';

/** Level distances per preset (m): level 0 to 1, level 1 to 2, outline cull, sand skin, loose stones. */
export const LOD = Object.freeze({
  low: Object.freeze({ near: 18, mid: 110, far: 2600, skin: 400, loose: 36 }),
  medium: Object.freeze({ near: 34, mid: 190, far: 4000, skin: 500, loose: 70 }),
  high: Object.freeze({ near: 60, mid: 320, far: 5200, skin: 600, loose: 140 }),
  ultra: Object.freeze({ near: 90, mid: 450, far: 6500, skin: 800, loose: 210 }),
});
const CHUNK = 38;
const CELL = 128;
/** Levels are chosen again after this much camera travel, so chunks come on only this much early. */
const STEP = 7;
const LOOSE_STEP = 20;

function toGeometry(b) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(b.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(b.normal, 4, true));
  g.setAttribute('uv', new THREE.BufferAttribute(b.uv, 2));
  g.setAttribute('aW', new THREE.BufferAttribute(b.aW, 4, true));
  g.setAttribute('aS', new THREE.BufferAttribute(b.aS, 4, true));
  g.setIndex(new THREE.BufferAttribute(b.index, 1));
  g.computeBoundingSphere();
  return g;
}

/**
 * @param {import('../../main.js').Ctx} ctx
 * @param {{ sites: any[], root: THREE.Group, sandAt: (x: number, z: number) => number[], discs?: Array<{x: number, z: number, keep: number}>,
 *   cliff?: { routes: any[], beacons: any[], avoid: any[], seed: number, onPlan: (site: any) => void } }} o
 *   sites: plan records; sandAt: linear sand albedo at a world point; discs: more places the
 *   Waker keeps out of (the column ruins); cliff: what the settlement at a butte needs to choose
 *   its place once the rocks stand
 */
export function createStructures(ctx, o) {
  const { world, camera } = ctx;
  const w = /** @type {any} */ (world);
  const root = new THREE.Group();
  root.name = 'structures';
  o.root.add(root);
  const preset = () => ctx.quality.preset ?? ctx.quality.name ?? 'medium';
  const lod = () => LOD[preset()] ?? LOD.medium;
  let tier = tierOf(preset());
  const tierFn = () => tier;
  const atmo = atmoRefs(ctx);
  const terrainLook = ctx.systems?.world?.terrain?.look;
  const makeSand = terrainLook?.createSandPropMaterial;
  const bareHeight = w.terrainHeightAt ?? world.heightAt;

  const solids = createSolidGrid();
  /** @type {any[]} */
  const live = [];
  /** @type {Map<number, any>} */
  const cells = new Map();
  const cellKey = (i, j) => i * 4099 + j;
  /** @type {THREE.Material[]} */
  const mats = [];
  let ready = false;

  // ---- ground and keep-out
  const heightBefore = world.heightAt;
  const heightWithSites = (x, z) => {
    const h = heightBefore(x, z);
    const s = cells.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (s === undefined) return h;
    for (let i = 0; i < s.length; i++) {
      const p = s[i].plan;
      if (p.floorAt) {
        const f = p.floorAt(x - p.x, z - p.z);
        if (f > -1e8 && p.y + f > h) return p.y + f;
      }
      const d = s[i].drift.depth(x - s[i].plan.x, z - s[i].plan.z);
      if (d > 0.03) return Math.max(h, bareHeight(x, z) + d);
    }
    return h;
  };
  world.heightAt = heightWithSites;
  const discs = [...o.sites, ...(o.discs ?? [])];
  const rockBefore = world.rockDistance;
  const rockWithSites = (x, z) => {
    let d = rockBefore(x, z);
    for (let i = 0; i < discs.length; i++) {
      const s = discs[i];
      const e = Math.hypot(x - s.x, z - s.z) - s.keep;
      if (e < d) d = e;
    }
    return d > 0 ? d : 0;
  };
  world.rockDistance = rockWithSites;

  // ---- building (sliced)
  function materialsFor(site) {
    const c = o.sandAt(site.x, site.z);
    const sand = new THREE.Color(c[0], c[1], c[2]);
    const mk = (p) => {
      const m = createStructureMaterial({ tier: tierFn, sand, atmo, ...p });
      w.farShadow?.install(m, { lift: 'aW.y * 8.0 - 1.0' });
      mats.push(m);
      return m;
    };
    return { near: mk({}), mid: mk({}), far: mk({}), loose: mk({ loose: true }), sand };
  }

  /** Make a drift grid part of the ground people walk on. */
  function addGround(s) {
    const { plan, drift } = s;
    const R = drift.half;
    for (let i = Math.floor((plan.x - R) / CELL); i <= Math.floor((plan.x + R) / CELL); i++) {
      for (let j = Math.floor((plan.z - R) / CELL); j <= Math.floor((plan.z + R) / CELL); j++) {
        const k = cellKey(i, j);
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(s);
      }
    }
  }
  /** The drawn sand of a drift grid (site-local), or null. */
  function* skinMesh(plan, drift) {
    if (!makeSand) return null;
    const d = driftMesh(drift);
    if (!d.index.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3));
    g.setIndex(new THREE.BufferAttribute(d.index, 1));
    g.computeBoundingSphere();
    const m = makeSand({ x: plan.x, z: plan.z });
    if (terrainLook.sampleLook) {
      yield* groundLook(g, plan.x, plan.z, terrainLook.sampleLook);
      readGroundLook(m);
    }
    mats.push(m);
    const mesh = new THREE.Mesh(g, m);
    mesh.receiveShadow = true;
    return mesh;
  }

  function* buildSite(plan) {
    const drift = plan.ground ? { half: plan.r + 6, depth: () => 0, top: plan.ground } : yield* driftJob(plan, bareHeight);
    yield;
    const s = { plan, drift, group: new THREE.Group(), near: [], mid: [], far: null, skin: null, loose: [], mats: materialsFor(plan) };
    s.group.position.set(plan.x, plan.y, plan.z);
    s.group.name = `structures-${plan.kind}`;
    root.add(s.group);
    for (const c of solidsOf(plan, drift.top)) solids.add(c);
    addGround(s);
    yield;
    s.skin = plan.ground ? null : yield* skinMesh(plan, drift);
    if (s.skin) s.group.add(s.skin);
    yield;
    // The outline first: a town that is missing on the skyline is worse than a plain one.
    {
      const m = new Mesher(drift.top);
      let k = 0;
      for (const b of plan.buildings) {
        buildBuilding(m, b, DETAIL[2]);
        if (++k % 6 === 0) yield;
      }
      s.far = new THREE.Mesh(toGeometry(m.build()), s.mats.far);
      s.far.receiveShadow = true;
      s.group.add(s.far);
    }
    live.push(s);
    refreshAt.set(1e9, 0, 1e9);
    yield;
    const chunks = new Map();
    for (const b of plan.buildings) {
      const k = `${Math.floor(b.x / CHUNK)}:${Math.floor(b.z / CHUNK)}`;
      if (!chunks.has(k)) chunks.set(k, []);
      chunks.get(k).push(b);
    }
    for (const list of chunks.values()) {
      for (const L of [1, 0]) {
        const m = new Mesher(drift.top);
        for (const b of list) {
          buildBuilding(m, b, DETAIL[L]);
          yield;
        }
        if (!m.n) continue;
        const mesh = new THREE.Mesh(toGeometry(m.build()), L === 0 ? s.mats.near : s.mats.mid);
        mesh.receiveShadow = true;
        mesh.visible = false;
        s.group.add(mesh);
        const c = mesh.geometry.boundingSphere;
        const rec = { mesh, x: plan.x + c.center.x, z: plan.z + c.center.z, r: c.radius };
        if (L === 1) {
          mesh.castShadow = true;
          s.mid.push(rec);
        } else s.near.push(rec);
        yield;
      }
    }
    s.rubble = planRubble(plan, drift.top);
    s.built = true;
    // A finished site never moves: keep its scores of chunks, hidden ones too, out of the
    // renderer's matrix walk.
    s.group.updateMatrixWorld(true);
    s.group.updateMatrixWorld = () => {};
    yield;
  }

  // ---- loose stones
  const LOOSE_MAX = 900;
  function looseGeometry(kind) {
    const m = new Mesher(() => -10);
    if (kind === 2) stoneBox(m, 0, 0, 0, 0.39, 0.1, 0.19, { layer: LAYER.PLASTER, r: 0.02, jit: 0.02, seed: 77, hash: 0, noBottom: true });
    else stoneBox(m, 0, 0, 0, 0.34 + 0.1 * kind, 0.22 + 0.04 * kind, 0.27, { layer: LAYER.EATEN, r: 0.07, jit: 0.045, seed: 31 + kind * 9, hash: 0 });
    return toGeometry(m.build());
  }
  const loose = [];
  function makeLoose(sandMats) {
    for (let k = 0; k < 3; k++) {
      const g = looseGeometry(k);
      const a = new THREE.InstancedBufferAttribute(new Float32Array(LOOSE_MAX * 2), 2).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aLoose', a);
      const mesh = new THREE.InstancedMesh(g, sandMats.loose, LOOSE_MAX);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      mesh.name = 'structures-loose';
      root.add(mesh);
      loose.push({ mesh, a });
    }
  }
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(0, 0, 0, 'YXZ'), P = new THREE.Vector3(), S = new THREE.Vector3();
  function refreshLoose(cx, cz) {
    let site = null;
    let best = Infinity;
    for (const s of live) {
      if (!s.rubble) continue;
      const d = Math.hypot(s.plan.x - cx, s.plan.z - cz) - s.plan.r;
      if (d < best) {
        best = d;
        site = s;
      }
    }
    const reach = lod().loose;
    if (!site || best > reach) {
      for (const l of loose) l.mesh.count = 0;
      return;
    }
    if (!loose.length) makeLoose(site.mats);
    for (const l of loose) {
      l.mesh.material = site.mats.loose;
      l.mesh.castShadow = tier > 0;
      l.n = 0;
    }
    for (const r of site.rubble) {
      const x = site.plan.x + r.x, z = site.plan.z + r.z;
      if ((x - cx) ** 2 + (z - cz) ** 2 > reach * reach) continue;
      const l = loose[r.brick ? 2 : r.hash < 0.5 ? 0 : 1];
      if (l.n >= LOOSE_MAX) continue;
      E.set(r.pitch, r.yaw, r.roll);
      M.compose(P.set(x, site.plan.y + r.y, z), Q.setFromEuler(E), S.setScalar(r.s));
      l.mesh.setMatrixAt(l.n, M);
      l.a.setXY(l.n, r.hash * 0.95, site.plan.y + r.y);
      l.n++;
    }
    for (const l of loose) {
      l.mesh.count = l.n;
      l.mesh.instanceMatrix.needsUpdate = true;
      l.a.needsUpdate = true;
    }
  }

  // ---- visibility
  const refreshAt = new THREE.Vector3(1e9, 0, 1e9);
  const looseAt = new THREE.Vector3(1e9, 0, 1e9);
  let lastPreset = '';
  function refresh(cx, cz) {
    const L = lod();
    for (const s of live) {
      const d = Math.hypot(s.plan.x - cx, s.plan.z - cz);
      const edge = d - s.plan.r;
      s.group.visible = edge < L.far;
      if (!s.group.visible) continue;
      const done = !!s.built;
      s.mats.near.userData.uniforms.uBand.value.set(0, L.near);
      s.mats.mid.userData.uniforms.uBand.value.set(done ? L.near : 0, L.mid);
      s.mats.far.userData.uniforms.uBand.value.set(done ? L.mid : 0, 0);
      s.far.visible = !done || d + s.plan.r + STEP > L.mid * 0.94;
      if (s.skin) s.skin.visible = edge < L.skin;
      for (const c of s.near) c.mesh.visible = Math.hypot(c.x - cx, c.z - cz) - c.r < L.near + STEP;
      // Level 1 also casts the shadows of level 0, so it stays on right up to the camera.
      for (const c of s.mid) c.mesh.visible = done && Math.hypot(c.x - cx, c.z - cz) - c.r < L.mid + STEP;
    }
  }

  // ---- the settlement at the rock: chosen when the butte it wants has its outline
  /** @type {any[] | null} */
  let cands = null;
  let cliffJob = null;
  let cliffDone = !o.cliff;
  const hits = [];
  function tryCliff() {
    const scatter = /** @type {any} */ (ctx.systems?.scatter);
    if (!scatter?.landmarks?.length) return;
    cands ??= cliffCandidates(scatter.landmarks, o.cliff);
    const c = cands[0];
    if (!c) {
      cliffDone = true;
      return;
    }
    const radiusAt = (x, z) => {
      scatter.obstaclesNear(x, z, 60, hits);
      for (const q of hits) if (Math.abs(q.x - c.m.x) + Math.abs(q.z - c.m.z) < 0.01) return q.r;
      return 0;
    };
    if (!radiusAt(c.m.x + c.m.r, c.m.z)) return; // not built yet
    const site = planCliff(c, {
      groundAt: scatter.groundAt, radiusAt, sandAt: bareHeight, routes: o.cliff.routes, seed: o.cliff.seed,
      blocked: (x, z, r) => {
        scatter.obstaclesNear(x, z, r, hits);
        return hits.some((q) => q.r > 1.5 && Math.abs(q.x - c.m.x) + Math.abs(q.z - c.m.z) > 0.01);
      },
    });
    cands.shift();
    if (!site) return;
    cliffDone = true;
    o.sites.push(site);
    discs.push(site);
    o.cliff.onPlan(site);
    cliffJob = buildSite(site);
  }

  const api = {
    /** Plan records (final from creation). */
    sites: o.sites,
    solids,
    /** Building jobs in order: one generator per site, for the dressing job queue. */
    *jobs() {
      const cx = camera.position.x, cz = camera.position.z;
      const list = [...o.sites].sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
      for (const p of list) yield* buildSite(p);
      ready = true;
      refreshAt.set(1e9, 0, 1e9);
    },
    get ready() {
      return ready && cliffDone && !cliffJob;
    },
    live,
    /**
     * Sand drifted against things that are not buildings (the column ruins): walkable ground
     * and its mesh. Generator; returns { drift, mesh }.
     * @param {{ x: number, z: number, y: number, r: number, cell: number, stamps: any[], buildings: any[] }} plan
     */
    *drifted(plan) {
      const drift = yield* driftJob(plan, bareHeight);
      yield;
      const mesh = yield* skinMesh(plan, drift);
      if (mesh) mesh.position.set(plan.x, plan.y, plan.z);
      addGround({ plan, drift });
      return { drift, mesh };
    },
    /** Stone material for instanced ruin pieces at a site. */
    ruinMaterial(x, z) {
      const c = o.sandAt(x, z);
      const m = createStructureMaterial({ tier: tierFn, sand: new THREE.Color(c[0], c[1], c[2]), atmo, ruin: true });
      w.farShadow?.install(m, { lift: 'origin' });
      mats.push(m);
      return m;
    },
    update() {
      const t2 = tierOf(preset());
      if (t2 !== tier) {
        tier = t2;
        for (const m of mats) m.needsUpdate = true;
      }
      if (ready && !cliffDone) tryCliff();
      if (cliffJob) {
        const t0 = performance.now();
        const ms = ctx.state.mode === 'title' ? 6 : 1.5;
        do {
          if (cliffJob.next().done) {
            cliffJob = null;
            refreshAt.set(1e9, 0, 1e9);
          }
        } while (cliffJob && performance.now() - t0 < ms);
      }
      const c = camera.position;
      if (preset() !== lastPreset || Math.abs(c.x - refreshAt.x) + Math.abs(c.z - refreshAt.z) > STEP) {
        const all = preset() !== lastPreset || refreshAt.x > 1e8;
        lastPreset = preset();
        refreshAt.copy(c);
        refresh(c.x, c.z);
        // Stones are written to the GPU again, so they follow in longer steps.
        if (all || Math.abs(c.x - looseAt.x) + Math.abs(c.z - looseAt.z) > LOOSE_STEP) {
          looseAt.copy(c);
          refreshLoose(c.x, c.z);
        }
      }
      if (ctx.state.mode === 'foot') solids.push(ctx.state.player.position, ctx.state.player.velocity);
    },
    refresh() {
      refreshAt.set(1e9, 0, 1e9);
    },
    stats() {
      let near = 0, mid = 0, far = 0, bytes = 0;
      const count = (g) => {
        for (const a of Object.values(g.attributes)) bytes += a.array.byteLength;
        bytes += g.index.array.byteLength;
        return g.index.count / 3;
      };
      for (const s of live) {
        for (const c of s.near) near += count(c.mesh.geometry);
        for (const c of s.mid) mid += count(c.mesh.geometry);
        far += count(s.far.geometry);
      }
      return { sites: live.length, near, mid, far, mb: +(bytes / 1048576).toFixed(1), ready };
    },
    dispose() {
      if (world.heightAt === heightWithSites) world.heightAt = heightBefore;
      if (world.rockDistance === rockWithSites) world.rockDistance = rockBefore;
      root.traverse((x) => x.geometry?.dispose());
      for (const m of mats) m.dispose();
      root.removeFromParent();
    },
  };
  return api;
}
