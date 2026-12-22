/**
 * In-game HUD (WP3 spec section 5): compass strip with beacon ticks, beacon tally, vigor
 * arch and speed while riding, stamina ring on foot, context prompts (`ui:prompt`), toasts
 * (`ui:toast`), region and beacon title cards, the player-music credit line, idle fade and
 * photo mode (H). DOM + one small 2D canvas over the WebGL canvas; every DOM write is
 * guarded by a cached value. The maths and schedulers above the factory are pure.
 * @module ui/hud
 */
import { FIRST_CAMP } from '../world/heightfield.js';
import { touchToast } from '../touch/prompts.js';

// ---------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------

/** Default north (−Z) and the compass span shown across the strip. */
export const NORTH = Object.freeze({ x: 0, z: -1 });

/**
 * Heading in degrees clockwise from north of a direction on the XZ plane.
 * @param {number} fx @param {number} fz direction
 * @param {{x: number, z: number}} n unit north vector
 */
export const headingDeg = (fx, fz, n) =>
  ((Math.atan2(fx * -n.z + fz * n.x, fx * n.x + fz * n.z) * 180) / Math.PI + 360) % 360;
/** Bearing from (px,pz) to (tx,tz), degrees clockwise from north. */
export const bearingDeg = (px, pz, tx, tz, n) => headingDeg(tx - px, tz - pz, n);
/** Signed difference bearing − heading in −180..180 (0 = dead ahead). */
export const relDeg = (bearing, heading) => ((((bearing - heading + 540) % 360) + 360) % 360) - 180;
/** Strip x of a relative angle; the strip shows 180°. */
export const compassX = (rel, W) => W / 2 + rel * (W / 180);
/** Marker alpha near the strip ends (fade 70°..90°). */
export const edgeFade = (rel) => 1 - Math.min(1, Math.max(0, (Math.abs(rel) - 70) / 20));

/**
 * Distance label: under 1 km to the nearest 10 m ("640 m"), else one decimal ("1.4 km").
 * @param {number} m metres
 */
export function formatDistance(m) {
  if (m < 995) return `${Math.round(m / 10) * 10} m`;
  return `${(Math.round(m / 100) / 10).toFixed(1)} km`;
}

/** Toast duration in seconds: 2.2 s + 45 ms per character, at most 6 s. */
export const toastDuration = (text) => Math.min(6, 2.2 + 0.045 * text.length);

/** Original one-line subtitles for the region title cards (PLAN 3.5 "Character"). */
export const REGION_SUBTITLES = Object.freeze({
  erg: 'the great sand sea',
  kessamir: 'stone country of the north',
  saltglass: 'white glass to the west',
  ribs: 'where old bones surface',
  ashen: 'black-capped steps of the east',
  narrows: 'canyons the wind cut',
  tharn: 'water under the palms',
  emberfall: 'red dunes at the edge',
});

/**
 * Prompt stack keyed by id; gameplay prompts outrank tutorial prompts (ids `tut:*`),
 * and within a class the most recent wins.
 */
export function createPromptStack() {
  /** @type {Map<string, {id: string, key: string, text: string}>} */
  const entries = new Map();
  return {
    /** @param {{id: string, key?: string, text: string}} p */
    push(p) {
      entries.delete(p.id);
      entries.set(p.id, { id: p.id, key: p.key ?? '', text: p.text ?? '' });
    },
    /** @param {string} id */
    clear(id) {
      entries.delete(id);
    },
    /** @returns {{id: string, key: string, text: string} | null} the prompt to display */
    top() {
      let game = null;
      let tut = null;
      for (const e of entries.values()) {
        if (e.id.startsWith('tut:')) tut = e;
        else game = e;
      }
      return game ?? tut;
    },
    get size() {
      return entries.size;
    },
    /** @returns {IterableIterator<string>} ids on the stack */
    ids() {
      return entries.keys();
    },
  };
}

/** Card timing, seconds. */
export const CARD = Object.freeze({ fadeIn: 1.2, hold: 2.6, beaconHold: 3.5, finaleHold: 6, fadeOut: 1.4, gap: 8, repeat: 90, startDelay: 4 });

/**
 * Title card scheduler. Region cards: at most one per 8 s, the same region not again within
 * 90 s, none in the first 4 s after start, deferred while blocked. Beacon and finale cards
 * take priority and never overlap a region card.
 */
