/**
 * Title screen, pause menu, settings and credits (WP3 spec section 6).
 *
 * The title shows the "SANDWAKE" logo over a slow orbit of the live world. Begin and
 * Continue run inside the click/keydown handler (a user gesture) so pointer lock and audio
 * unlock work. Esc / P, or losing pointer lock, pauses; the pause dialog holds Resume,
 * Map, Settings, Credits and Quit. Every control is a native button, range, checkbox or
 * radio, operable by keyboard alone; focus is trapped inside the dialog.
 * @module ui/menus
 */
import { startGame, pauseGame, resumeGame } from '../game/flow.js';
import { creditLine } from './hud.js';
import { START_TIME } from '../world/sky.js';
import { FIRST_CAMP } from '../world/heightfield.js';
import { installPolish } from './polish/index.js';
import { createArrival, WAIT_LINE } from '../core/arrival.js';
import { device } from '../core/device.js';

/** Settings keys used by the menus, mapped onto the names in `core/settings.js`. */
export const KEYS = Object.freeze({
  quality: 'quality',
  renderScale: 'renderScale',
  volMaster: 'masterVolume',
  volMusic: 'musicVolume',
  volEffects: 'sfxVolume',
  mouseSens: 'mouseSensitivity',
  invertY: 'invertY',
  minimap: 'minimap',
  hudScale: 'hudScale',
  reducedMotion: 'reducedMotion',
  musicSource: 'musicSource',
});

/**
 * @typedef {{ key: string, label: string, type: 'radio'|'range'|'check',
 *   options?: Array<[any, string]>, min?: number, max?: number, step?: number,
 *   touchLabel?: string, fmt?: (v: number) => string, spoken?: (v: number) => string }} Field
 */

const pct = (v) => `${Math.round(v * 100)}`;

/** Settings panel layout, in groups. @type {Array<{title: string, fields: Field[]}>} */
export const SETTINGS_LAYOUT = [
  {
    title: 'Picture',
    fields: [
      {
        key: KEYS.quality,
        label: 'Quality',
        type: 'radio',
        options: [
          ['auto', 'Auto'],
          ['low', 'Low'],
          ['medium', 'Medium'],
          ['high', 'High'],
          ['ultra', 'Ultra'],
        ],
      },
      { key: KEYS.renderScale, label: 'Render scale', type: 'range', min: 0.5, max: 1.5, step: 0.05, fmt: (v) => `${pct(v)}%`, spoken: (v) => `${pct(v)} percent` },
    ],
  },
  {
    title: 'Sound',
    fields: [
      { key: KEYS.volMaster, label: 'Master volume', type: 'range', min: 0, max: 1, step: 0.01, fmt: pct, spoken: (v) => `${pct(v)} percent` },
      { key: KEYS.volMusic, label: 'Music volume', type: 'range', min: 0, max: 1, step: 0.01, fmt: pct, spoken: (v) => `${pct(v)} percent` },
      { key: KEYS.volEffects, label: 'Effects volume', type: 'range', min: 0, max: 1, step: 0.01, fmt: pct, spoken: (v) => `${pct(v)} percent` },
      {
        key: KEYS.musicSource,
        label: 'Music source',
        type: 'radio',
        options: [
          ['original', 'Original score'],
          ['auto', 'My music'],
        ],
      },
    ],
  },
  {
    title: 'Controls',
    fields: [
      { key: KEYS.mouseSens, label: 'Mouse sensitivity', touchLabel: 'Look sensitivity', type: 'range', min: 0.2, max: 3, step: 0.05, fmt: (v) => `${v.toFixed(2)}×`, spoken: (v) => `${v.toFixed(2)} times` },
      { key: KEYS.invertY, label: 'Invert Y', type: 'check' },
    ],
  },
  {
    title: 'Interface',
    fields: [
      { key: KEYS.minimap, label: 'Minimap', type: 'check' },
      { key: KEYS.hudScale, label: 'HUD size', type: 'range', min: 0.8, max: 1.4, step: 0.05, fmt: (v) => `${pct(v)}%`, spoken: (v) => `${pct(v)} percent` },
      {
        key: KEYS.reducedMotion,
        label: 'Reduce motion',
        type: 'radio',
        options: [
          ['system', 'System'],
          ['on', 'On'],
          ['off', 'Off'],
        ],
      },
    ],
  },
];

/**
 * Resolve the reduce-motion setting against the OS preference.
 * @param {'system'|'on'|'off'|undefined} setting
 * @param {boolean} systemPrefers
 */
