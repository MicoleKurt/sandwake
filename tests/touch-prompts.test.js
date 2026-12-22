import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { TOUCH_PROMPTS, TOUCH_TOASTS, touchPrompt, touchToast } from '../src/touch/prompts.js';
import { createPromptRewriter } from '../src/touch/index.js';
import { DISMOUNT_TEXT } from '../src/game/ride.js';
import { SETTINGS_LAYOUT } from '../src/ui/menus.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** Words that only make sense with a keyboard or a mouse. */
const PC_WORDS = /\b(mouse|key|keys|keyboard|click|wheel|shift|space|esc|enter|wasd|desktop)\b|\b(hold|press|tap) [a-z]\b|\([A-Z] to |\b[A-Z] or [A-Z]\b/i;

/** Every prompt the game sends, read from the sources, so a new one cannot be missed. */
function gamePrompts() {
  const out = [];
  for (const m of read('src/game/tutorial.js').matchAll(/key: '([^']*)', text: (?:'([^']*)'|DISMOUNT_TEXT)/g)) out.push({ key: m[1], text: m[2] ?? DISMOUNT_TEXT });
  for (const m of read('src/world/beacons.js').matchAll(/id: 'beacon', key: '([^']*)', text: '([^']*)'/g)) out.push({ key: m[1], text: m[2] });
  for (const m of read('src/ui/hud.js').matchAll(/id: 'horn', key: '([^']*)', text: '([^']*)'/g)) out.push({ key: m[1], text: m[2] });
  for (const m of read('src/game/ride.js').matchAll(/setPrompt\([^\n]*'(?:tether|mount)'[^\n]*, '([^']+)'\)/g)) out.push({ key: 'E', text: m[1] });
  out.push({ key: 'E', text: DISMOUNT_TEXT });
  return out;
}

describe('touch wording', () => {
  it('has a touch wording for every prompt with a key in the game', () => {
    const all = gamePrompts();
    expect(all.length).toBeGreaterThan(16);
    for (const p of all) {
      const t = touchPrompt(p);
      expect(t.text, p.text).not.toMatch(PC_WORDS);
      if (p.key) {
        expect(TOUCH_PROMPTS.some((r) => r.key === p.key && r.from === p.text), `${p.key} / ${p.text}`).toBe(true);
        expect(t.control, p.text).toBeTruthy();
      }
    }
  });

  it('leaves a prompt it does not know alone and still finds its control', () => {
    expect(touchPrompt({ key: 'E', text: 'Something new' })).toEqual({ text: 'Something new', control: 'use', swipe: false });
    expect(touchPrompt({ key: '', text: 'Walk out onto open sand' }).text).toBe('Walk out onto open sand');
  });

  it('rewords the toasts that name a key', () => {
    let seen = 0;
    const walk = (dir) => {
      for (const f of readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) {
        if (f.isDirectory()) walk(`${dir}/${f.name}`);
        else if (f.name.endsWith('.js')) {
          for (const line of read(`${dir}/${f.name}`).split('\n')) {
            if (!line.includes("'ui:toast'")) continue;
            for (const m of line.slice(line.indexOf('text')).matchAll(/'([^']{4,})'/g)) {
              seen++;
              expect(touchToast(m[1]), m[1]).not.toMatch(PC_WORDS);
            }
          }
        }
      }
    };
    walk('src');
    expect(seen).toBeGreaterThan(8);
    for (const [from, to] of Object.entries(TOUCH_TOASTS)) expect(touchToast(from)).toBe(to);
    expect(touchToast('constructor')).toBe('constructor');
  });

  it('gives the wording during the emit only, and none of it on a PC', async () => {
    const subs = {};
    const bus = {
      on: (n, f) => { (subs[n] ??= []).push(f); return () => {}; },
      emit: (n, p) => (subs[n] ?? []).forEach((f) => f(p)),
    };
    let touch = true;
    createPromptRewriter(bus, () => touch);
    let seen = '';
    bus.on('ui:prompt', (p) => { seen = p.text; });
    const p = { id: 'dismount', key: 'E', text: DISMOUNT_TEXT };
    bus.emit('ui:prompt', p);
    expect(seen).toBe(touchPrompt(p).text);
    await Promise.resolve();
    expect(p.text).toBe(DISMOUNT_TEXT);
    touch = false;
    bus.emit('ui:prompt', p);
    expect(seen).toBe(DISMOUNT_TEXT);
  });
});

describe('phones are welcome', () => {
  it('no setting names the mouse on touch', () => {
    for (const g of SETTINGS_LAYOUT) for (const f of g.fields) expect(/** @type {any} */ (f).touchLabel ?? f.label).not.toMatch(PC_WORDS);
  });
  it('the page does not say desktop only', () => {
    const d = read('index.html').match(/name="description" content="([^"]*)"/)?.[1] ?? '';
    expect(d).toMatch(/phone/i);
    expect(d).not.toMatch(/desktop|keyboard|mouse/i);
  });
});
