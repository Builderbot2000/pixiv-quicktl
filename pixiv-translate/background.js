import "./config.js";
import {
  buildCandidates,
  buildTranslateUrl,
  makeFilename,
  extFromUrl,
  mimeFromExt,
  arrayBufferToBase64
} from "./pixiv-url.js";

const CFG = self.PTX_CONFIG;
const MENU_ID = "ptx-translate";
const RULE_ID = 1;
const NOTIFY_TITLE = "Pixiv → Translate";
const jobKey = (tabId) => `job:${tabId}`;

// ---------------------------------------------------------------------------
// Setup: Referer rule + context menu
// ---------------------------------------------------------------------------

async function ensureRefererRule() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules: [{
      id: RULE_ID,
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
}

function createMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "Translate image with Google Translate",
      contexts: ["image"],
      documentUrlPatterns: ["https://www.pixiv.net/*"],
      targetUrlPatterns: ["https://i.pximg.net/*"]
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  createMenu();
  ensureRefererRule().catch((e) => console.error("[PTX] DNR rule failed", e));
});

chrome.runtime.onStartup.addListener(() => {
  ensureRefererRule().catch((e) => console.error("[PTX] DNR rule failed", e));
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function notify(message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: NOTIFY_TITLE,
    message: String(message).slice(0, 300)
  });
}

async function getSettings() {
  return chrome.storage.sync.get(CFG.DEFAULTS);
}

function maxBytes() {
  return Math.min(CFG.MAX_UPLOAD_BYTES, CFG.SESSION_SAFE_BYTES);
}

class FetchError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** HEAD probe. Returns { ok, status, size } (size = null if unknown). */
async function probe(url) {
  try {
    const res = await fetch(url, { method: "HEAD", credentials: "omit", cache: "no-store" });
    const len = res.headers.get("content-length");
    return { ok: res.ok, status: res.status, size: len ? Number(len) : null };
  } catch (e) {
    return { ok: false, status: 0, size: null };
  }
}

async function fetchImage(url) {
  let res;
  try {
    res = await fetch(url, { credentials: "omit", cache: "no-store" });
  } catch (e) {
    throw new FetchError(`network error (${e.message})`, 0);
  }
  if (!res.ok) throw new FetchError(`HTTP ${res.status}`, res.status);
  const buf = await res.arrayBuffer();
  const headerType = (res.headers.get("content-type") || "").split(";")[0].trim();
  const mimeType = headerType.startsWith("image/") ? headerType : mimeFromExt(extFromUrl(url));
  return { buf, mimeType };
}

/**
 * Decide which URLs to try, in order.
 * Originals are probed with HEAD; the first 200 within the size limit wins.
 */
async function resolveCandidateUrls(srcUrl, preferOriginal) {
  const c = buildCandidates(srcUrl);
  if (!c) return [srcUrl]; // unknown shape: fail open
  const urls = [];
  if (preferOriginal) {
    for (const url of c.originals) {
      const p = await probe(url);
      if (!p.ok) continue;
      if (p.size !== null && p.size > maxBytes()) {
        console.debug("[PTX] original too large, using master", url, p.size);
      } else {
        urls.push(url);
      }
      break; // found the original (used or skipped for size)
    }
  }
  urls.push(c.master);
  if (!urls.includes(srcUrl)) urls.push(srcUrl); // last resort
  return urls;
}

async function loadBestImage(srcUrl, preferOriginal) {
  await ensureRefererRule(); // cheap + idempotent; covers SW restarts / odd lifecycles
  const urls = await resolveCandidateUrls(srcUrl, preferOriginal);
  let lastErr = null;
  for (const url of urls) {
    try {
      const { buf, mimeType } = await fetchImage(url);
      if (buf.byteLength > maxBytes()) {
        lastErr = new FetchError(`image too large (${(buf.byteLength / 1048576).toFixed(1)} MB)`, 0);
        continue;
      }
      console.debug("[PTX] using", url, buf.byteLength, "bytes");
      return {
        url,
        mimeType,
        filename: makeFilename(srcUrl, url, mimeType),
        dataUrl: `data:${mimeType};base64,${arrayBufferToBase64(buf)}`
      };
    } catch (e) {
      lastErr = e;
      console.debug("[PTX] fetch failed", url, e.message);
    }
  }
  throw lastErr || new FetchError("no candidate URL", 0);
}

// ---------------------------------------------------------------------------
// Main action
// ---------------------------------------------------------------------------

async function handleImage(srcUrl, tab) {
  const settings = await getSettings();
  let image;
  try {
    image = await loadBestImage(srcUrl, settings.preferOriginal);
  } catch (e) {
    notify(`Image fetch failed: ${e.message}`);
    return { ok: false, error: e.message };
  }

  const url = buildTranslateUrl(CFG.TRANSLATE_URL, settings.sourceLang, settings.targetLang);
  const createProps = { url, active: !settings.openInBackground };
  if (tab && tab.id !== undefined && tab.id >= 0) {
    createProps.index = tab.index + 1;
    createProps.openerTabId = tab.id;
  }
  const newTab = await chrome.tabs.create(createProps);
  const job = { dataUrl: image.dataUrl, filename: image.filename, mimeType: image.mimeType, sourceUrl: image.url };
  try {
    await chrome.storage.session.set({ [jobKey(newTab.id)]: job });
  } catch (e) {
    notify(`Could not hand image to the new tab: ${e.message}`);
    return { ok: false, error: e.message };
  }
  return { ok: true, tabId: newTab.id, url: image.url, filename: image.filename };
}

// Exposed for automated tests (the context menu cannot be clicked programmatically).
self.__ptxHandleImage = handleImage;

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !info.srcUrl) return;
  handleImage(info.srcUrl, tab).catch((e) => {
    console.error("[PTX]", e);
    notify(`Unexpected error: ${e.message}`);
  });
});

// ---------------------------------------------------------------------------
// Messaging with translate-content.js
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  if (!msg || tabId === undefined) return false;

  if (msg.type === "GET_JOB") {
    const key = jobKey(tabId);
    chrome.storage.session.get(key).then(
      (r) => sendResponse(r[key] || null),
      () => sendResponse(null)
    );
    return true;
  }

  if (msg.type === "JOB_DONE") {
    chrome.storage.session.remove(jobKey(tabId)).finally(() => {
      if (!msg.ok) notify(msg.error || "Could not insert image into Google Translate");
      sendResponse({ received: true });
    });
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(jobKey(tabId));
});
