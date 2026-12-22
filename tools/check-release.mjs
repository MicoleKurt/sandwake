/**
 * Release guard, run by CI before the GitHub Pages upload (and by hand: `npm run check-release`
 * after `npm run build`). Fails (exit 1) when:
 *
 *   - git tracks an audio or video file, a font, a 3D model or an image (the project makes
 *     all of its art and sound in code); the only images allowed are docs/screenshots/*.png
 *     and the PNGs rendered from the brand SVGs (public/brand/*.png, tools/brand/build.mjs);
 *     or anything in public/music other than its README;
 *   - dist/ holds anything but html, js, css, svg and md files (plus brand/*.png and
 *     brand/site.webmanifest), or anything in dist/music other than README.md;
 *   - a built file references a remote URL (http, https, ws, protocol-relative) that the
 *     game could fetch at runtime; XML namespace URIs, the page's <meta> link-preview tags
 *     and its <link rel="canonical"> are the only allowed exceptions;
 *   - a built file inlines audio or a font (data:audio/, data:font/);
 *   - a built file loads something from an absolute root path (src/href in HTML, url() in
 *     CSS, import/fetch/Worker/URL in JS): that breaks the /<repo>/ sub-path on GitHub Pages;
 *   - the credit line is missing from README.md or from the built Credits text.
 *
 *   node tools/check-release.mjs [--strict] [--dist <dir>] [--readme <file>] [--no-git]
 *
 *   - the og:image / twitter:image tags point at the live Pages URL, but the file under it is
 *     missing from dist/ or is not a 1280x640 PNG.
 *
 * Release items still to fill in are warnings, and failures with --strict (CI deploys with
 * --strict): no social card tags, or a card URL that is not an absolute https URL (link
 * previews ignore relative paths) or is not on the Pages base; a README image that does not
 * exist; the README live-link placeholder.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? path.resolve(argv[i + 1]) : fallback;
};
const DIST = arg('--dist', path.join(root, 'dist'));
const README = arg('--readme', path.join(root, 'README.md'));
const useGit = !argv.includes('--no-git');
const strict = argv.includes('--strict');

/** The one allowed mention of an existing work, exactly as it must appear. */
const CREDIT_LINE =
  "Inspired by classic desert science fiction, including Frank Herbert's Dune. Sandwake is an original work and is not affiliated with or endorsed by the Dune franchise.";

const AUDIO_EXT = /\.(mp3|ogg|oga|wav|m4a|m4b|flac|aac|opus|weba|webm|mp4|mid|midi|aif|aiff|wma|caf|amr|mka)$/i;

/** Downloaded art the project never ships: fonts, 3D models, images, video. */
const ASSET_EXT =
  /\.(woff2?|ttf|otf|eot|glb|gltf|fbx|obj|dae|3ds|blend|stl|ply|usdz|png|jpe?g|gif|webp|avif|bmp|tga|tiff?|hdr|exr|ktx2?|dds|basis|ico|psd|mov|avi|mkv)$/i;

/** Tracked images that are allowed: README screenshots and the social card. */
const ALLOWED_TRACKED = [/^docs\/screenshots\/[^/]+\.png$/i, /^public\/social-card\.png$/, /^public\/brand\/[^/]+\.png$/];

/** Everything dist/ may hold. */
const DIST_ALLOWED = [/\.(html|js|css|svg|md)$/i, /^social-card\.png$/, /^brand\/[^/]+\.(png|webmanifest)$/];

/** The live site: link-preview image URLs start with it and map to a file in dist/. */
const PAGES_BASE = 'https://micolekurt.github.io/sandwake/';
/** Link previews (Open Graph, Twitter) want a 2:1 card of this size. */
const CARD_SIZE = { width: 1280, height: 640 };

/** URIs that appear in built code as identifiers, never fetched. */
const INERT_URLS = [
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/2000/xmlns/',
  'http://www.w3.org/XML/1998/namespace',
];

const TEXT_EXT = /\.(html?|m?js|css|json|svg|txt|xml|webmanifest|map)$/i;

const failures = [];
const warnings = [];
const fail = (m) => failures.push(m);
/** A release item still to fill in: a warning, or a failure with --strict. */
const todo = (m) => (strict ? failures : warnings).push(m);

