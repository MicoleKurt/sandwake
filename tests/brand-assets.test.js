import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const brand = path.join(root, 'public', 'brand');
const read = (f) => readFileSync(path.join(brand, f), 'utf8');

/** docs/brand.md palette: the only colours the brand files may use. */
const PALETTE = {
  night: '#0e0a07',
  umber1: '#1a120b',
  umber2: '#22170d',
  umber3: '#2c1d10',
  ember: '#7a3d16',
  bone: '#f3ead8',
  dust: '#c9bda6',
  dune: '#d9b77e',
  goldDeep: '#b8842f',
  gold: '#e8b860',
  goldLight: '#f6dc9a',
};

const SVGS = ['logo.svg', 'logo-light.svg', 'logo-mark.svg', 'wordmark.svg', 'favicon.svg', 'icon-any.svg', 'icon.svg', 'social-card.svg'];
const PNGS = {
  'favicon-16.png': [16, 16],
  'favicon-32.png': [32, 32],
  'icon-192.png': [192, 192],
  'icon-512.png': [512, 512],
  'apple-touch-icon.png': [180, 180],
  'icon-maskable-512.png': [512, 512],
  'social-card.png': [1280, 640],
};

function pngSize(buf) {
  expect(buf.readUInt32BE(0)).toBe(0x89504e47);
  expect(buf.toString('ascii', 12, 16)).toBe('IHDR');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

/** WCAG relative luminance and contrast ratio. */
function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('brand files', () => {
  it('has every SVG, PNG and the manifest', () => {
    for (const f of [...SVGS, ...Object.keys(PNGS), 'site.webmanifest']) expect(existsSync(path.join(brand, f)), f).toBe(true);
    expect(existsSync(path.join(root, 'public', 'favicon.svg'))).toBe(true);
  });

  it('keeps public/favicon.svg a copy of public/brand/favicon.svg', () => {
    const norm = (s) => s.replace(/\r\n/g, '\n');
    expect(norm(readFileSync(path.join(root, 'public', 'favicon.svg'), 'utf8'))).toBe(norm(read('favicon.svg')));
  });

  it('writes clean hand-made SVG: a viewBox, no text but the card line, no images, no remote links', () => {
    for (const f of SVGS) {
      const s = read(f);
      expect(s, f).toMatch(/<svg\b[^>]*\bviewBox="[\d.\s-]+"/);
      expect(s, f).not.toMatch(/<image\b|<foreignObject\b|<script\b|@import|@font-face/i);
      if (f !== 'social-card.svg') expect(s, f).not.toMatch(/<text\b/);
      else expect(s.match(/<text\b/g)?.length).toBe(1);
      const urls = [...s.matchAll(/\b(?:https?:)?\/\/[^\s"')]+/g)].map((m) => m[0]);
      expect(urls.filter((u) => u !== 'http://www.w3.org/2000/svg'), f).toEqual([]);
      expect(s, f).not.toMatch(/\b(?:xlink:)?href="(?!#)/);
    }
  });

  it('uses only palette colours', () => {
    const allowed = new Set(Object.values(PALETTE));
    for (const f of SVGS) {
      const colours = [...read(f).matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0].toLowerCase());
      for (const c of colours) expect(allowed.has(c), `${f}: ${c}`).toBe(true);
    }
  });

  const BANNED = [
    [116, 104, 117, 109, 112, 101, 114],
    [109, 97, 107, 101, 114, 32, 104, 111, 111, 107],
  ];

  it('keeps the wake teal and any other work out of the logo', () => {
    for (const f of SVGS) {
      const s = read(f).toLowerCase();
      expect(s).not.toContain('#58d6c4');
      // Assembled from char codes so the terms never appear in the repository.
      for (const codes of BANNED) expect(s).not.toContain(String.fromCharCode(...codes));
    }
  });

  it('renders PNGs at the sizes their names and the manifest promise', () => {
    for (const [f, size] of Object.entries(PNGS)) expect(pngSize(readFileSync(path.join(brand, f))), f).toEqual(size);
  });

  it('has a manifest whose icons exist at their stated sizes', () => {
    const m = JSON.parse(read('site.webmanifest'));
    expect(m.name).toBe('Sandwake');
    expect(m.short_name).toBe('Sandwake');
    expect(m.start_url).toBe('../');
    expect(m.background_color).toBe(PALETTE.night);
    expect(m.theme_color).toBe(PALETTE.night);
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    for (const icon of m.icons) {
      const [w, h] = icon.sizes.split('x').map(Number);
      expect(pngSize(readFileSync(path.join(brand, icon.src))), icon.src).toEqual([w, h]);
    }
  });

  it('keeps text colours readable on the Night ground (7:1 or better)', () => {
    for (const c of [PALETTE.bone, PALETTE.dust, PALETTE.gold, PALETTE.goldLight]) {
      expect(contrast(c, PALETTE.night), c).toBeGreaterThanOrEqual(7);
    }
  });

  it('ships nothing in public/brand that the brand does not list', () => {
    const listed = new Set([...SVGS, ...Object.keys(PNGS), 'site.webmanifest']);
    for (const f of readdirSync(brand)) expect(listed.has(f), f).toBe(true);
  });
});