export const resolveReducedMotion = (setting, systemPrefers) => (setting === 'on' ? true : setting === 'off' ? false : systemPrefers);

/**
 * Snap a slider value to its step and range.
 * @param {number} v @param {number} min @param {number} max @param {number} step
 */
export function snap(v, min, max, step) {
  const s = Math.round((v - min) / step) * step + min;
  return Math.min(max, Math.max(min, Math.round(s * 1000) / 1000));
}

/**
 * Title-vista orbit: the camera circles the centre at 140 m and looks through it to the
 * horizon. Returns the camera position and look target at time `t` (seconds).
 * @param {{x: number, z: number, y: number}} c orbit centre (y = ground height)
 * @param {number} t @param {number} speed rad/s @param {(x: number, z: number) => number} heightAt
 * @param {{x: number, y: number, z: number}} outEye @param {{x: number, y: number, z: number}} outLook
 */
export function vistaPose(c, t, speed, heightAt, outEye, outLook) {
  // Start with a strata butte on the left and the ringed planet rising on the right.
  const a = 0.9 + t * speed;
  const r = 140;
  outEye.x = c.x + Math.sin(a) * r;
  outEye.z = c.z + Math.cos(a) * r;
  outEye.y = Math.max(c.y + 26, heightAt(outEye.x, outEye.z) + 6);
  // Look through the centre towards the far horizon so ridges stack into the haze.
  outLook.x = c.x - Math.sin(a) * 900;
  outLook.z = c.z - Math.cos(a) * 900;
  outLook.y = c.y + 4;
}

