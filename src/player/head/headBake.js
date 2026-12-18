/**
 * The head bake pipeline, shared by the worker and the main-thread fallback. Pure: posts
 * plain typed arrays through `post(msg, transfer)`.
 */
import { buildHead } from './headMesh.js';
import { buildHair } from './headHair.js';
import { bakeSkin } from './headTexture.js';

/** Map sizes by quality tier (spec 3.3, trimmed: Ultra shares High's sizes). */
export const TEX_SIZE = { low: 512, medium: 1024, high: 1024, ultra: 1024 };

function packMesh(m) {
  const out = { position: m.position, normal: m.normal, uv: m.uv, ao: m.ao, curv: m.curv, index: m.index };
  return [out, [m.position.buffer, m.normal.buffer, m.uv.buffer, m.ao.buffer, m.curv.buffer, m.index.buffer]];
}
function packHair(h) {
  return [h, [h.position.buffer, h.normal.buffer, h.uv.buffer, h.color.buffer, h.ao.buffer, h.index.buffer]];
}
function packTex(t) {
  return [t, [t.albedo.buffer, t.normal.buffer, t.rough.buffer]];
}

/**
 * @param {{ tier: string, levels?: number[] }} req
 * @param {(msg: object, transfer: ArrayBuffer[]) => void} post
 */
export function runBake(req, post) {
  const tier = req.tier ?? 'medium';
  const wantL0 = tier !== 'low';
  // 1. Far and game-camera levels, the game-camera groom.
  const l2 = buildHead(2);
  const l1 = buildHead(1);
  {
    const [a, ta] = packMesh(l2);
    post({ type: 'mesh', level: 2, mesh: a }, ta);
  }
  const hair1 = buildHair(1);
  {
    const [h, th] = packHair(hair1);
    post({ type: 'hair', level: 1, hair: h }, th);
  }
  // 2. Small maps from level 1 (painted eyes from its windows' fill).
  const small = bakeSkin(l1, l1.fill, 256);
  // Keep a copy of level 1 for the full-size bake (its buffers are handed to the main thread).
  const l1keep = { position: l1.position.slice(), normal: l1.normal.slice(), uv: l1.uv.slice(), ao: l1.ao.slice(), region: l1.region, index: l1.index.slice() };
  {
    const [a, ta] = packMesh(l1);
    post({ type: 'mesh', level: 1, mesh: a }, ta);
    const [t, tt] = packTex(small);
    post({ type: 'tex', tex: t }, tt);
  }
  // 3. Close-up level and groom.
  let l0 = null;
  if (wantL0) {
    l0 = buildHead(0);
    const hair0 = buildHair(0);
    const [h, th] = packHair(hair0);
    post({ type: 'hair', level: 0, hair: h }, th);
  }
  // 4. Full-size maps for the tier, from the finest mesh available.
  const full = bakeSkin(l0 ? [l1keep, l0] : [l1keep], l0 ? l0.fill : l1.fill, TEX_SIZE[tier] ?? 1024);
  if (l0) {
    const [a, ta] = packMesh(l0);
    post({ type: 'mesh', level: 0, mesh: a }, ta);
  }
  const [t, tt] = packTex(full);
  post({ type: 'tex', tex: t, final: true }, tt);
}
