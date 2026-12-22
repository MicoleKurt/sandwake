import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const style = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
const bootStart = html.indexOf('<div id="boot"');
const bootEnd = html.indexOf('<script type="module"');
const boot = html.slice(bootStart, bootEnd);

/** WCAG relative luminance contrast of two #rrggbb colours. */
function contrast(a, b) {
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

describe('index.html loading screen', () => {
  it('puts #boot and its critical style before the game script', () => {
    expect(bootStart).toBeGreaterThan(0);
    expect(bootEnd).toBeGreaterThan(bootStart);
    expect(html.indexOf('<style>')).toBeLessThan(html.indexOf('<script type="module"'));
    expect(style).toContain('#boot');
    expect(Buffer.byteLength(style, 'utf8')).toBeLessThan(8192);
  });

  it('has an accessible progressbar and one polite live region', () => {
    const track = boot.match(/<div class="b-track"[^>]*>/)?.[0] ?? '';
    for (const a of ['role="progressbar"', 'aria-label="Loading Sandwake"', 'aria-valuemin="0"', 'aria-valuemax="100"', 'aria-valuenow="0"', 'aria-valuetext=']) {
      expect(track).toContain(a);
    }
    expect(boot.match(/aria-live="polite"/g)?.length).toBe(1);
    expect(boot).toMatch(/class="b-step" aria-live="polite"/);
    expect(boot).toContain('<h1 class="b-sr">Sandwake</h1>');
  });

  it('has the stall message with Retry and Keep waiting, and every failure panel', () => {
    expect(boot).toMatch(/class="b-slow" role="alert" hidden/);
    expect(boot).toContain('data-act="wait"');
    for (const k of ['nogl', 'fetch', 'lost', 'error']) expect(boot).toContain(`data-err="${k}"`);
    expect(boot).not.toContain('Continue anyway'); // the touch gate is gone
  });

  it('respects reduced motion and uses only compositor animations', () => {
    expect(style).toMatch(/@media \(prefers-reduced-motion:reduce\)\{[^@]*animation:none/);
    for (const k of style.matchAll(/@keyframes [\w-]+\{([^}]*\{[^}]*\})+\}/g)) {
      expect(k[0]).toMatch(/^@keyframes [\w-]+\{(\w+\{(transform|opacity):[^}]*\})+\}$/);
    }
  });

  it('loads nothing from the network to paint: no image, font or external URL in #boot or its style', () => {
    expect(boot).not.toMatch(/<img|<image|url\(http|https?:\/\/(?!www\.w3\.org)/);
    expect(style).not.toMatch(/@font-face|@import|url\(/);
  });

  it('keeps text at 7:1 or more on the Night ground and no text under 11 px', () => {
    for (const c of ['#f3ead8', '#c9bda6', '#e8b860']) expect(contrast(c, '#0e0a07')).toBeGreaterThanOrEqual(7);
    for (const m of style.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(11);
  });

  it('allows slow phones 30 s before saying the script did not start', () => {
    expect(html).toContain('}, 30000);');
  });

  it('carries the head tags the loading screen relies on', () => {
    expect(html).toMatch(/<meta name="viewport" content="[^"]*viewport-fit=cover/);
    expect(html).toContain('<meta name="theme-color" content="#0e0a07" />');
    expect(html).toContain('<meta name="color-scheme" content="dark" />');
    expect(html).toMatch(/<meta property="og:image" content="https:\/\/micolekurt\.github\.io\/sandwake\/brand\/social-card\.png"/);
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
  });
});
