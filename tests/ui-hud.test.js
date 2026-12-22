import { describe, it, expect } from 'vitest';
import {
  headingDeg,
  bearingDeg,
  relDeg,
  compassX,
  edgeFade,
  formatDistance,
  toastDuration,
  createPromptStack,
  createCardScheduler,
  creditLine,
  REGION_SUBTITLES,
  CARD,
} from '../src/ui/hud.js';

describe('compass maths', () => {
  for (const n of [{ x: 0, z: -1 }, { x: 0, z: 1 }]) {
    it(`heading for north ${JSON.stringify(n)}`, () => {
      expect(headingDeg(n.x, n.z, n)).toBeCloseTo(0);
      expect(headingDeg(-n.z, n.x, n)).toBeCloseTo(90);
      expect(headingDeg(-n.x, -n.z, n)).toBeCloseTo(180);
    });
  }
  it('bearing east of the player is 90 with north -Z', () => {
    expect(bearingDeg(0, 0, 100, 0, { x: 0, z: -1 })).toBeCloseTo(90);
  });
  it('relative angles wrap', () => {
    expect(relDeg(350, 10)).toBe(-20);
    expect(relDeg(10, 350)).toBe(20);
    expect(Math.abs(relDeg(190, 10))).toBe(180);
  });
  it('strip mapping and edge fade', () => {
    expect(compassX(0, 520)).toBe(260);
    expect(compassX(90, 520)).toBe(520);
    expect(edgeFade(0)).toBe(1);
    expect(edgeFade(90)).toBe(0);
    expect(edgeFade(80)).toBeCloseTo(0.5);
  });
  it('formats distances', () => {
    expect(formatDistance(644)).toBe('640 m');
    expect(formatDistance(1449)).toBe('1.4 km');
    expect(formatDistance(5)).toBe('10 m');
  });
});

describe('toasts and prompts', () => {
  it('toast duration grows with length and caps at 6 s', () => {
    expect(toastDuration('')).toBeCloseTo(2.2);
    expect(toastDuration('x'.repeat(20))).toBeCloseTo(3.1);
    expect(toastDuration('x'.repeat(500))).toBe(6);
  });
  it('gameplay prompts outrank tutorial prompts', () => {
    const p = createPromptStack();
    p.push({ id: 'tut:horn', key: 'F', text: 'Stomp to call' });
    expect(p.top().id).toBe('tut:horn');
    p.push({ id: 'tether', key: 'E', text: 'Throw the hooks' });
    p.push({ id: 'tut:look', text: 'Look' });
    expect(p.top().id).toBe('tether');
    p.clear('tether');
    expect(p.top().id).toBe('tut:look');
    p.clear('tut:look');
    p.clear('tut:horn');
    expect(p.top()).toBeNull();
  });
});

describe('title cards', () => {
  it('has an original subtitle of at most five words for every region', () => {
    for (const id of ['erg', 'kessamir', 'saltglass', 'ribs', 'ashen', 'narrows', 'tharn', 'emberfall']) {
      expect(REGION_SUBTITLES[id].split(' ').length).toBeLessThanOrEqual(5);
    }
  });
  it('applies the start delay, gap, repeat and blocking rules', () => {
    const c = createCardScheduler();
    c.start(0);
    c.region('erg', 'The Vael Erg', 1);
    expect(c.next(2, false)).toBeNull();
    expect(c.next(4.1, true)).toBeNull();
    expect(c.next(4.1, false).title).toBe('The Vael Erg');
    c.region('ribs', 'The Ribs', 6);
    expect(c.next(6, false)).toBeNull();
    const end = 4.1 + CARD.fadeIn + CARD.hold + CARD.fadeOut;
    expect(c.next(end + 0.1, false)).toBeNull();
    expect(c.next(12.2, false).title).toBe('The Ribs');
    c.region('erg', 'The Vael Erg', 40);
    expect(c.next(60, false)).toBeNull();
    c.region('erg', 'The Vael Erg', 100);
    expect(c.next(100, false).title).toBe('The Vael Erg');
  });
  it('beacon cards take priority and wait for the current card', () => {
    const c = createCardScheduler();
    c.start(-10);
    c.region('erg', 'The Vael Erg', 0);
    c.priorityCard('Salt Bell', 'wakes · 3 of 7', CARD.beaconHold);
    const first = c.next(0, false);
    expect(first.title).toBe('Salt Bell');
    expect(c.next(1, false)).toBeNull();
  });
  it('the finale drops queued beacon cards and cuts in', () => {
    const c = createCardScheduler();
    c.start(-10);
    for (const name of ['Low Hum', 'Quiet Tooth', 'Salt Bell']) c.priorityCard(name, '', CARD.beaconHold);
    expect(c.next(0, false).title).toBe('Low Hum');
    c.dropQueued();
    c.priorityCard('All seven sing', '', CARD.finaleHold);
    c.interrupt(0.5);
    expect(c.next(0.5, false).title).toBe('All seven sing');
  });
});

describe('credit line', () => {
  it('uses the exact wording', () => {
    expect(creditLine('a.mp3')).toBe('Music: a.mp3 — supplied by the player. © its respective owners. Not distributed with Sandwake.');
  });
  it('strips control characters and truncates long names', () => {
    expect(creditLine('a\u0007b.mp3')).toContain('Music: ab.mp3 —');
    const long = creditLine('x'.repeat(80));
    expect(long).toContain(`${'x'.repeat(60)}…`);
  });
});
