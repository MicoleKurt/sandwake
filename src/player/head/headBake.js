/**
 * The head bake pipeline, shared by the worker and the main-thread fallback. Pure: posts
 * plain typed arrays through `post(msg, transfer)`.
 */
import { buildHead } from './headMesh.js';
import { buildHair } from './headHair.js';
import { bakeSkin } from './headTexture.js';
import { hoodHair } from './headHood.js';

/** Map sizes by quality tier (spec 3.3; round 5: Ultra bakes 2048). */
export const TEX_SIZE = { low: 512, medium: 1024, high: 1024, ultra: 2048 };

function packMesh(m) {
  const out = { position: m.position, normal: m.normal, uv: m.uv, ao: m.ao, curv: m.curv, lid: m.lid, thin: m.thin, index: m.index };
  return [out, [m.position.buffer, m.normal.buffer, m.uv.buffer, m.ao.buffer, m.curv.buffer, m.lid.buffer, m.thin.buffer, m.index.buffer]];
}
function packHair(h) {
  return [h, [h.position.buffer, h.normal.buffer, h.uv.buffer, h.color.buffer, h.ao.buffer, h.tangent.buffer, h.strand.buffer, h.index.buffer]];
}
function packTex(t) {
  return [t, [t.albedo.buffer, t.normal.buffer, t.rough.buffer]];
}

/**
 * @param {{ tier: string, upgrade?: boolean }} req upgrade: only what a page started on a lower tier
 *   lacks (the close-up mesh and groom, and the maps at the new tier's size)
 * @param {(msg: object, transfer: ArrayBuffer[]) => void} post
 */
export function runBake(req, post) {
  const tier = req.tier ?? 'medium';
  if (req.upgrade) {
    bakeClose(tier, post);
    return;
  }
  const wantL0 = tier !== 'low';
  // 1. The far level with its own small map (its eyes are painted on closed lids).
  const l2 = buildHead(2);
  const far = bakeSkin(l2, 512, { far: true });
  {
    const [a, ta] = packMesh(l2);
    post({ type: 'mesh', level: 2, mesh: a }, ta);
    const [t, tt] = packTex(far);
    post({ type: 'tex', tex: t, far: true }, tt);
  }
  // 2. The game-camera level, its groom, and a small map to start with.
  const l1 = buildHead(1);
  const small = bakeSkin(l1, 256);
  const l1keep = wantL0 ? null : { ...l1, position: l1.position.slice(), normal: l1.normal.slice(), uv: l1.uv.slice(), ao: l1.ao.slice(), index: l1.index.slice() };
  {
    const [a, ta] = packMesh(l1);
    post({ type: 'mesh', level: 1, mesh: a }, ta);
    const [t, tt] = packTex(small);
    post({ type: 'tex', tex: t }, tt);
  }
  {
    const g1 = buildHair(1);
    g1.hood = hoodHair(g1);
    const [h, th] = packHair(g1);
    post({ type: 'hair', level: 1, hair: h }, th);
  }
  // 3. Close-up level and groom; 4. full-size maps for the tier, from the finest mesh available.
  if (wantL0) bakeClose(tier, post);
  else {
    const [t, tt] = packTex(bakeSkin(l1keep, TEX_SIZE[tier] ?? 1024));
    post({ type: 'tex', tex: t, final: true }, tt);
  }
}

function bakeClose(tier, post) {
  const l0 = buildHead(0);
  const [h, th] = packHair(buildHair(0));
  post({ type: 'hair', level: 0, hair: h }, th);
  const full = bakeSkin(l0, TEX_SIZE[tier] ?? 1024);
  const [a, ta] = packMesh(l0);
  post({ type: 'mesh', level: 0, mesh: a }, ta);
  const [t, tt] = packTex(full);
  post({ type: 'tex', tex: t, final: true }, tt);
}
