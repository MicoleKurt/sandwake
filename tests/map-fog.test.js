import { describe, it, expect } from 'vitest';
import { CONV, createFog, revealFog, encodeFog, decodeFog, softenFogBits } from '../src/ui/map.js';

const N = CONV.FOG_N;
const CELL = (2 * CONV.HALF) / N;
const seenCount = (data) => data.reduce((n, v) => n + (v >= 128 ? 1 : 0), 0);
const threshold = (data) => Uint8Array.from(data, (v) => (v >= 128 ? 1 : 0));

function blobMask(seed) {
  let s = seed;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const fog = createFog();
  for (let i = 0; i < 12; i++) revealFog(fog.data, (rand() - 0.5) * 11000, (rand() - 0.5) * 11000, 200 + rand() * 900);
  return fog.data;
}

describe('revealFog', () => {
  it('marks a disc of the right size', () => {
    const fog = createFog();
    expect(revealFog(fog.data, 0, 0, 700)).toBe(true);
    // Cells reach 128 half way down the 93.75 m ramp.
    const r = (700 - CONV.FOG_RAMP / 2) / CELL;
    const expected = Math.PI * r * r;
    expect(Math.abs(seenCount(fog.data) - expected) / expected).toBeLessThan(0.05);
  });

  it('is monotonic and reports no change when nothing is new', () => {
    const fog = createFog();
    revealFog(fog.data, 100, 100, 700);
    const before = fog.data.slice();
    expect(revealFog(fog.data, 100, 100, 350)).toBe(false);
    expect(fog.data).toEqual(before);
    revealFog(fog.data, 400, 100, 350);
    for (let i = 0; i < before.length; i++) expect(fog.data[i]).toBeGreaterThanOrEqual(before[i]);
  });

  it('clips at the chart edge', () => {
    const fog = createFog();
    expect(() => revealFog(fog.data, 5990, -5990, 700)).not.toThrow();
    expect(fog.data[N - 1]).toBe(255);
  });
});

describe('encodeFog / decodeFog', () => {
  const cases = {
    empty: new Uint8Array(N * N),
    full: new Uint8Array(N * N).fill(255),
    blobs: blobMask(7),
    moreBlobs: blobMask(12345),
  };
  for (const [name, data] of Object.entries(cases)) {
    it(`round-trips the ${name} mask`, () => {
      const str = encodeFog(data);
      expect(str.startsWith('F1.')).toBe(true);
      expect(threshold(decodeFog(str))).toEqual(threshold(data));
    });
  }

  it('softens edges without crossing the threshold', () => {
    const bits = threshold(blobMask(99));
    const soft = softenFogBits(bits);
    expect(threshold(soft)).toEqual(bits);
    expect(soft.some((v) => v > 128 && v < 255)).toBe(true);
  });

  it('gives an empty mask for malformed input', () => {
    const good = encodeFog(blobMask(3));
    for (const bad of ['', 'garbage', 'F1.', 'F1.!!!!', 'F2.' + good.slice(3), good.slice(0, good.length - 8), null, 42]) {
      const out = decodeFog(/** @type {any} */ (bad));
      expect(out.length).toBe(N * N);
      expect(seenCount(out)).toBe(0);
    }
  });

  it('keeps a 20-stamp trail under 2 KB', () => {
    const fog = createFog();
    for (let i = 0; i < 20; i++) revealFog(fog.data, -3000 + i * 310, Math.sin(i * 0.7) * 1500, i % 3 ? 350 : 700);
    expect(encodeFog(fog.data).length).toBeLessThan(2048);
  });
});
