/**
 * IEEE half-float packing for HalfFloatType DataTextures built in workers.
 * @module world/halfFloat
 */
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/**
 * Float32 to IEEE half (round to nearest), as used by HalfFloatType textures.
 * @param {number} v
 * @returns {number}
 */
export function toHalf(v) {
  f32[0] = v;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  let e = ((x >>> 23) & 0xff) - 127 + 15;
  let m = x & 0x7fffff;
  if (e >= 31) return sign | 0x7bff; // clamp to the largest finite half
  if (e <= 0) {
    if (e < -10) return sign;
    m |= 0x800000;
    const shift = 14 - e;
    let h = m >> shift;
    if ((m >> (shift - 1)) & 1) h += 1;
    return sign | h;
  }
  let h = sign | (e << 10) | (m >> 13);
  if (m & 0x1000) h += 1; // round (may carry into the exponent, which is still correct)
  return h;
}

/**
 * Half float to float (tests and debugging).
 * @param {number} h
 */
export function fromHalf(h) {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * Math.pow(2, -14) * (m / 1024);
  if (e === 31) return s * 65504;
  return s * Math.pow(2, e - 15) * (1 + m / 1024);
}

