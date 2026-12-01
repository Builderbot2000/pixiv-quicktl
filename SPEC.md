# Spec: "Pixiv → Google Translate" Chrome Extension

## 1. Summary

A Chrome extension (Manifest V3) that automates this manual action:

> Drag an illustration or manga page from pixiv.net and drop it on the image drop zone at translate.google.com (Images tab).

The user right-clicks an image on Pixiv and picks **"Translate image with Google Translate"**. A new tab opens on Google Translate's Images tab with the languages already set, and the image is dropped into it, so Google begins translating with no further clicks.

No API keys, no OCR of our own, no backend. The extension just moves the image and simulates the drop.

## 2. Goals / Non-goals

**Goals**
- One right-click → translated image in a new tab.
- Behave like a real drag-and-drop from the page's point of view (synthetic `dragenter` → `dragover` → `drop` events carrying a real `File`).
- Configurable source/target language (default `ja` → `en`).
- Fetch the highest-quality version of the image that Google will accept.
- Fail visibly with a clear message, never silently.

**Non-goals (v1)**
- Translating every page of a multi-page manga post in one go (see §11, Future).
- Ugoira (animated) works.
- Any translation outside Google Translate's web UI.
- Firefox / Safari support.

## 3. File structure

```
pixiv-translate/
├── manifest.json
├── background.js          # service worker: menu, fetch, job hand-off
├── translate-content.js   # content script on translate.google.com: simulate the drop
├── config.js              # selectors, timeouts, defaults (shared constants)
├── options.html
├── options.js
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

Plain JavaScript (ES modules where supported), no build step and no dependencies, so the folder loads directly with **chrome://extensions → Developer mode → Load unpacked**.

## 4. manifest.json

```json
{
  "manifest_version": 3,
  "name": "Pixiv → Google Translate",
  "version": "1.0.0",
  "description": "Right-click a Pixiv image to drop it into Google Translate's image translator.",
  "permissions": [
    "contextMenus",
    "declarativeNetRequestWithHostAccess",
    "storage",
    "notifications"
  ],
  "host_permissions": [
    "https://i.pximg.net/*",
    "https://www.pixiv.net/*",
    "https://translate.google.com/*"
  ],
  "background": { "service_worker": "background.js", "type": "module" },
  "content_scripts": [
    {
      "matches": ["https://translate.google.com/*"],
      "js": ["translate-content.js"],
      "run_at": "document_idle"
    }
  ],
  "options_page": "options.html",
  "icons": { "16": "icons/icon16.png", "48": "icons/icon48.png", "128": "icons/icon128.png" }
}
```

Notes:
- The content script cannot be an ES module when declared statically. Either inline the constants it needs or load `config.js` as a second entry in `"js"` before `translate-content.js` (exposing a global such as `self.PTX_CONFIG`). Pick one and keep it consistent.
- Icons can be simple generated placeholders.

## 5. User settings (options page, `chrome.storage.sync`)

| Key | Type | Default | Meaning |
|---|---|---|---|
| `sourceLang` | string | `"ja"` | Google Translate `sl` code. Allow `"auto"`. |
| `targetLang` | string | `"en"` | Google Translate `tl` code. |
| `preferOriginal` | boolean | `true` | Try the full-size original before the `master1200` preview. |
| `openInBackground` | boolean | `false` | Open the Translate tab without switching to it. |

The options page is a simple form with two `<select>`s (common languages plus a free-text field) and two checkboxes. Save on change and show a "Saved" indicator.

## 6. Flow

```
[pixiv.net tab]  right-click <img> → context menu click
        │  info.srcUrl, tab
        ▼
[background.js]
  1. resolve best image URL (§7.2)
  2. fetch image bytes with Referer header (§7.1)
  3. store job {dataUrl, filename, mimeType} in chrome.storage.session keyed by new tab id
  4. open https://translate.google.com/?sl=<sl>&tl=<tl>&op=images next to current tab
        ▼
[translate-content.js on the new tab]
  5. ask background: "job for my tab?"  → receives job (or null → do nothing)
  6. wait for the drop zone (§8.1)
  7. build File + DataTransfer, dispatch dragenter/dragover/drop (§8.2)
  8. verify upload started; if not, fallback (§8.3)
  9. report success/failure to background → clear job
```

## 7. background.js

### 7.1 Referer header rule

`i.pximg.net` returns **403** unless the request carries `Referer: https://www.pixiv.net/`. Register a **session** DNR rule on startup (`chrome.runtime.onInstalled` **and** `chrome.runtime.onStartup`; it's idempotent, so remove id 1 first and then add it):

