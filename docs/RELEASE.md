# Releasing Sandwake on GitHub Pages

The game is a static site. `.github/workflows/deploy.yml` builds it on every push to
`main` (and on demand), runs the unit tests and the release guard, and deploys `dist/` to
GitHub Pages at `https://<user>.github.io/sandwake/`. The build uses a relative base
(`base: './'` in `vite.config.js`), so it works at that sub-path, under any repository name,
and at a custom domain without changes.

Never publish a `dist/` built on your own machine by hand: deploy only through the
workflow.

**Shell.** The commands below are for **Git Bash** (installed with Git for Windows) or any
POSIX shell. Where Windows PowerShell needs a different form, it is given under the Bash
line.

## Pre-release checklist

Run these on the commit you are about to push, from a clean checkout of `main`:

- [ ] `npm ci` then `npm test`: all tests pass.
- [ ] `npm run build` then `npm run check-release -- --strict` (what CI runs): `OK (strict)`.
      It fails on any tracked or built audio, video, font, model or image (except the
      screenshots and social card below), unexpected files in `dist/`, anything but the
      README in `public/music` or `dist/music`, a remote URL or inlined audio or font in the
      built files, an absolute-root path, a missing credit line, and the release items below
      that are not filled in yet. Without `--strict` those items are only warnings.
- [ ] `git status --short` is clean and this prints nothing:
      `git ls-files | grep -iE '\.(mp3|ogg|wav|m4a|flac|aac|opus|webm|mp4)$'`
      (PowerShell: `git ls-files | Select-String -Pattern '\.(mp3|ogg|wav|m4a|flac|aac|opus|webm|mp4)$'`).
- [ ] In **one commit**, fill in the three release items (CI refuses to deploy until all
      are there):
  - [ ] `README.md`: replace the live-link placeholder with the Pages URL
        `https://<user>.github.io/sandwake/`. The URL is known before the first deploy.
  - [ ] Social card: add `public/social-card.png`, a 1200x630 PNG cropped from a real
        in-game capture (`npm run shots`), and add these tags to the `<head>` of
        `index.html` with the **absolute** URL (link previews in Slack, Facebook and X
        ignore relative paths), and change `twitter:card` to `summary_large_image`:

        ```html
        <meta property="og:image" content="https://<user>.github.io/sandwake/social-card.png" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta property="og:image:alt" content="A rider on a colossal sand creature crossing dunes at dusk." />
        <meta name="twitter:image" content="https://<user>.github.io/sandwake/social-card.png" />
        ```

  - [ ] Screenshots (optional, from the final build): add 1600x900 PNGs to
        `docs/screenshots/` (`npm run shots`, or photo mode with **H**) and reference them
        from `README.md` under the Play line, e.g. `![Riding a Waker](docs/screenshots/riding.png)`.
        The guard fails on a README image that does not exist.
- [ ] The credit line in `README.md` and in Credits (`src/ui/menus.js`) is exactly the line
      `npm run check-release` verifies (`CREDIT_LINE` in `tools/check-release.mjs`).
- [ ] `npm run preview`, open the printed URL in Chrome or Edge: the loading screen runs to
      100% and fades into the title; Begin starts the game; no console errors.
- [ ] `LICENSE` (plain MIT) and `NOTICE.md` (its scope) are present.

## 1. Create the public repository and push

With the GitHub CLI (`gh auth login` done once), from the project folder on `main`:

```sh
git switch main
git status --short                       # must be empty
gh repo create sandwake --public --source . --remote origin --description "An original open-world desert game in the browser (Three.js)."
git push -u origin main                  # push main only; work branches stay local
```

(Every command is on a single line, so this block also works in PowerShell.)

Without `gh`: create an empty public repository named `sandwake` on github.com (no README,
no licence, no .gitignore), then:

```sh
git remote add origin https://github.com/<user>/sandwake.git
git push -u origin main
```

## 2. Enable Pages with the workflow build type

Pages must use "GitHub Actions" as its source (not a branch):

```sh
gh api -X POST repos/<user>/sandwake/pages -f build_type=workflow
# if Pages already exists with a branch source, switch it:
gh api -X PUT repos/<user>/sandwake/pages -f build_type=workflow
```

Or on github.com: Settings → Pages → Build and deployment → Source → **GitHub Actions**.

The first push may run the workflow before Pages is enabled and fail at `configure-pages`.
After enabling, start it again:

```sh
gh workflow run deploy.yml --ref main
```

## 3. Check the deploy

```sh
gh run list --workflow deploy.yml --limit 3     # latest runs and their status
gh run watch                                    # follow the newest run to the end
gh run view --log-failed                        # if it failed: the failing step's log
gh api repos/<user>/sandwake/pages --jq '.html_url, .status, .build_type'
curl -sI https://<user>.github.io/sandwake/ | head -n 1                 # HTTP/2 200
curl -sI https://<user>.github.io/sandwake/favicon.svg | head -n 1      # HTTP/2 200
```

PowerShell (`curl` there is an alias of `Invoke-WebRequest`; call `curl.exe`):

```powershell
curl.exe -sI https://<user>.github.io/sandwake/ | Select-Object -First 1
curl.exe -sI https://<user>.github.io/sandwake/favicon.svg | Select-Object -First 1
```

Then open `https://<user>.github.io/sandwake/` in a desktop browser:

- the loading screen shows, the bar runs through its stages and fades into the title;
- the browser's developer tools show no console errors and no failed requests (Network
  tab), and every request goes to `<user>.github.io/sandwake/...`;
- Begin starts the game; Credits (title screen or pause menu) shows the credit line;
- on a phone, held sideways: Begin shows the touch buttons, and walking, looking and Stomp work.

## Updating

Every push to `main` redeploys. A run that is already deploying is allowed to finish; the
newest push deploys after it. To roll back, revert the commit on `main` and push.
