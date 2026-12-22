import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vite';

const DIST = resolve(import.meta.dirname, 'dist');

/**
 * Build guard: `public/music/` may hold the player's own git-ignored track. Vite copies
 * `public/` into `dist/`, so strip everything in `dist/music/` except the README. The dev
 * server still serves the local track from `public/`.
 */
const stripLocalMusic = {
  name: 'sandwake-strip-local-music',
  apply: 'build',
  closeBundle() {
    const dir = join(DIST, 'music');
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir)) {
      if (f !== 'README.md') rmSync(join(dir, f), { recursive: true, force: true });
    }
  },
};

export default defineConfig({
  // Relative base so the build works at any GitHub Pages sub-path.
  base: './',
  plugins: [stripLocalMusic],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
    // The heavy geometry tests take 3 to 9 s and pass the 5 s default when other tools load the machine.
    testTimeout: 90000,
  },
});