```js
await chrome.declarativeNetRequest.updateSessionRules({
  removeRuleIds: [1],
  addRules: [{
    id: 1,
    priority: 1,
    action: {
      type: "modifyHeaders",
      requestHeaders: [{ header: "referer", operation: "set", value: "https://www.pixiv.net/" }]
    },
    condition: {
      requestDomains: ["i.pximg.net"],
      initiatorDomains: [chrome.runtime.id],
      resourceTypes: ["xmlhttprequest", "other"]
    }
  }]
});
```

Limiting the rule to `initiatorDomains: [chrome.runtime.id]` means only the extension's own fetches are modified, never ordinary browsing.

Fetch with `fetch(url, { credentials: "omit", cache: "no-store" })`. Treat non-2xx as failure.

### 7.2 Resolving the best image URL

Pixiv image URLs take these forms:

| Kind | Example |
|---|---|
| Thumbnail | `https://i.pximg.net/c/250x250_80_a2/img-master/img/2024/05/01/12/34/56/123456789_p0_square1200.jpg` |
| Preview (master) | `https://i.pximg.net/img-master/img/2024/05/01/12/34/56/123456789_p0_master1200.jpg` |
| Original | `https://i.pximg.net/img-original/img/2024/05/01/12/34/56/123456789_p0.png` (or `.jpg` / `.gif`) |