export const CREDITS_HTML = [
  ['h3', 'Credits'],
  ['p', 'Design, code, procedural art, sound and score are original to Sandwake and generated at runtime in your browser.'],
  ['p', 'Built with three.js (MIT licence) and Vite (MIT licence).'],
  ['p', 'No third-party art or audio is distributed with the game. Music you choose to play stays on your own device and is never uploaded.'],
  ['p', 'Source code: MIT licence.'],
  // Owner-approved acknowledgement (PLAN section 1 exception): keep exactly as written.
  ['p', "Inspired by classic desert science fiction, including Frank Herbert's Dune. Sandwake is an original work and is not affiliated with or endorsed by the Dune franchise."],
];

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createMenuSystem(ctx) {
  const { events, state, settings, world, camera } = ctx;
  const canvas = ctx.renderer.domElement;
  const save = ctx.systems.save;
  const ui = document.getElementById('ui') ?? document.body;
  const title = /** @type {HTMLElement} */ (document.getElementById('title'));
  const nav = /** @type {HTMLElement} */ (title.querySelector('nav'));
  const status = /** @type {HTMLElement} */ (title.querySelector('.status'));
  const fade = /** @type {HTMLElement} */ (document.getElementById('fade'));
  const sound = (name) => ctx.systems.audio?.ui?.(name);
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');

  // hudScale, reducedMotion and musicSource are core settings (core/settings.js persists them).
  function applyReducedMotion() {
    const on = resolveReducedMotion(settings.get(KEYS.reducedMotion), !!media?.matches);
    settings.set('reducedMotionResolved', on);
    ui.toggleAttribute('data-reduced', on);
  }
  const offs = [settings.on(KEYS.reducedMotion, applyReducedMotion)];
  media?.addEventListener?.('change', applyReducedMotion);
  applyReducedMotion();

  // ---- Title vista -----------------------------------------------------------------------
  const centre = { x: 180, y: 0, z: -260 };
  for (let i = 0; i < 40 && world.surfaceAt(centre.x, centre.z) !== 'sand'; i++) centre.x += 40;
  centre.y = world.heightAt(centre.x, centre.z);
  const eye = { x: 0, y: 0, z: 0 };
  const look = { x: 0, y: 0, z: 0 };
  let vistaT = 0;

  function updateVista(dt) {
    const reduced = settings.get('reducedMotionResolved') === true;
    vistaT += reduced ? 0 : dt;
    vistaPose(centre, vistaT, 0.008, world.heightAt, eye, look);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.lookAt(look.x, look.y, look.z);
    if (camera.fov !== 55) {
      camera.fov = 55;
      camera.updateProjectionMatrix();
    }
    world.time.t = START_TIME;
  }

  // ---- Title buttons ---------------------------------------------------------------------
  const btn = (act) => /** @type {HTMLButtonElement} */ (nav.querySelector(`[data-act="${act}"]`));
  const bContinue = btn('continue');
  const bBegin = btn('begin');
  let ready = false;
  let readyTimer = 0;
  let compiling = false;

  function refreshTitle() {
    const has = !!save?.has?.();
    bContinue.hidden = !has;
    for (const b of nav.querySelectorAll('button[data-act]')) /** @type {HTMLButtonElement} */ (b).disabled = !ready && (b === bBegin || b === bContinue);
    status.hidden = ready;
  }

  function focusTitle() {
    const first = !bContinue.hidden ? bContinue : bBegin;
    first.focus({ preventScroll: true });
  }

  function setReady() {
    if (ready) return;
    ready = true;
    title.classList.add('ready');
    refreshTitle();
    if (state.mode === 'title' && !panelOpen()) focusTitle();
  }

  // ---- Begin and Continue: black, move, wait for the ground, fade in (core/arrival.js) ------
  let starting = false;
  /** Escape, P or a lost pointer lock while the cover was up: arrive paused. */
  let pauseAsked = false;
  /** The pointer was locked at some moment of this start. */
  let hadLock = false;
  const waitLine = document.createElement('p');
  waitLine.id = 'arrival';
  waitLine.setAttribute('role', 'status');
  fade.appendChild(waitLine);

  function liftCover() {
    starting = false;
    title.classList.remove('leaving');
    fade.classList.remove('on');
    setTimeout(() => {
      if (!starting) waitLine.textContent = ''; // it faded out with the cover
    }, 1300);
    if (pauseAsked) doPause(); // no-op unless in play
  }
  const arrival = createArrival(ctx, {
    onLine(on) {
      waitLine.textContent = on ? WAIT_LINE : '';
      waitLine.classList.toggle('on', on);
    },
    onLift: liftCover,
  });

  /**
   * Fade to black, run `fn` (it moves the player), and fade back in once the ground there is
   * drawn. Ignores repeats while a start is under way.
   */
  function fadeThrough(fn) {
    if (starting) return;
    starting = true;
    pauseAsked = false;
    hadLock = false;
    waitLine.textContent = '';
    waitLine.classList.remove('on');
    title.classList.add('leaving');
    fade.classList.add('on');
    setTimeout(() => {
      try {
        fn();
      } catch (err) {
        console.error('[menus] start failed', err);
      }
      if (state.mode === 'title') liftCover();
      else arrival.begin();
    }, 600);
  }

  // Under the cover only movement keys reach the game (a held W walks on arrival); the rest
  // (chart, photo mode, horn, a second Enter on the button) is dropped. Capture phase, and
  // created before the map system, so this listener runs before theirs.
  const HOLD_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
  /** @param {KeyboardEvent} e */
  function onCoverKey(e) {
    if (!starting || e.ctrlKey || e.metaKey || e.altKey || HOLD_KEYS.has(e.code)) return;
    if (e.code === 'Escape' || e.code === 'KeyP') pauseAsked = true;
    if (['Tab', 'Space', 'Enter', 'Escape'].includes(e.code)) e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener('keydown', onCoverKey, true);
  // The cover takes the clicks meant for the title under it; one of them can win the pointer
  // lock back if the browser refused it.
  fade.addEventListener('click', () => {
    if (starting && !ctx.input.locked && !pauseAsked) ctx.input.requestLock();
  });

  function begin() {
    ctx.input.requestLock();
    fadeThrough(() => startGame(ctx));
  }

  function continueGame() {
    const data = save?.load?.();
    if (!data) {
      begin();
      return;
    }
    ctx.input.requestLock();
    fadeThrough(() => save.apply(data));
  }

  /** Clicks on a fresh Confirm are ignored this long (a double-click must not confirm). */
  const CONFIRM_ARM_MS = 450;

  /**
   * Inline confirm inside a container. Cancel comes first (it lands where the opening
   * button was), is focused and styled as the default; Confirm only arms after a moment.
   */
  function confirmInline(container, question, onYes, opener) {
    const box = document.createElement('div');
    box.className = 'confirm';
    box.setAttribute('role', 'alertdialog');
    const q = document.createElement('p');
    q.textContent = question;
    const yes = document.createElement('button');
    yes.textContent = 'Confirm';
    yes.className = 'danger';
    const no = document.createElement('button');
    no.textContent = 'Cancel';
    no.className = 'is-default';
    const row = document.createElement('div');
    row.className = 'row';
    row.append(no, yes);
    const openedAt = performance.now();
    box.append(q, row);
    const armTimer = setTimeout(() => (box.dataset.armed = ''), CONFIRM_ARM_MS);
    const hidden = [...container.children].filter((c) => !(/** @type {HTMLElement} */ (c).hidden));
    for (const c of hidden) /** @type {HTMLElement} */ (c).hidden = true;
    container.appendChild(box);
    const close = () => {
      clearTimeout(armTimer);
      box.remove();
      for (const c of hidden) /** @type {HTMLElement} */ (c).hidden = false;
    };
    // The tail of a double-click that opened the confirm must not answer it either way.
    const early = (e) => e.detail > 1 || performance.now() - openedAt < CONFIRM_ARM_MS;
    yes.addEventListener('click', (e) => {
      if (early(e)) return;
      sound('select');
      close();
      onYes();
    });
    no.addEventListener('click', (e) => {
      if (e.detail > 0 && early(e)) return;
      sound('back');
      close();
      (opener ?? /** @type {HTMLElement|null} */ (container.querySelector('button:not([hidden])')))?.focus();
    });
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        no.click();
      }
    });
    no.focus({ preventScroll: true });
    // Mark Cancel as the default only while it is the focused choice.
    yes.addEventListener('focus', () => no.classList.remove('is-default'));
    no.addEventListener('focus', () => no.classList.add('is-default'));
  }

  nav.addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button[data-act]');
    if (!b || /** @type {HTMLButtonElement} */ (b).disabled) return;
    const act = b.getAttribute('data-act');
    sound('select');
    if (act === 'continue') continueGame();
    else if (act === 'begin') {
      if (save?.has?.()) {
        confirmInline(nav, 'Start over? Your progress will be erased.', () => {
          save.clear();
          begin();
        }, b);
      } else begin();
    } else if (act === 'settings') openPanel('title', 'settings', b);
    else if (act === 'credits') openPanel('title', 'credits', b);
  });

  // ---- Dialog (pause, or settings/credits from the title) --------------------------------
  const dialog = /** @type {HTMLElement} */ (document.getElementById('pause'));
  dialog.textContent = '';
  const side = document.createElement('div');
  side.className = 'side';
  const heading = document.createElement('h2');
  heading.id = 'pause-h';
  const sideNav = document.createElement('nav');
  sideNav.setAttribute('aria-label', 'Pause');
  const lockNote = document.createElement('p');
  lockNote.className = 'label lock-note';
  lockNote.textContent = 'Click to resume';
  lockNote.hidden = true;
  side.append(heading, sideNav, lockNote);
  const panel = document.createElement('div');
  panel.className = 'panel';
  const creditEl = document.createElement('p');
  creditEl.className = 'label music-credit';
  dialog.append(side, panel, creditEl);
  const polish = installPolish(ctx, { ui, title, nav, dialog, side, sideNav, panel, heading });
  let regionName = '';

  /** @type {HTMLElement|null} */
  let opener = null;
  let context = 'pause';
  let pausedAt = 0;
  let musicName = '';

  function panelOpen() {
    return !dialog.hidden;
  }

  /** @param {string} label @param {() => void} fn */
  function sideButton(label, fn) {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.act = label.split(' ')[0].toLowerCase();
    b.addEventListener('click', () => {
      sound('select');
      fn();
    });
    sideNav.appendChild(b);
    return b;
  }

  function buildSide() {
    sideNav.textContent = '';
    if (context === 'pause') {
      heading.textContent = 'Paused';
      const lit = state.objectives?.litCount;
      const total = state.objectives?.beacons?.length;
      polish.context([regionName, typeof lit === 'number' && total ? `${lit} of ${total} beacons awake` : ''].filter(Boolean).join('  ·  '));
      sideButton('Resume', tryResume);
      if (typeof ctx.systems.map?.open === 'function') {
        // Resume is async (it waits for pointer lock); open the chart only once play has
        // actually resumed, since map.open() refuses while paused.
        sideButton('Map', async () => {
          await tryResume();
          if (PLAY.has(state.mode)) ctx.systems.map.open();
        });
      }
      sideButton('Settings', () => showPanel('settings'));
      sideButton('Credits', () => showPanel('credits'));
      sideButton('Quit to title', () => {
        save?.saveNow?.('pagehide');
        location.reload();
      });
    } else {
      heading.textContent = 'Sandwake';
      sideButton('Settings', () => showPanel('settings'));
      sideButton('Credits', () => showPanel('credits'));
      sideButton('Back', closePanel);
    }
  }

  /**
   * Open the dialog.
   * @param {'pause'|'title'} ctxName @param {'settings'|'credits'|null} which @param {HTMLElement|null} from
   */
  function openPanel(ctxName, which, from) {
    context = ctxName;
    opener = from;
    dialog.dataset.context = ctxName;
    buildSide();
    lockNote.hidden = true;
    dialog.hidden = false;
    title.inert = true;
    if (which) showPanel(which);
    else {
      panel.textContent = '';
      panel.hidden = true;
    }
    /** @type {HTMLElement} */ (sideNav.firstElementChild)?.focus({ preventScroll: true });
    renderCredit();
  }

  function closePanel() {
    markPanel(null);
    dialog.hidden = true;
    title.inert = false;
    panel.textContent = '';
    if (state.mode === 'title') (opener ?? bBegin).focus({ preventScroll: true });
    opener = null;
  }

  /** Mark the open panel on its side button and the dialog. @param {string|null} which */
  function markPanel(which) {
    for (const b of sideNav.querySelectorAll('button')) {
      if (which && /** @type {HTMLElement} */ (b).dataset.act === which) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
    if (which) dialog.dataset.open = which;
    else delete dialog.dataset.open;
  }

  /** @param {'settings'|'credits'} which */
  function showPanel(which) {
    markPanel(which);
    panel.hidden = false;
    panel.textContent = '';
    panel.dataset.panel = which;
    if (which === 'credits') {
      for (const [tag, txt] of CREDITS_HTML) {
        const n = document.createElement(tag);
        n.textContent = txt;
        panel.appendChild(n);
      }
    } else buildSettings(panel);
    const first = tabStops(panel)[0];
    first?.focus({ preventScroll: true });
  }

  function renderCredit() {
    // The audio system's credit is non-null exactly while a player track is the chosen music.
    const audio = ctx.systems.audio;
    const text = audio && 'credit' in audio ? audio.credit ?? '' : musicName ? creditLine(musicName) : '';
    creditEl.textContent = text;
    creditEl.hidden = !text;
  }

  // ---- Settings form ---------------------------------------------------------------------
  let fieldId = 0;
  /** @param {HTMLElement} root */
  function buildSettings(root) {
    // A stored or local track may exist before it has played this session.
    if (!musicName) musicName = userTrack()?.name ?? '';
    const h = document.createElement('h3');
    h.textContent = 'Settings';
    root.appendChild(h);
    for (const group of SETTINGS_LAYOUT) {
      const sec = document.createElement('section');
      const gh = document.createElement('h4');
      gh.className = 'label';
      gh.textContent = group.title;
      sec.appendChild(gh);
      for (const f of group.fields) sec.appendChild(buildField(f));
      if (group.title === 'Sound') sec.appendChild(buildMusicRow());
      root.appendChild(sec);
    }
    const sec = document.createElement('section');
    const gh = document.createElement('h4');
    gh.className = 'label';
    gh.textContent = 'Progress';
    const row = document.createElement('div');
    row.className = 'field action';
    const reset = document.createElement('button');
    reset.className = 'ghost';
    reset.textContent = 'Reset progress';
    reset.disabled = !save?.has?.() && state.mode === 'title';
    reset.addEventListener('click', () => {
      sound('select');
      confirmInline(row, 'Erase all progress? Settings are kept.', () => {
        save?.clear?.();
        location.reload();
      }, reset);
    });
    row.appendChild(reset);
    sec.append(gh, row);
    root.appendChild(sec);
    polish.enhanceSettings(root);
  }

  /** @param {Field} f */
  function buildField(f) {
    const id = `set-${++fieldId}`;
    const value = settings.get(f.key);
    if (f.type === 'radio') {
      const fs = document.createElement('fieldset');
      fs.className = 'field radio';
      const lg = document.createElement('legend');
      lg.textContent = f.label;
      const seg = document.createElement('div');
      seg.className = 'seg';
      for (const [v, label] of /** @type {Array<[any,string]>} */ (f.options)) {
        const lab = document.createElement('label');
        const inp = document.createElement('input');
        inp.type = 'radio';
        inp.name = id;
        if (f.key === KEYS.musicSource) {
          // "My music" reads as chosen only while a player track exists.
          const mine = value !== 'original' && !!musicName;
          inp.checked = v === (mine ? 'auto' : 'original');
          if (v === 'auto' && !musicName) inp.disabled = true;
        } else inp.checked = value === v;
        inp.addEventListener('change', () => {
          if (!inp.checked) return;
          sound('select');
          settings.set(f.key, v);
          if (f.key === KEYS.musicSource) setTimeout(renderCredit, 0);
        });
        const span = document.createElement('span');
        span.textContent = label;
        lab.append(inp, span);
        seg.appendChild(lab);
      }
      fs.append(lg, seg);
      return fs;
    }
    const row = document.createElement('div');
    row.className = `field ${f.type}`;
    const lab = document.createElement('label');
    lab.htmlFor = id;
    lab.textContent = f.touchLabel && (ctx.input?.mode === 'touch' || device.mobile) ? f.touchLabel : f.label;
    const inp = document.createElement('input');
    inp.id = id;
    if (f.type === 'check') {
      inp.type = 'checkbox';
      inp.className = 'toggle';
      inp.checked = value !== false && value !== undefined ? !!value : false;
      if (f.key === KEYS.minimap) inp.checked = value !== false;
      inp.addEventListener('change', () => {
        sound('select');
        settings.set(f.key, inp.checked);
      });
      row.append(lab, inp);
      return row;
    }
    inp.type = 'range';
    inp.min = String(f.min);
    inp.max = String(f.max);
    inp.step = String(f.step);
    const num = typeof value === 'number' ? value : /** @type {number} */ (f.min);
    inp.value = String(num);
    const out = document.createElement('output');
    out.htmlFor = id;
    const show = (v) => {
      out.textContent = /** @type {any} */ (f.fmt)(v);
      inp.setAttribute('aria-valuetext', /** @type {any} */ (f.spoken)(v));
      inp.style.setProperty('--p', `${((v - /** @type {number} */ (f.min)) / (/** @type {number} */ (f.max) - /** @type {number} */ (f.min))) * 100}%`);
    };
    show(num);
    let lastTick = 0;
    inp.addEventListener('input', () => {
      const v = snap(Number(inp.value), /** @type {number} */ (f.min), /** @type {number} */ (f.max), /** @type {number} */ (f.step));
      show(v);
      settings.set(f.key, v);
      const t = performance.now();
      if (t - lastTick > 83) {
        lastTick = t;
        sound('slider');
      }
    });
    row.append(lab, inp, out);
    return row;
  }

  // ---- Player music ----------------------------------------------------------------------
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'audio/*,.mp3,.ogg,.m4a,.wav,.flac';
  picker.hidden = true;
  ui.appendChild(picker);
  /** @returns {any} the audio system's player-track API when present */
  const userTrack = () => ctx.systems.audio?.userTrack;

  function buildMusicRow() {
    const row = document.createElement('div');
    row.className = 'field action music';
    const pick = document.createElement('button');
    pick.className = 'ghost';
    pick.textContent = 'Use my own music…';
    const name = document.createElement('span');
    name.className = 'label file';
    const remove = document.createElement('button');
    remove.className = 'ghost small';
    remove.textContent = 'Remove';
    const api = userTrack();
    // audio/userTrack.js names it useFile (it toasts its own failures); setFile is the WP3 name.
    const canPick = typeof (api?.useFile ?? api?.setFile) === 'function';
    pick.disabled = !canPick;
    name.textContent = musicName || (canPick ? 'No file chosen' : 'Unavailable in this build');
    remove.hidden = !musicName || typeof api?.remove !== 'function';
    pick.addEventListener('click', () => {
      sound('select');
      picker.click();
    });
    remove.addEventListener('click', async () => {
      sound('back');
      await userTrack()?.remove?.();
      musicName = '';
      renderCredit();
      showPanel('settings');
    });
    row.append(pick, name, remove);
    return row;
  }

  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (!file) return;
    const api = userTrack();
    const use = api?.useFile ?? api?.setFile;
    if (typeof use !== 'function') return;
    const ok = await use.call(api, file);
    if (ok === false) {
      if (!api.useFile) events.emit('ui:toast', { text: 'That file could not be played.' });
    } else {
      musicName = file.name;
      settings.set(KEYS.musicSource, 'auto');
      renderCredit();
      showPanel('settings');
    }
  });

  offs.push(
    events.on('music:user', (p) => {
      musicName = p?.name ?? 'soundtrack.mp3';
      renderCredit();
    }),
    events.on('music:original', () => {
      renderCredit();
    }),
    events.on('region:enter', (p) => {
      if (p?.name) regionName = p.name;
    })
  );

  // ---- Pause / resume ----------------------------------------------------------------------
  const PLAY = new Set(['foot', 'riding', 'mounting']);

  function doPause() {
    if (!PLAY.has(state.mode)) return;
    pausedAt = performance.now();
    pauseGame(ctx);
    openPanel('pause', null, null);
  }

  /** Ask for pointer lock; resolves true when locked. */
  function lockPointer() {
    if (typeof canvas.requestPointerLock !== 'function') return Promise.resolve(true);
    if (document.pointerLockElement === canvas) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        document.removeEventListener('pointerlockchange', onChange);
        document.removeEventListener('pointerlockerror', onError);
        resolve(ok);
      };
      const onChange = () => finish(document.pointerLockElement === canvas);
      const onError = () => finish(false);
      document.addEventListener('pointerlockchange', onChange);
      document.addEventListener('pointerlockerror', onError);
      try {
        const p = /** @type {any} */ (canvas.requestPointerLock());
        if (p && typeof p.catch === 'function') p.catch(() => finish(false));
      } catch {
        finish(false);
      }
      setTimeout(() => finish(document.pointerLockElement === canvas), 800);
    });
  }

  /** @returns {Promise<boolean>} true when play resumed */
  async function tryResume() {
    if (state.mode !== 'paused') return false;
    const ok = await lockPointer();
    if (state.mode !== 'paused') return false;
    if (!ok) {
      lockNote.hidden = false;
      return false;
    }
    closePanel();
    return resumeGame(ctx);
  }

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog && context === 'pause' && !lockNote.hidden) tryResume();
  });

  function onLockChange() {
    if (starting) {
      if (document.pointerLockElement) hadLock = true;
      else if (hadLock) pauseAsked = true;
      return;
    }
    if (!document.pointerLockElement && PLAY.has(state.mode)) doPause();
  }
  document.addEventListener('pointerlockchange', onLockChange);

  function onCanvasClick() {
    if (PLAY.has(state.mode) && !ctx.input.locked) ctx.input.requestLock();
  }
  canvas.addEventListener('click', onCanvasClick);

  // ---- Keyboard -----------------------------------------------------------------------------
  /** Focusable controls inside a root, in order. */
  const focusables = (root) =>
    /** @type {HTMLElement[]} */ ([...root.querySelectorAll('button:not([tabindex="-1"]), input, [tabindex]:not([tabindex="-1"])')]).filter(
      (n) => !(/** @type {any} */ (n).disabled) && n.offsetParent !== null
    );

  /**
   * Real Tab stops inside a root: like `focusables`, but a radio group contributes one stop
   * (its checked radio, or its first enabled radio when none is checked).
   * @param {HTMLElement} root
   */
  function tabStops(root) {
    /** @type {Set<string>} */
    const seen = new Set();
    const all = focusables(root);
    return all.filter((n) => {
      if (!(n instanceof HTMLInputElement) || n.type !== 'radio' || !n.name) return true;
      if (seen.has(n.name)) return false;
      const group = all.filter((r) => r instanceof HTMLInputElement && r.type === 'radio' && r.name === n.name);
      const stop = group.find((r) => /** @type {HTMLInputElement} */ (r).checked) ?? group[0];
      if (stop !== n) return false;
      seen.add(n.name);
      return true;
    });
  }

  /** @param {KeyboardEvent} e */
  function onKey(e) {
    const m = state.mode;
    if (PLAY.has(m) && (e.code === 'Escape' || e.code === 'KeyP')) {
      if (ui.hasAttribute('data-photo')) return;
      e.preventDefault();
      doPause();
      return;
    }
    const open = panelOpen();
    if (!open && m !== 'title') return;
    const root = open ? dialog : nav;
    if (e.code === 'KeyP' && open && context === 'pause' && panel.hidden) {
      // P toggles pause (spec 6.4), but only from the top level: never while typing.
      const a = document.activeElement;
      const typing = a instanceof HTMLInputElement && a.type !== 'radio' && a.type !== 'checkbox' && a.type !== 'range';
      if (!typing && performance.now() - pausedAt >= 300) {
        e.preventDefault();
        sound('back');
        tryResume();
      }
      return;
    }
    if (e.key === 'Escape') {
      if (performance.now() - pausedAt < 300) return;
      e.preventDefault();
      sound('back');
      if (open && !panel.hidden && context === 'pause') {
        const from = /** @type {HTMLElement|null} */ (sideNav.querySelector('[aria-current="true"]'));
        markPanel(null);
        panel.hidden = true;
        panel.textContent = '';
        (from ?? /** @type {HTMLElement} */ (sideNav.firstElementChild))?.focus();
      } else if (open && context === 'pause') tryResume();
      else if (open) closePanel();
      return;
    }
    if (e.key === 'Tab' && open) {
      const list = tabStops(dialog);
      if (!list.length) return;
      const a = /** @type {HTMLElement} */ (document.activeElement);
      let i = list.indexOf(a);
      // Focus on a radio that is not the group's stop (e.g. focused by click): use its stop.
      if (i < 0 && a instanceof HTMLInputElement && a.type === 'radio') i = list.findIndex((n) => n instanceof HTMLInputElement && n.name === a.name);
      if (i < 0 || !dialog.contains(a)) {
        e.preventDefault();
        (e.shiftKey ? list[list.length - 1] : list[0]).focus();
      } else if (e.shiftKey && i === 0) {
        e.preventDefault();
        list[list.length - 1].focus();
      } else if (!e.shiftKey && i === list.length - 1) {
        e.preventDefault();
        list[0].focus();
      }
      return;
    }
    // Arrows work like a controller (polish/nav.js): Up and Down move between items and rows,
    // never change a value; Left and Right step a value, a tab, or a confirm choice.
    polish.navigate(e, open, () => sound('hover'));
  }
  window.addEventListener('keydown', onKey);

  ui.addEventListener('mouseover', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest?.('button');
    if (b && !(/** @type {HTMLButtonElement} */ (b).disabled)) sound('hover');
  });

  if (ctx.debug) {
    /** Debug helpers (`?debug=1`): open the pause dialog on a panel, or return to the title. */
    /** @type {any} */ (ctx.debug).ui = Object.assign(/** @type {any} */ (ctx.debug).ui ?? {}, {
      pause(which) {
        doPause();
        if (which) showPanel(which);
        else {
          // Already paused from an earlier view: show the bare pause menu, not its panel.
          markPanel(null);
          panel.hidden = true;
          panel.textContent = '';
        }
      },
      /** Return to the title. Skips the load veil so captures show the settled vista. */
      title() {
        if (panelOpen()) closePanel();
        state.mode = 'title';
        title.classList.add('no-veil');
        vistaT = 0;
        setReady();
        refreshTitle();
        title.hidden = false;
        focusTitle();
      },
      /** Hold the title orbit at time `t` (seconds). @param {number} t */
      vista(t) {
        vistaT = t;
      },
    });
  }

  // ---- Initial state ------------------------------------------------------------------------
  refreshTitle();
  let lastMode = '';

  return {
    /** Open the pause dialog (no-op outside play). */
    pause: doPause,
    /** The wait under the cover after Begin or Continue; the main loop drives it. */
    arrival,
    /** @param {number} dt */
    update(dt) {
      polish.update(dt);
      const m = state.mode;
      if (m !== lastMode) {
        lastMode = m;
        title.hidden = m !== 'title';
        if (m === 'title') {
          title.classList.remove('leaving');
          if (ready && !panelOpen()) focusTitle();
        }
        if (m !== 'paused' && m !== 'title' && panelOpen()) closePanel();
      }
      if (m === 'title') {
        updateVista(dt);
        if (!ready) {
          readyTimer += dt;
          if (readyTimer > 10) setReady();
          // v2-join: and until the camp floor is whole (scatter.nearPaved).
          else if (ctx.systems.world?.terrain?.stats?.ready && ctx.systems.scatter?.nearPaved?.(FIRST_CAMP.x, FIRST_CAMP.z) !== false && !compiling) {
            // Compile every material in the scene before Begin is offered, so the first
            // seconds of play do not hitch on shader compiles.
            compiling = true;
            const r = /** @type {any} */ (ctx.renderer);
            if (typeof r?.compileAsync === 'function') {
              Promise.race([r.compileAsync(ctx.scene, camera), new Promise((res) => setTimeout(res, 4000))])
                .catch(() => {})
                .then(setReady);
            } else setReady();
          }
        }
      }
    },
    dispose() {
      for (const off of offs) off();
      media?.removeEventListener?.('change', applyReducedMotion);
      document.removeEventListener('pointerlockchange', onLockChange);
      canvas.removeEventListener('click', onCanvasClick);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onCoverKey, true);
      arrival.dispose();
      waitLine.remove();
      picker.remove();
      polish.dispose();
    },
  };
}
