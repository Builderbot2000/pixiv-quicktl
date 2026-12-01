# Development

Developer notes for the Chrome MV3 extension. Design spec: [SPEC.md](SPEC.md). User docs: [README.md](README.md).

## Build
```
npm run build          # validate manifest → syntax-check → unit + e2e tests → package
npm run build:fast     # same, without tests
npm run build -- --copy-to /mnt/c/Users/<you>/Desktop/pixiv-translate   # WSL: also copy to Windows
```
Output in `dist/`:
- `dist/pixiv-translate/` — unpacked build (only runtime files, no tests)
- `dist/pixiv-translate-<version>.zip` — same files, `manifest.json` at the root (Chrome Web Store upload / sharing)

The build stops if the manifest is invalid, a referenced file is missing, a JS file has a syntax error, or tests fail.

## Install (dev mode)
chrome://extensions → enable **Developer mode** → **Load unpacked** → select `dist/pixiv-translate/` (or the `--copy-to` folder).
Chrome can't load a .zip directly; unzip it first if you're using the zip. After rebuilding, press ↻ on the extension card.

## Layout
- `pixiv-translate/` – the extension (no build step). `pixiv-url.js` holds the pure URL logic used by `background.js`.
- `test/unit.test.js` – URL parsing / candidate tests (Node).
- `test/e2e.mjs` – loads the extension in Chrome for Testing; a local HTTPS server impersonates pixiv.net, i.pximg.net (403 without the pixiv Referer) and translate.google.com via `--host-resolver-rules`. Its self-signed cert is generated into `test/certs/` on first run (needs `openssl`).
- `test/live.mjs` – smoke test against the real pixiv CDN + Google Translate (screenshot in `test/live-out/`).

## Tests
```
npm install
npm test            # unit + e2e (offline)
npm run test:live   # real sites; env: PAGE=1 PREFER_ORIGINAL=0 HEADED=1 SETTLE_MS=30000
```
Branded Google Chrome ignores `--load-extension`, so tests use Playwright's Chromium (`npx playwright install chromium`) or `CHROME_PATH`.

## Notes / deviations from spec
- The context menu click can't be automated; tests call the same handler via `self.__ptxHandleImage(srcUrl, tab)` in the service worker.
- `chrome.storage.session` is capped at 10 MB and the image is stored as base64, so the effective size limit is `min(MAX_UPLOAD_BYTES, SESSION_SAFE_BYTES = 7 MB)`; bigger originals fall back to master1200.
- Spec test #10 (extension reload) is covered by a browser restart on the same profile; `chrome.runtime.reload()` disables command-line-loaded extensions in the test harness.

## Releasing
1. Bump `version` in `pixiv-translate/manifest.json` and `package.json`, add a `CHANGELOG.md` entry.
2. `npm run build`
3. Commit, tag `vX.Y.Z`, push, and attach `dist/pixiv-translate-X.Y.Z.zip` to a GitHub release.