Algorithm:
1. Parse `srcUrl`. Extract the date path `img/YYYY/MM/DD/hh/mm/ss`, the `illustId`, and the page index `pN`.
2. Build the **master** URL: `https://i.pximg.net/img-master/img/<date>/<id>_p<N>_master1200.jpg`.
3. If `preferOriginal` is set, try the **original** candidates in order with `.jpg`, `.png`, `.gif`, using a `HEAD` request (or a `GET` that aborts once the headers arrive), and take the first 200.
4. If the original is above `MAX_UPLOAD_BYTES` (configurable in `config.js`, default 10 MB, **verify against Google's real limit during testing**), use master instead.
5. If parsing fails (unknown URL shape), fall back to fetching `srcUrl` as-is.

Optional improvement: if the user is logged in, `GET https://www.pixiv.net/ajax/illust/<id>/pages` returns exact `urls.original` / `urls.regular` for each page. It must be called from a page context on pixiv.net (cookies), so this needs a content script there. Not required for v1.

### 7.3 Context menu

```js
chrome.contextMenus.create({
  id: "ptx-translate",
  title: "Translate image with Google Translate",
  contexts: ["image"],
  documentUrlPatterns: ["https://www.pixiv.net/*"],
  targetUrlPatterns: ["https://i.pximg.net/*"]
});
```

Create it inside `onInstalled` (and use `removeAll` first to avoid duplicate-id errors on reload).

### 7.4 Job hand-off

- MV3 service workers can be terminated at any time, so **don't keep jobs in memory**. Use `chrome.storage.session` with the key `job:<tabId>`.
- `Blob` can't be passed through `runtime` messaging, so store and send the image as a **base64 data URL** string, along with `filename` (e.g. `123456789_p0.png`) and `mimeType`.
- Create the tab with `chrome.tabs.create({ url, index: currentTab.index + 1, active: !openInBackground, openerTabId: currentTab.id })`, then write the job under the new `tab.id` **before** the content script could ask for it. The content script also retries (§8), so a race is harmless.
- Message API (`chrome.runtime.onMessage`):
  - `{type: "GET_JOB"}` → reply with the job for `sender.tab.id`, or `null`.
  - `{type: "JOB_DONE", ok: boolean, error?: string}` → delete the job, and if `!ok` show a `chrome.notifications` error.
- Clean up stale jobs in `chrome.tabs.onRemoved`.
- Remember to `return true` from the listener when replying asynchronously.

### 7.5 Error handling

Show a notification (title "Pixiv → Translate", short message) for:
- image fetch failed (include HTTP status)
- drop zone not found / upload not detected (sent from the content script)

## 8. translate-content.js

Runs on every translate.google.com page but **does nothing** unless the background returns a job for this tab. Ask with `GET_JOB` up to 5 times, 300 ms apart, then give up silently.

### 8.1 Finding the drop zone

Google's markup is minified and changes, so **all selectors live in `config.js`** as an ordered list of strategies, tried in order:

1. `input[type="file"][accept*="image"]`: if found, use its nearest visible ancestor that covers the upload area (walk up until `getBoundingClientRect()` is wider than ~300 px) as the drop target.
2. An element whose text matches a drag-and-drop phrase (e.g. `/drag|drop|browse/i`). Treat this as a secondary hint only, since the UI language varies.
3. Fallback: `document.elementFromPoint(innerWidth/2, innerHeight/2)`.

Wait for it with a `MutationObserver` plus polling, timeout `DROPZONE_TIMEOUT_MS` (default 10 000). The Images tab renders after `document_idle`, so don't assume it exists on first run.

**Implementer must verify the selectors against the live page in DevTools** and adjust `config.js`. Log which strategy matched (`console.debug("[PTX] dropzone via", strategy)`).

### 8.2 Simulating the drop

```js
const blob = await (await fetch(job.dataUrl)).blob();
const file = new File([blob], job.filename, { type: job.mimeType, lastModified: Date.now() });

const dt = new DataTransfer();
dt.items.add(file);

const rect = target.getBoundingClientRect();
const opts = {
  bubbles: true, cancelable: true, composed: true,
  dataTransfer: dt,
  clientX: rect.left + rect.width / 2,
  clientY: rect.top + rect.height / 2
};

for (const type of ["dragenter", "dragover", "drop"]) {
  target.dispatchEvent(new DragEvent(type, opts));
  await sleep(50);
}
```

- Use `DragEvent`, not `Event`; Chrome allows a constructed `DataTransfer` in the init dict.
- The events bubble, so a listener on any ancestor (which is common) still receives them.

### 8.3 Verify and fallback

After the drop, watch up to `UPLOAD_DETECT_TIMEOUT_MS` (default 5000) for a sign the upload began. Any of these count:
- a new `<img>` with a `blob:` or `data:` src appearing in the Images panel
- the drop zone element being removed or hidden
- a progress / spinner element appearing (selector in `config.js`)

If nothing is detected:
1. **Fallback A:** set the file input directly: `input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true }));`, then re-run detection.
2. If that also fails, send `JOB_DONE {ok:false, error:"Could not insert image into Google Translate"}`.

On success, send `JOB_DONE {ok:true}`.

Make sure the drop runs **once per job**. Guard with a module-level flag so SPA re-renders or re-injection can't drop twice.

## 9. config.js (constants)

```js
self.PTX_CONFIG = {
  TRANSLATE_URL: "https://translate.google.com/",
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024,   // verify real limit
  DROPZONE_TIMEOUT_MS: 10000,
  UPLOAD_DETECT_TIMEOUT_MS: 5000,
  SELECTORS: {
    fileInput: 'input[type="file"][accept*="image"]',
    uploadedPreview: 'img[src^="blob:"], img[src^="data:"]',
    spinner: '[role="progressbar"]'
  },
  DEFAULTS: { sourceLang: "ja", targetLang: "en", preferOriginal: true, openInBackground: false }
};
```

## 10. Acceptance criteria / manual test plan

| # | Test | Expected |
|---|---|---|
| 1 | Right-click a single illustration on an artwork page (`/artworks/<id>`) | Menu item appears; new tab opens on Translate Images tab, `ja→en`; image drops in and translation starts with no clicks |
| 2 | Right-click page 3 of a multi-page manga | Page 3 (`_p2`) is the image translated, not page 1 |
| 3 | Right-click a thumbnail in search results / ranking | Works; resolves to master or original, not the 250px thumb |
| 4 | Original is PNG | `.png` candidate found and used |
| 5 | `preferOriginal = false` | master1200 used |
| 6 | Change target language to `fr` in options | New tab URL has `tl=fr` |
| 7 | Right-click a normal image on a non-Pixiv site | Menu item does **not** appear |
| 8 | Open translate.google.com manually | Content script does nothing, no console errors |
| 9 | Simulate failure (break the selector in config) | Fallback A tried; then error notification shown |
| 10 | Reload the extension, use again | No duplicate menu items; still works (session DNR rule re-added) |
| 11 | Browsing pixiv normally with the extension on | Pixiv's own image loading unaffected (DNR rule scoped to the extension) |

## 11. Future (not v1)

- **"Translate all pages"** menu item: read the page list from `/ajax/illust/<id>/pages` and open one Translate tab per page (with a confirmation prompt if there are more than 5).
- Keyboard shortcut (`commands`) for the image under the cursor.
- Optional Google Lens target as an alternative to Translate.

## 12. Known risks

- **Google UI changes** can break dropzone detection. Keeping all selectors in `config.js` with a fallback chain keeps fixes to one line.
- **Google upload size/format limits** are not documented here. Test with a large PNG original and tune `MAX_UPLOAD_BYTES` / fallback-to-master logic.
- **Pixiv URL format changes**: the parser must fail open (use `srcUrl` as-is) rather than throwing.