/** @param {string} dir @returns {string[]} files relative to dir, with forward slashes */
function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, base));
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

/**
 * Remote URLs in a text, minus the inert namespace URIs.
 * @param {string} text
 * @returns {string[]}
 */
function remoteUrls(text) {
  const found = new Set();
  // Absolute http(s)/ws(s) URLs.
  for (const m of text.matchAll(/\b(?:https?|wss?):\/\/[^\s"'`)<>\\]+/gi)) found.add(m[0]);
  // Protocol-relative URLs in loading positions: src=, href=, url(, import, fetch(, new URL(, new Worker(.
  for (const m of text.matchAll(/(?:\b(?:src|href|action|poster|data)\s*=\s*["']?|url\(\s*["']?|\bimport\s*\(?\s*["']|\bfetch\s*\(\s*["'`]|\bURL\s*\(\s*["'`]|\bWorker\s*\(\s*["'`])(\/\/[^\s"'`)<>]+)/gi)) {
    found.add(m[1]);
  }
  return [...found].filter((u) => !INERT_URLS.some((ok) => u === ok || u.startsWith(ok)));
}

/**
 * Loads from an absolute root path ("/x", not "//x" and not "./x"): src/href in HTML, url()
 * in CSS, string imports, fetch, Worker and URL in JS.
 * @param {string} text
 * @param {'html'|'css'|'js'} kind
 */
function rootPaths(text, kind) {
  const res = {
    html: [/\b(?:src|href)\s*=\s*["'](\/(?!\/)[^"']*)["']/gi, /url\(\s*["']?(\/(?!\/)[^"')]*)/gi],
    css: [/url\(\s*["']?(\/(?!\/)[^"')]*)/gi, /@import\s+["'](\/(?!\/)[^"']*)["']/gi],
    js: [/(?:\bimport\s*\(\s*|\bfrom\s*|\bimport\s+|\bfetch\s*\(\s*|\bWorker\s*\(\s*|\bURL\s*\(\s*)["'`](\/(?!\/)[^"'`\s]+)["'`]/g],
  }[kind];
  const out = [];
  for (const re of res) for (const m of text.matchAll(re)) out.push(m[1]);
  return out;
}

/** The page's link-preview tags: {property or name, content}. */
function metaTags(html) {
  const out = [];
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1];
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(m[0])?.[1];
    if (key && content != null) out.push({ key, content });
  }
  return out;
}

/** Width and height from a PNG header (IHDR), or null when the bytes are not a PNG. */
function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Does the text contain the credit line (allowing JS string escapes of the apostrophe)? */
function hasCredit(text) {
  const norm = text.replace(/\\'/g, "'").replace(/\\u0027/gi, "'").replace(/&#39;|&apos;/g, "'");
  return norm.includes(CREDIT_LINE);
}

// ---- 1. git: no tracked audio, nothing tracked in public/music but its README --------------
if (useGit) {
  let tracked = [];
  try {
    tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
      .split('\0')
      .filter(Boolean);
  } catch (e) {
    fail(`could not list tracked files with git (${e.message.split('\n')[0]}); use --no-git outside a checkout`);
  }
  for (const f of tracked) {
    if (AUDIO_EXT.test(f)) fail(`git tracks an audio file: ${f}`);
    else if (ASSET_EXT.test(f) && !ALLOWED_TRACKED.some((re) => re.test(f))) {
      fail(`git tracks a font, model, image or video (all art is made in code): ${f}`);
    }
    if (f.startsWith('public/music/') && f !== 'public/music/README.md') fail(`git tracks a file in public/music: ${f}`);
    if (/^(dist|shots|node_modules)\//.test(f)) fail(`git tracks a build or capture output: ${f}`);
  }
}

// ---- 2. dist: built, no audio, dist/music holds only README.md ------------------------------
let distFiles = [];
if (!existsSync(DIST)) fail(`${path.relative(root, DIST) || DIST} does not exist: run npm run build first`);
else {
  distFiles = walk(DIST);
  if (!distFiles.includes('index.html')) fail('dist/index.html is missing');
  for (const f of distFiles) {
    if (AUDIO_EXT.test(f)) fail(`dist holds an audio file: ${f}`);
    else if (!DIST_ALLOWED.some((re) => re.test(f))) fail(`dist holds a file type that does not belong in the build: ${f}`);
    if (f.startsWith('music/') && f !== 'music/README.md') fail(`dist/music holds more than its README: ${f}`);
  }
}

// ---- 3. built files: no remote URLs, no absolute-root loads ---------------------------------
let creditInBuild = false;
for (const f of distFiles) {
  if (!TEXT_EXT.test(f)) continue;
  const text = readFileSync(path.join(DIST, f), 'utf8');
  const html = /\.html?$/i.test(f);
  // <meta> link-preview tags hold the page's own public URLs; the game never fetches them.
  const scanned = html ? text.replace(/<meta\b[^>]*>/gi, '').replace(/<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*>/gi, '') : text;
  for (const u of remoteUrls(scanned)) fail(`dist/${f} references a remote URL: ${u}`);
  for (const m of text.matchAll(/data:(audio|font)\/[\w.+-]*/gi)) fail(`dist/${f} inlines ${m[1].toLowerCase()} (${m[0]})`);
  const kind = html ? 'html' : /\.css$/i.test(f) ? 'css' : /\.m?js$/i.test(f) ? 'js' : null;
  if (kind) for (const p of rootPaths(text, kind)) fail(`dist/${f} loads an absolute-root path (breaks the Pages sub-path): ${p}`);
  if (/\.m?js$/i.test(f) && hasCredit(text)) creditInBuild = true;
}

// ---- 4. the credit line ----------------------------------------------------------------------
if (!existsSync(README)) fail('README.md is missing');
else if (!hasCredit(readFileSync(README, 'utf8'))) fail('README.md does not contain the credit line exactly');
if (distFiles.length && !creditInBuild) fail('the built Credits text (dist/assets/*.js) does not contain the credit line exactly');

// ---- Release items still to fill in (warnings; failures with --strict) ------------------------
if (distFiles.includes('index.html')) {
  const images = metaTags(readFileSync(path.join(DIST, 'index.html'), 'utf8')).filter((t) => /^(og|twitter):image$/i.test(t.key));
  if (!images.length) warnings.push('no social card: add public/social-card.png and the og:image / twitter:image tags with the live link (docs/RELEASE.md)');
  for (const { key, content } of images) {
    const url = content.split(/[?#]/)[0];
    if (!/^https:\/\//i.test(url)) todo(`${key} is not an absolute https URL (link previews ignore relative paths): ${content}`);
    else if (!url.startsWith(PAGES_BASE)) todo(`${key} is not on the live site ${PAGES_BASE}: ${content}`);
    else {
      // The image is served from the build: the rest of the URL is its path in dist/.
      const rel = decodeURIComponent(url.slice(PAGES_BASE.length));
      if (!distFiles.includes(rel)) fail(`${key} points at ${rel}, which dist/ does not contain (add public/${rel})`);
      else {
        const size = pngSize(readFileSync(path.join(DIST, rel)));
        if (!size) fail(`${key}: dist/${rel} is not a PNG`);
        else if (size.width !== CARD_SIZE.width || size.height !== CARD_SIZE.height) {
          fail(`${key}: dist/${rel} is ${size.width}x${size.height}, link previews want ${CARD_SIZE.width}x${CARD_SIZE.height}`);
        }
      }
    }
  }
}
if (existsSync(README)) {
  const md = readFileSync(README, 'utf8');
  for (const m of md.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
    if (!/^[a-z]+:/i.test(m[1]) && !existsSync(path.join(path.dirname(README), m[1]))) todo(`README image does not exist: ${m[1]}`);
  }
  if (/live link goes here/i.test(md)) todo('README still has the live-link placeholder');
}

for (const w of warnings) console.log(`warning: ${w}`);
if (failures.length) {
  for (const f of failures) console.error(`FAIL: ${f}`);
  console.error(`check-release: ${failures.length} problem(s).`);
  process.exit(1);
}
console.log(`check-release: OK${strict ? ' (strict)' : ''} (${distFiles.length} built files checked${useGit ? ', git index clean of audio and downloaded art' : ''}).`);
