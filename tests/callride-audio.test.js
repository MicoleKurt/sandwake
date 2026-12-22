import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { ONE_SHOTS, PEAK_TARGET_DB, PEAK_TOLERANCE_DB } from '../src/audio/synths.js';

function statSafe(p) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function files(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) files(p, out);
    else out.push(p);
  }
  return out;
}

describe('call and ride: sounds', () => {
  it('the stomp and hook voices exist with level targets; the horn voices are gone', () => {
    for (const n of ['stomp', 'stompCall', 'stompFail', 'hookSet', 'hookFree', 'lineCreak']) {
      expect(ONE_SHOTS).toContain(n);
      expect(PEAK_TARGET_DB[n]).toBeTypeOf('number');
    }
    for (const n of ['horn', 'hornCharge', 'hornFail']) expect(ONE_SHOTS).not.toContain(n);
    expect(PEAK_TOLERANCE_DB).toBe(3);
  });

  it('no call or ride source references an audio file (all sound is synthesised)', () => {
    const re = /\.(mp3|ogg|wav|flac|m4a|aac|opus)\b/i;
    // The player's own music (userTrack.js and its menu and HUD lines) is an agreed, separate
    // feature that probes for the player's file; it is not scanned here.
    const own = [...files('src/call'), ...(statSafe('src/rideRig') ? files('src/rideRig') : []), 'src/audio/synths.js', 'src/audio/audio.js', 'src/audio/music.js', 'src/game/ride.js', 'src/game/tutorial.js'];
    for (const f of own) expect(re.test(readFileSync(f, 'utf8')), f).toBe(false);
  });
});

describe('call and ride: words', () => {
  // Assembled from pieces so this file itself stays clean.
  const banned = [['thum', 'per'].join(''), ['maker', ' hook'].join('')];
  const visible = [['Sound', ' the horn'].join(''), ['Throw', ' tether'].join(''), ['Sounding', ' the horn'].join(''), ['Sound', ' horn'].join(''), ['Throw', ' a tether'].join(''), ['Tether', ' / wake'].join(''), ['Tether <span>', '·</span> Ride'].join('')];
  const scan = ['src', 'tests', 'tools'].flatMap((d) => files(d)).concat(['docs/PLAN.md']).filter((f) => /\.(js|mjs|json|md|html|css)$/.test(f));
  it('the banned words appear nowhere', () => {
    for (const f of scan) {
      const s = readFileSync(f, 'utf8').toLowerCase();
      for (const w of banned) expect(s.includes(w), `${w} in ${f}`).toBe(false);
    }
  });
  it('the old player-visible wording is gone from the game and the play-test', () => {
    // The title page and the README are what a player reads first (review round 1).
    for (const f of [...files('src'), 'tools/playtest.mjs', 'docs/PLAN.md', 'index.html', 'README.md']) {
      const s = readFileSync(f, 'utf8');
      for (const w of visible) expect(s.includes(w), `"${w}" in ${f}`).toBe(false);
    }
  });
});
