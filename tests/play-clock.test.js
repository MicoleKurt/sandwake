import { describe, expect, it } from 'vitest';
import { createPlayClock, FREEZE_MAX } from '../tools/play-clock.mjs';

/** A page and its game: `run` lets wall time go by at a game rate, asked every half second. */
function bench() {
  let wall = 0;
  let g = 10;
  const clock = createPlayClock(() => wall);
  const answer = (playing) => clock.sample({ g, w: wall / 1000, playing });
  answer(true);
  return {
    clock,
    run(secs, rate, { answers = true, playing = true } = {}) {
      const c0 = clock.read();
      for (let i = 0; i < secs * 10; i++) {
        wall += 100;
        g += 0.1 * rate;
        clock.read();
        if (answers && i % 5 === 4) answer(playing);
      }
      if (!answers) answer(playing);
      return (clock.read() - c0) / 1000;
    },
  };
}

describe('the play-test clock', () => {
  it('runs with the wall at full speed and with the game when it is slow', () => {
    const b = bench();
    expect(b.run(10, 1)).toBeCloseTo(10, 1);
    b.run(1, 0.3);
    expect(b.run(20, 0.3)).toBeCloseTo(6, 1);
  });

  it('does not spend a walk on a page that stops answering', () => {
    const b = bench();
    b.run(3, 1);
    // One frame of 21 s: this used up 21 s of the 25 s allowed for the walk to a spire.
    expect(b.run(21, 0, { answers: false })).toBeLessThan(3);
    expect(b.clock.longestFreeze).toBeGreaterThan(20);
    b.run(1, 1);
    expect(b.run(5, 1)).toBeCloseTo(5, 1);
  });

  it('does not take frames of several seconds in play for a pause', () => {
    const b = bench();
    b.run(3, 1);
    expect(b.run(20, 0)).toBeLessThan(3.5);
  });

  it('keeps the wall rate while the game stands on purpose', () => {
    const b = bench();
    b.run(3, 1);
    expect(b.run(20, 0, { playing: false })).toBeCloseTo(20, 1);
  });

  it('still times out on a dead page', () => {
    for (const answers of [true, false]) {
      const b = bench();
      b.run(3, 1);
      expect(b.run(FREEZE_MAX + 30, 0, { answers })).toBeGreaterThan(28);
    }
  });
});
