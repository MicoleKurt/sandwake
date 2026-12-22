import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(root, 'index.html'), 'utf8');
const head = html.slice(0, html.indexOf('</head>'));
const PAGES = 'https://micolekurt.github.io/sandwake/';

function meta(key) {
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const k = /\b(?:property|name)\s*=\s*"([^"]+)"/i.exec(m[0])?.[1];
    if (k === key) return /\bcontent\s*=\s*"([^"]*)"/i.exec(m[0])?.[1] ?? null;
  }
  return null;
}
const link = (rel) => [...head.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).filter((l) => new RegExp(`\\brel="${rel}"`).test(l));
const href = (l) => /\bhref="([^"]+)"/.exec(l)?.[1];

describe('index.html head tags', () => {
  it('has the title, description, theme colour and viewport', () => {
    expect(head).toMatch(/<title>Sandwake[^<]+<\/title>/);
    expect(meta('description')?.length).toBeGreaterThan(80);
    expect(meta('theme-color')).toBe('#0e0a07');
    expect(meta('viewport')).toContain('viewport-fit=cover');
  });

  it('links the icons and manifest with relative paths that exist in public/', () => {
    const icons = [...link('icon'), ...link('apple-touch-icon'), ...link('manifest')];
    expect(icons.length).toBe(5);
    for (const l of icons) {
      const h = href(l);
      expect(h, l).toMatch(/^\.\/brand\//);
      expect(() => readFileSync(path.join(root, 'public', h))).not.toThrow();
    }
  });

  it('points Open Graph and Twitter at the social card on the Pages base', () => {
    expect(href(link('canonical')[0])).toBe(PAGES);
    expect(meta('og:url')).toBe(PAGES);
    expect(meta('og:image')).toBe(`${PAGES}brand/social-card.png`);
    expect(meta('twitter:image')).toBe(meta('og:image'));
    expect(meta('og:image:width')).toBe('1280');
    expect(meta('og:image:height')).toBe('640');
    expect(meta('og:image:alt')?.length).toBeGreaterThan(20);
    expect(meta('twitter:card')).toBe('summary_large_image');
    for (const k of ['og:title', 'og:description', 'twitter:title', 'twitter:description']) expect(meta(k), k).toBeTruthy();
  });
});

describe('check-release social card check', () => {
  const credit =
    "Inspired by classic desert science fiction, including Frank Herbert's Dune. Sandwake is an original work and is not affiliated with or endorsed by the Dune franchise.";

  /** A tiny fake build with the real head tags; returns [exit code, output]. */
  function run(card) {
    const dir = mkdtempSync(path.join(tmpdir(), 'sandwake-release-'));
    try {
      const dist = path.join(dir, 'dist');
      mkdirSync(path.join(dist, 'assets'), { recursive: true });
      mkdirSync(path.join(dist, 'brand'));
      writeFileSync(path.join(dist, 'index.html'), `<!doctype html><html><head>${head.slice(head.indexOf('<meta'))}</head><body></body></html>`);
      writeFileSync(path.join(dist, 'assets', 'index.js'), `export const credits = ${JSON.stringify(credit)};`);
      if (card) copyFileSync(path.join(root, 'public', 'brand', card), path.join(dist, 'brand', 'social-card.png'));
      writeFileSync(path.join(dir, 'README.md'), `# Sandwake\n\n${credit}\n`);
      try {
        const out = execFileSync(process.execPath, [path.join(root, 'tools', 'check-release.mjs'), '--no-git', '--dist', dist, '--readme', path.join(dir, 'README.md')], { encoding: 'utf8', stdio: 'pipe' });
        return [0, out];
      } catch (e) {
        return [e.status, `${e.stdout}${e.stderr}`];
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('passes without a warning when the card is a 1280x640 PNG', () => {
    const [code, out] = run('social-card.png');
    expect(out).not.toMatch(/warning/);
    expect(code).toBe(0);
  });

  it('fails when the card is missing or the wrong size', () => {
    const [missing, out1] = run(null);
    expect(missing).toBe(1);
    expect(out1).toMatch(/does not contain/);
    const [wrong, out2] = run('icon-512.png');
    expect(wrong).toBe(1);
    expect(out2).toMatch(/512x512/);
  });
});