export function createCardScheduler() {
  /** @type {{kind: string, title: string, label: string, hold: number} | null} */
  let pendingRegion = null;
  /** @type {Array<{kind: string, title: string, label: string, hold: number}>} */
  const priority = [];
  /** @type {Map<string, number>} */
  const lastRegion = new Map();
  let busyUntil = -Infinity;
  let lastCardAt = -Infinity;
  let startedAt = -Infinity;
  return {
    /** @param {number} now */
    start(now) {
      startedAt = now;
      pendingRegion = null;
    },
    /** @param {string} id @param {string} name @param {number} now @param {boolean} [force] skip the repeat rule */
    region(id, name, now, force = false) {
      const seen = lastRegion.get(id);
      if (!force && seen !== undefined && now - seen < CARD.repeat) return;
      pendingRegion = { kind: 'region', id, title: name, label: REGION_SUBTITLES[id] ?? '', hold: CARD.hold };
    },
    /** @param {string} title @param {string} label @param {number} hold */
    priorityCard(title, label, hold) {
      priority.push({ kind: 'beacon', title, label, hold });
    },
    /**
     * Next card to show now, or null.
     * @param {number} now seconds
     * @param {boolean} blocked mounting, breach or similar moments
     */
    next(now, blocked) {
      if (now < busyUntil) return null;
      if (priority.length) {
        const c = priority.shift();
        busyUntil = now + CARD.fadeIn + c.hold + CARD.fadeOut;
        lastCardAt = now;
        return c;
      }
      if (!pendingRegion || blocked || now - startedAt < CARD.startDelay || now - lastCardAt < CARD.gap) return null;
      const c = pendingRegion;
      pendingRegion = null;
      lastRegion.set(/** @type {any} */ (c).id, now);
      busyUntil = now + CARD.fadeIn + c.hold + CARD.fadeOut;
      lastCardAt = now;
      return c;
    },
    /** Forget a region card not shown yet (the player was moved somewhere else). */
    dropRegion() {
      pendingRegion = null;
    },
    /** Forget every queued card (the finale supersedes beacon cards still waiting). */
    dropQueued() {
      pendingRegion = null;
      priority.length = 0;
    },
    /** Cut the current card short (a priority card arrived). */
    interrupt(now) {
      busyUntil = Math.min(busyUntil, now);
    },
  };
}

// ---------------------------------------------------------------------------------------
// DOM construction
// ---------------------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';
const ARC_D = 'M21.07 71.27 A84 84 0 0 1 178.93 71.27';

/** @param {string} tag @param {Record<string, string>} [attrs] @param {string} [ns] */
function el(tag, attrs = {}, ns) {
  const n = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}

