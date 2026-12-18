import { describe, expect, it } from 'vitest';
import { createPrintRing, printAgeRate, printFade, printStrength, PRINT_FADE_END, PRINT_FADE_START } from '../src/player/footprints.js';

describe('Caller footprints', () => {
  it('ring buffer overwrites the oldest print when full', () => {
    const ring = createPrintRing(4);
    const slots = [];
    for (let i = 0; i < 6; i++) slots.push(ring.push());
    expect(slots).toEqual([0, 1, 2, 3, 0, 1]);
    expect(ring.count).toBe(4);
  });

  it('resizing keeps the ring consistent', () => {
    const ring = createPrintRing(8);
    for (let i = 0; i < 6; i++) ring.push();
    ring.resize(4);
    expect(ring.count).toBe(4);
    expect(ring.head).toBeLessThan(4);
  });

  it('resizing down keeps the newest prints, oldest first in the low slots', () => {
    const ring = createPrintRing(8);
    for (let i = 0; i < 11; i++) ring.push(); // prints 0..10; live: 3..10 in slots 3..7, 0..2
    expect(ring.slots()).toEqual([3, 4, 5, 6, 7, 0, 1, 2]);
    const moves = ring.resize(4);
    // Newest four prints (7, 8, 9, 10) were in slots 7, 0, 1, 2.
    expect(moves).toEqual([[7, 0], [0, 1], [1, 2], [2, 3]]);
    expect(ring.count).toBe(4);
    expect(ring.head).toBe(0);
    expect(ring.push()).toBe(0); // the next print overwrites the oldest kept one
  });

  it('resizing up keeps every print and continues after the newest', () => {
    const ring = createPrintRing(4);
    for (let i = 0; i < 3; i++) ring.push();
    const moves = ring.resize(8);
    expect(moves).toEqual([[0, 0], [1, 1], [2, 2]]);
    expect(ring.count).toBe(3);
    expect(ring.push()).toBe(3);
  });

  it('fades between 40 and 60 seconds', () => {
    expect(PRINT_FADE_START).toBe(40);
    expect(PRINT_FADE_END).toBe(60);
    expect(printFade(0)).toBe(1);
    expect(printFade(39.9)).toBe(1);
    expect(printFade(50)).toBeCloseTo(0.5, 5);
    expect(printFade(60)).toBe(0);
    expect(printFade(120)).toBe(0);
  });

  it('prints on sand, faintly on salt, never on rock or water', () => {
    expect(printStrength('sand')).toBe(1);
    expect(printStrength('salt')).toBeCloseTo(0.3);
    expect(printStrength('rock')).toBe(0);
    expect(printStrength('water')).toBe(0);
  });

  it('wind and storms age prints faster', () => {
    expect(printAgeRate(0, 0.3)).toBe(1);
    expect(printAgeRate(0, 0.8)).toBe(2);
    expect(printAgeRate(1, 0.8)).toBe(7);
  });
});