/** Build the HUD markup inside `#hud` (created if index.html lacks it). */
function buildDom() {
  let ui = document.getElementById('ui');
  if (!ui) {
    ui = el('div', { id: 'ui', 'data-mode': 'title' });
    document.body.appendChild(ui);
  }
  let hud = document.getElementById('hud');
  if (!hud) {
    hud = el('div', { id: 'hud', 'aria-hidden': 'true' });
    ui.prepend(hud);
  }
  hud.textContent = '';

  const nav = el('div', { class: 'hud-group hud-nav' });
  const compassWrap = el('div', { id: 'hud-compass' });
  const compass = /** @type {HTMLCanvasElement} */ (el('canvas'));
  compassWrap.appendChild(compass);

  const objective = el('div', { id: 'hud-objective' });
  const objLabel = el('div', { class: 'label' });
  const diamonds = el('div', { class: 'diamonds' });
  const diamondEls = [];
  for (let i = 0; i < 7; i++) {
    const d = el('i', { class: 'dia' });
    diamonds.appendChild(d);
    diamondEls.push(d);
  }
  objective.append(objLabel, diamonds);

  const minimap = el('div', { id: 'hud-minimap' });
  minimap.appendChild(el('div', { id: 'minimap-slot' }));
  nav.append(compassWrap, objective, minimap);

  const gauge = el('svg', { id: 'hud-gauge', viewBox: '0 0 200 120', 'aria-hidden': 'true' }, SVG_NS);
  // A dark under-stroke beneath track and fill keeps the arch readable over lit sand.
  const under = el('path', { class: 'under', d: ARC_D, pathLength: '100' }, SVG_NS);
  const track = el('path', { class: 'track', d: ARC_D, pathLength: '100' }, SVG_NS);
  const fill = el('path', { class: 'fill', d: ARC_D, pathLength: '100', 'stroke-dasharray': '100', 'stroke-dashoffset': '0' }, SVG_NS);
  const notch = el('line', { class: 'notch', x1: '69.9', y1: '21.6', x2: '72.1', y2: '27.2' }, SVG_NS);
  const speed = el('text', { class: 'speed', x: '100', y: '92', 'text-anchor': 'middle' }, SVG_NS);
  const unit = el('text', { class: 'unit', x: '100', y: '110', 'text-anchor': 'middle' }, SVG_NS);
  unit.textContent = 'M/S';
  const vigorTxt = el('text', { class: 'unit vig', x: '100', y: '52', 'text-anchor': 'middle' }, SVG_NS);
  vigorTxt.textContent = 'VIGOR';
  gauge.append(under, track, fill, notch, vigorTxt, speed, unit);

  const stamina = el('svg', { id: 'hud-stamina', viewBox: '0 0 44 44', 'aria-hidden': 'true' }, SVG_NS);
  const stUnder = el('circle', { class: 'under', cx: '22', cy: '22', r: '18' }, SVG_NS);
  const stTrack = el('circle', { class: 'track', cx: '22', cy: '22', r: '18', pathLength: '100' }, SVG_NS);
  const stFill = el('circle', { class: 'fill', cx: '22', cy: '22', r: '18', pathLength: '100', 'stroke-dasharray': '100', 'stroke-dashoffset': '0', transform: 'rotate(-90 22 22)' }, SVG_NS);
  stamina.append(stUnder, stTrack, stFill);

  const prompt = el('div', { id: 'hud-prompt' });
  const keys = el('span', { class: 'keys' });
  const keyEls = [];
  for (let i = 0; i < 4; i++) {
    const k = el('kbd');
    keys.appendChild(k);
    keyEls.push(k);
  }
  const ring = el('svg', { class: 'hold', viewBox: '0 0 40 40', 'aria-hidden': 'true' }, SVG_NS);
  const ringFill = el('circle', { cx: '20', cy: '20', r: '17', pathLength: '100', 'stroke-dasharray': '100', 'stroke-dashoffset': '100', transform: 'rotate(-90 20 20)' }, SVG_NS);
  ring.appendChild(ringFill);
  keys.appendChild(ring);
  const promptText = el('span', { class: 'ptext' });
  prompt.append(keys, promptText);

  const toast = el('div', { id: 'hud-toast' });
  const card = el('div', { id: 'hud-card' });
  const cardTitle = el('div', { class: 'card-title' });
  const cardLabel = el('div', { class: 'label card-label' });
  card.append(cardTitle, cardLabel);
  const credit = el('div', { id: 'hud-credit' });
  const photoHint = el('div', { id: 'hud-photo-hint' });
  photoHint.textContent = 'H — leave photo mode';

  hud.append(nav, gauge, stamina, prompt, toast, card, credit, photoHint);

  let live = document.getElementById('live');
  if (!live) {
    live = el('div', { id: 'live', class: 'sr-only', 'aria-live': 'polite' });
    ui.appendChild(live);
  }
  return {
    ui, hud, nav, compass, objLabel, diamondEls, minimap, gauge, fill, speed, stamina, stFill,
    prompt, keyEls, ring, ringFill, promptText, toast, card, cardTitle, cardLabel, credit, photoHint, live,
  };
}

// ---------------------------------------------------------------------------------------
// Compass drawing
// ---------------------------------------------------------------------------------------

const LETTERS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const INK = '#f3ead8';
const TEAL = '#58d6c4';
const EMBER = '#d8744a';
/** Compass strip height (CSS px): ticks, markers and the distance label below them. */
const COMPASS_H = 52;
const SERIF = '"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua","URW Palladio L",P052,Georgia,serif';
const SANS = '"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,"Helvetica Neue","Noto Sans",Arial,sans-serif';

/** @param {CanvasRenderingContext2D} g @param {number} x @param {number} y @param {number} r @param {boolean} filled */
function diamond(g, x, y, r, filled) {
  g.beginPath();
  g.moveTo(x, y - r);
  g.lineTo(x + r, y);
  g.lineTo(x, y + r);
  g.lineTo(x - r, y);
  g.closePath();
  if (filled) g.fill();
  else g.stroke();
}

/** @param {CanvasRenderingContext2D} g @param {number} x @param {number} y @param {number} dir */
function chevron(g, x, y, dir) {
  g.beginPath();
  g.moveTo(x - 2 * dir, y - 4);
  g.lineTo(x + 2 * dir, y);
  g.lineTo(x - 2 * dir, y + 4);
  g.stroke();
}

// ---------------------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------------------

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createHudSystem(ctx) {
  const { events, state, settings, input, camera, world } = ctx;
  const D = buildDom();
  const g = /** @type {CanvasRenderingContext2D} */ (D.compass.getContext('2d'));
  const prompts = createPromptStack();
  const cards = createCardScheduler();
  const north = /** @type {any} */ (world).north ?? NORTH;

  let now = 0;
  let mode = '';
  let photo = false;
  let photoHintUntil = 0;
  let idleFor = 0;
  let finaleAt = -Infinity;
  let surging = false;

  // Compass canvas sizing.
  let cw = 0;
  let dpr = 1;
  function sizeCompass() {
    cw = Math.round(Math.min(520, window.innerWidth * 0.44));
    dpr = Math.min(2, window.devicePixelRatio || 1);
    D.compass.width = Math.round(cw * dpr);
    D.compass.height = Math.round(COMPASS_H * dpr);
    D.compass.style.width = `${cw}px`;
    D.compass.style.height = `${COMPASS_H}px`;
    compassDirty = true;
  }
  let compassDirty = true;
  let lastHeading = -999;
  let lastPx = 1e9;
  let lastPz = 1e9;
  let compassTimer = 0;

  /** Draw the strip for heading `h` from player position (px, pz). */
  function drawCompass(h, px, pz) {
    const W = cw;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, COMPASS_H);
    g.shadowColor = 'rgba(14,10,7,0.85)';
    g.shadowBlur = 4;
    g.shadowOffsetY = 1;
    g.lineWidth = 1;
    g.strokeStyle = INK;
    g.fillStyle = INK;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    // Hairline baseline.
    g.globalAlpha = 0.22;
    g.fillRect(0, 18, W, 1);
    // Ticks every 5°.
    const start = Math.ceil((h - 90) / 5) * 5;
    for (let a = start; a <= h + 90; a += 5) {
      const rel = a - h;
      const x = Math.round(compassX(rel, W)) + 0.5;
      const fade = edgeFade(rel);
      const deg = ((a % 360) + 360) % 360;
      const major = deg % 45 === 0;
      const mid = deg % 15 === 0;
      const len = major ? 12 : mid ? 8 : 4;
      g.globalAlpha = (major ? 1 : mid ? 0.6 : 0.35) * fade;
      g.beginPath();
      g.moveTo(x, 19);
      g.lineTo(x, 19 + len);
      g.stroke();
      if (major) {
        const letter = LETTERS[deg / 45];
        g.font = `${letter.length > 1 ? 11 : 14}px ${SERIF}`;
        g.fillStyle = deg === 0 ? EMBER : INK;
        g.fillText(letter, x, 9);
        g.fillStyle = INK;
      }
    }
    // Markers.
    let target = null;
    let targetD = Infinity;
    for (const b of state.objectives.beacons) {
      if (!b.known || b.lit) continue;
      const d = Math.hypot(b.x - px, b.z - pz);
      if (d < targetD) {
        targetD = d;
        target = b;
      }
    }
    for (const b of state.objectives.beacons) {
      if (!b.known && !b.lit) continue;
      const isTarget = b === target;
      marker(h, px, pz, b.x, b.z, isTarget ? 'target' : b.lit ? 'lit' : 'known', isTarget ? targetD : 0);
    }
    marker(h, px, pz, FIRST_CAMP.x, FIRST_CAMP.z, 'camp', 0);
    const w = state.worm;
    if (w.present && w.phase !== 'ridden' && mode !== 'riding' && mode !== 'mounting') {
      marker(h, px, pz, w.position.x, w.position.z, 'worm', 0);
    }
    // Centre notch.
    g.globalAlpha = 1;
    g.fillStyle = INK;
    g.fillRect(Math.round(W / 2), 15, 1, 20);
    g.beginPath();
    g.moveTo(W / 2 - 3.5, 14);
    g.lineTo(W / 2 + 4.5, 14);
    g.lineTo(W / 2 + 0.5, 18);
    g.closePath();
    g.fill();
    g.globalAlpha = 1;
  }

  /** Draw one compass marker. */
  function marker(h, px, pz, tx, tz, kind, dist) {
    const W = cw;
    const rel = relDeg(bearingDeg(px, pz, tx, tz, north), h);
    const off = Math.abs(rel) > 90;
    const x = off ? (rel < 0 ? 10 : W - 10) : compassX(rel, W);
    const a = off ? 0.45 : Math.max(0.25, edgeFade(rel));
    const y = 31;
    g.globalAlpha = a;
    g.strokeStyle = INK;
    g.fillStyle = INK;
    g.lineWidth = 1.25;
    if (kind === 'target') {
      g.lineWidth = 1.5;
      diamond(g, x, y, 5.5, false);
      g.globalAlpha = a * 0.9;
      diamond(g, x, y, 1.6, true);
      if (!off) {
        g.font = `600 11px ${SANS}`;
        g.globalAlpha = a * 0.95;
        // Alphabetic baseline well inside the strip: descenders never clip.
        g.textBaseline = 'alphabetic';
        g.fillText(formatDistance(dist), x, COMPASS_H - 5);
        g.textBaseline = 'middle';
      }
    } else if (kind === 'known') diamond(g, x, y, 4, false);
    else if (kind === 'lit') {
      g.globalAlpha = a * 0.5;
      diamond(g, x, y, 4, true);
    } else if (kind === 'camp') {
      g.globalAlpha = a * 0.8;
      g.strokeRect(Math.round(x) - 2, y - 2.5, 5, 5);
    } else if (kind === 'worm') {
      g.fillStyle = TEAL;
      g.beginPath();
      g.arc(x, y, 3, 0, Math.PI * 2);
      g.fill();
    }
    if (off) {
      g.strokeStyle = kind === 'worm' ? TEAL : INK;
      g.lineWidth = 1;
      chevron(g, rel < 0 ? 3 : W - 3, y, rel < 0 ? -1 : 1);
    }
    g.lineWidth = 1;
  }

  // ---- Cached DOM writers -------------------------------------------------------------
  const cache = /** @type {Record<string, any>} */ ({});
  /** @param {string} k @param {Element} node @param {string} cls @param {boolean} on */
  function toggle(k, node, cls, on) {
    if (cache[k] === on) return;
    cache[k] = on;
    node.classList.toggle(cls, on);
  }
  /** Numeric cache: true (and stores) when `v` differs from the last value by more than eps. */
  function changed(k, v, eps = 0) {
    const old = cache[k];
    if (old !== undefined && Math.abs(old - v) <= eps) return false;
    cache[k] = v;
    return true;
  }

  // ---- Prompts ---------------------------------------------------------------------------
  let shownPromptKey = '';
  let hornHold = false;
  let beaconP = 0;
  let beaconAt = -Infinity;

  function renderPrompt() {
    const p = prompts.top();
    const k = p ? `${p.id}|${p.key}|${p.text}` : '';
    if (k === shownPromptKey) return;
    shownPromptKey = k;
    if (!p) {
      D.prompt.classList.remove('on');
      return;
    }
    const parts = p.key ? p.key.split(' ').filter(Boolean) : [];
    for (let i = 0; i < D.keyEls.length; i++) {
      const kEl = D.keyEls[i];
      kEl.textContent = parts[i] ?? '';
      kEl.style.display = parts[i] ? '' : 'none';
      kEl.classList.toggle('wide', (parts[i] ?? '').length > 1);
    }
    D.promptText.textContent = p.text;
    D.prompt.classList.toggle('nokey', parts.length === 0);
    D.prompt.classList.remove('on');
    // Restart the fade so a swap reads as a new prompt.
    void D.prompt.offsetWidth;
    D.prompt.classList.add('on');
  }

  // ---- Toasts ----------------------------------------------------------------------------
  /** @type {string[]} */
  const toastQueue = [];
  let lastToastText = '';
  let toastUntil = 0;
  let toastShowing = false;

  // ---- Cards -----------------------------------------------------------------------------
  let cardPhase = 'idle';
  let cardT = 0;
  let cardHold = 0;

  function showCard(c) {
    D.cardTitle.textContent = c.title;
    D.cardLabel.textContent = c.label;
    D.card.classList.toggle('beacon', c.kind !== 'region');
    D.card.classList.remove('in', 'out');
    void D.card.offsetWidth;
    D.card.classList.add('in');
    D.live.textContent = c.label ? `${c.title}, ${c.label}` : c.title;
    cardPhase = 'in';
    cardT = 0;
    cardHold = c.hold;
  }

  // ---- Credit ----------------------------------------------------------------------------
  let creditUntil = 0;

  // ---- Events ----------------------------------------------------------------------------
  const wake = () => {
    idleFor = 0;
  };
  const offs = [
    events.on('ui:prompt', (p) => {
      if (p && p.id) prompts.push(p);
      wake();
    }),
    events.on('ui:prompt:clear', (p) => {
      if (p && p.id) prompts.clear(p.id);
    }),
    events.on('ui:toast', (p) => {
      if (!p?.text) return;
      const t = input?.mode === 'touch' ? touchToast(p.text) : p.text;
      // Drop a repeat only while the same line is still queued or on screen: the same
      // message later (a second failed horn, say) must show again.
      const last = toastQueue.length ? toastQueue[toastQueue.length - 1] : toastShowing ? lastToastText : null;
      if (t === last) return;
      toastQueue.push(t);
      wake();
    }),
    events.on('region:enter', (p) => {
      if (p?.id) cards.region(p.id, p.name, now);
    }),
    // Integration: a scripted or debug move leaves the region a waiting card was for.
    events.on('player:teleport', () => cards.dropRegion()),
    events.on('beacon:lit', (p) => {
      const b = state.objectives.beacons.find((x) => x.id === p?.id);
      const total = p?.total ?? state.objectives.beacons.length;
      cards.priorityCard(b?.name ?? 'Beacon', `wakes · ${p?.litCount ?? state.objectives.litCount} of ${total}`, CARD.beaconHold);
      interruptRegionCard();
      compassDirty = true;
      wake();
    }),
    events.on('game:complete', () => {
      // The finale card goes up now: beacon cards still queued (several spires lit in quick
      // succession) are dropped, and the card on screen, beacon or region, makes way.
      cards.dropQueued();
      cards.priorityCard('All seven sing', '', CARD.finaleHold);
      finaleAt = now;
      interruptCard(true);
    }),
    events.on('game:start', () => {
      cards.start(now);
      compassDirty = true;
      wake();
    }),
    // The horn's own prompt carries the hold ring whatever the tutorial is showing (or
    // not showing, once it is done).
    events.on('horn:start', () => {
      hornHold = true;
      prompts.push({ id: 'horn', key: 'F', text: 'Stomping' });
      wake();
    }),
    events.on('horn:cancel', () => {
      hornHold = false;
      prompts.clear('horn');
    }),
    events.on('horn:sound', () => {
      hornHold = false;
      prompts.clear('horn');
    }),
    events.on('beacon:wake:progress', (p) => {
      beaconP = p?.p ?? 0;
      beaconAt = now;
    }),
    events.on('bloom:collect', () => {
      D.gauge.classList.remove('flash');
      void D.gauge.getBoundingClientRect();
      D.gauge.classList.add('flash');
    }),
    events.on('music:user', (p) => {
      D.credit.textContent = creditLine(p?.name ?? 'soundtrack.mp3');
      creditUntil = now + 6;
    }),
    events.on('music:original', () => {
      creditUntil = 0;
    }),
    events.on('save:loaded', () => {
      compassDirty = true;
    }),
    // The surge glow follows the Waker's own surge state, not the Shift key.
    events.on('worm:surge:start', () => {
      surging = true;
    }),
    events.on('worm:surge:end', () => {
      surging = false;
    }),
    events.on('ride:dismount', () => {
      surging = false;
    }),
    events.on('game:start', () => {
      surging = false;
    }),
  ];
  for (const name of ['worm:arrive', 'worm:summoned', 'ride:mount:done', 'ride:dismount', 'beacon:near', 'storm:start']) {
    offs.push(events.on(name, wake));
  }

  function interruptRegionCard() {
    interruptCard(false);
  }

  /** Fade the card on screen out quickly; beacon cards too when `all`. */
  function interruptCard(all) {
    if (cardPhase !== 'idle' && (all || !D.card.classList.contains('beacon'))) {
      cardPhase = 'out';
      cardT = 0;
      D.card.classList.remove('in');
      D.card.classList.add('out', 'quick');
      cards.interrupt(now + 0.5);
    }
  }

  // ---- Photo mode and minimap toggle ------------------------------------------------------
  function setPhoto(on) {
    if (photo === on) return;
    photo = on;
    if (on) photoHintUntil = now + 2.5;
    D.ui.toggleAttribute('data-photo', on);
    events.emit('ui:photo', { on });
  }

  /** @param {KeyboardEvent} e */
  function onKey(e) {
    if (e.repeat || e.target instanceof HTMLInputElement) return;
    const m = state.mode;
    const play = m === 'foot' || m === 'riding' || m === 'mounting';
    if (e.code === 'KeyH' && (m === 'foot' || m === 'riding')) {
      setPhoto(!photo);
    } else if (photo && (e.code === 'Escape' || e.code === 'KeyP' || e.code === 'KeyM')) {
      // Leaving photo mode is the whole action of this key press.
      e.stopImmediatePropagation();
      setPhoto(false);
    } else if (e.code === 'Tab' && play) {
      e.preventDefault();
      // The minimap module may toggle the same setting on Tab: toggle only if nobody did.
      const before = settings.get('minimap') !== false;
      setTimeout(() => {
        if ((settings.get('minimap') !== false) === before) settings.set('minimap', !before);
      }, 120);
    }
  }
  window.addEventListener('keydown', onKey);

  // ---- Settings-driven --------------------------------------------------------------------
  function applyHudScale() {
    const s = Number(settings.get('hudScale')) || 1;
    D.hud.style.setProperty('--hud-scale', String(Math.min(1.4, Math.max(0.8, s))));
  }
  function applyMinimap() {
    D.minimap.classList.toggle('off', settings.get('minimap') === false);
  }
  offs.push(settings.on('hudScale', applyHudScale), settings.on('minimap', applyMinimap));
  applyHudScale();
  applyMinimap();

  const onResize = () => sizeCompass();
  window.addEventListener('resize', onResize);
  sizeCompass();

  // Camera forward on XZ without allocating.
  function cameraForward() {
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    fwdX = -e[8];
    fwdZ = -e[10];
  }
  let fwdX = 0;
  let fwdZ = -1;
  let speedTimer = 0;
  let staminaHideAt = 0;

  if (ctx.debug) {
    /** Debug helper (`?debug=1`): show a region title card now, bypassing the start delay. */
    /** @type {any} */ (ctx.debug).ui = Object.assign(/** @type {any} */ (ctx.debug).ui ?? {}, {
      card(id, name) {
        cards.start(now - CARD.startDelay);
        cards.region(id, name, now, true);
      },
      /** Clear every card, toast and prompt at once (screenshot views start from a clean HUD). */
      clear() {
        cards.dropQueued();
        cards.interrupt(now);
        cardPhase = 'idle';
        D.card.classList.remove('in', 'out', 'quick');
        toastQueue.length = 0;
        toastShowing = false;
        toastUntil = 0;
        D.toast.classList.remove('on');
        for (const p of [...prompts.ids()]) prompts.clear(p);
        hornHold = false;
        renderPrompt();
      },
    });
  }

  return {
    /** @returns {boolean} photo mode is on */
    get photo() {
      return photo;
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      now = t;
      const m = state.mode;
      if (m !== mode) {
        mode = m;
        D.ui.dataset.mode = m;
        compassDirty = true;
        if (m !== 'foot' && m !== 'riding' && m !== 'mounting') setPhoto(false);
      }
      const playing = m === 'foot' || m === 'riding' || m === 'mounting';
      if (!playing) return;

      // Idle fade.
      const lookAmt = Math.abs(input.look.dx) + Math.abs(input.look.dy);
      if (lookAmt > 2 || input.move.x !== 0 || input.move.y !== 0) idleFor = 0;
      else idleFor += dt;
      const w = state.worm;
      const breach = w.phase === 'breach';
      const finale = t - finaleAt < 12;
      toggle('idle', D.nav, 'idle', idleFor > 6);
      toggle('hideNav', D.hud, 'hide-nav', m === 'mounting' || breach || finale);
      toggle('photoHint', D.photoHint, 'on', photo && t < photoHintUntil);

      // Compass.
      cameraForward();
      let h = headingDeg(fwdX, fwdZ, north);
      if (world.storm > 0.5 && !reducedMotion()) h += Math.sin(t * Math.PI * 6) * 1.5 * Math.min(1, (world.storm - 0.5) * 4);
      const riding = m === 'riding' || m === 'mounting';
      const pp = riding && w.present ? w.saddle : state.player.position;
      compassTimer -= dt;
      if (
        compassDirty ||
        Math.abs(h - lastHeading) > 0.1 ||
        Math.abs(pp.x - lastPx) + Math.abs(pp.z - lastPz) > 2 ||
        (compassTimer <= 0 && w.present)
      ) {
        compassDirty = false;
        compassTimer = 0.2;
        lastHeading = h;
        lastPx = pp.x;
        lastPz = pp.z;
        drawCompass(h, pp.x, pp.z);
      }

      // Objective tally.
      const beacons = state.objectives.beacons;
      let lit = 0;
      for (let i = 0; i < beacons.length; i++) if (beacons[i].lit) lit++;
      let known = 0;
      for (let i = 0; i < beacons.length; i++) if (beacons[i].known) known |= 1 << i;
      if (changed('lit', lit) | changed('known', known) | changed('nb', beacons.length)) {
        D.objLabel.textContent = `Beacons ${lit} / ${beacons.length}`;
        for (let i = 0; i < D.diamondEls.length; i++) {
          const b = beacons[i];
          D.diamondEls[i].className = `dia ${!b ? 'none' : b.lit ? 'lit' : b.known ? 'known' : 'unknown'}`;
        }
      }

      // Gauge (riding).
      const showGauge = m === 'riding';
      toggle('gauge', D.gauge, 'on', showGauge);
      if (showGauge) {
        const vig = Math.max(0, Math.min(100, w.vigor));
        if (changed('vig', vig, 0.05)) D.fill.setAttribute('stroke-dashoffset', (100 - vig).toFixed(1));
        toggle('low', D.gauge, 'low', vig < 35);
        toggle('surge', D.gauge, 'surge', surging);
        speedTimer -= dt;
        if (speedTimer <= 0) {
          speedTimer = 0.1;
          if (changed('spd', Math.round(w.speed))) D.speed.textContent = String(Math.round(w.speed));
        }
      }

      // Stamina (on foot).
      const st = state.player.stamina;
      if (m === 'foot' && st < 99.5) staminaHideAt = t + 0.6;
      toggle('stam', D.stamina, 'on', m === 'foot' && t < staminaHideAt);
      const stc = Math.max(0, Math.min(100, st));
      if (changed('stv', stc, 0.05)) D.stFill.setAttribute('stroke-dashoffset', (100 - stc).toFixed(1));
      toggle('stlow', D.stamina, 'low', st < 20);

      // Prompt and hold ring.
      renderPrompt();
      const top = prompts.top();
      let hold = 0;
      if (top && top.key === 'F' && hornHold) hold = Math.min(1, input.held('KeyF') / 1.8);
      else if (top && top.key === 'E' && t - beaconAt < 0.25) hold = beaconP;
      toggle('holdOn', D.ring, 'on', hold > 0);
      if (changed('hold', Math.round(hold * 100))) D.ringFill.setAttribute('stroke-dashoffset', String(100 - Math.round(hold * 100)));

      // Toasts (held while mounting).
      if (toastShowing && t >= toastUntil) {
        toastShowing = false;
        D.toast.classList.remove('on');
      }
      if (!toastShowing && toastQueue.length && m !== 'mounting' && t >= toastUntil + 0.3) {
        const msg = /** @type {string} */ (toastQueue.shift());
        lastToastText = msg;
        D.toast.textContent = msg;
        D.live.textContent = msg;
        D.toast.classList.add('on');
        toastShowing = true;
        toastUntil = t + toastDuration(msg);
      }

      // Title cards.
      if (cardPhase === 'in') {
        cardT += dt;
        if (cardT >= CARD.fadeIn + cardHold) {
          cardPhase = 'out';
          cardT = 0;
          D.card.classList.remove('in');
          D.card.classList.add('out');
        }
      } else if (cardPhase === 'out') {
        cardT += dt;
        if (cardT >= CARD.fadeOut) {
          cardPhase = 'idle';
          D.card.classList.remove('out', 'quick');
        }
      }
      if (cardPhase === 'idle') {
        const c = cards.next(t, m === 'mounting' || breach);
        if (c) showCard(c);
      }

      // Credit line.
      toggle('credit', D.credit, 'on', t < creditUntil);
    },
    dispose() {
      for (const off of offs) off();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      D.hud.textContent = '';
    },
  };

  function reducedMotion() {
    return settings.get('reducedMotionResolved') === true;
  }
}

/**
 * The on-screen credit for a player-supplied track (exact PLAN 3.9 wording). Strips control
 * characters and truncates the name to 60 characters.
 * @param {string} name
 */
export function creditLine(name) {
  // eslint-disable-next-line no-control-regex
  let n = String(name ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  if (n.length > 60) n = `${n.slice(0, 60)}…`;
  return `Music: ${n} — supplied by the player. © its respective owners. Not distributed with Sandwake.`;
}
