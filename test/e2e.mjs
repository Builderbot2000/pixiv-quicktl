// End-to-end tests: loads the unpacked extension into Chrome for Testing and mocks
// pixiv.net, i.pximg.net and translate.google.com with Playwright routes.
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import https from "node:https";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { findChrome } from "./chrome-path.mjs";

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../pixiv-translate");
const DATE = "2024/05/01/12/34/56";
const ID = "123456789";
const THUMB = `https://i.pximg.net/c/250x250_80_a2/img-master/img/${DATE}/${ID}_p0_square1200.jpg`;
const MANGA_P2 = `https://i.pximg.net/c/250x250_80_a2/img-master/img/${DATE}/${ID}_p2_square1200.jpg`;

// --- mock server state ------------------------------------------------------
const state = {
  translateMode: "drop", // drop | input | dead | delayed
  images: {},            // url -> { status, body, type, headLength? }
  requests: [],          // { method, url, referer }
};

function fakeImage(n, tag) {
  // Not a real image, but deterministic bytes we can compare after upload.
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 7 + tag.charCodeAt(i % tag.length)) & 255;
  return b;
}

function translateHtml(mode) {
  return `<!doctype html><html><body style="margin:0">
  <h1>Mock Google Translate</h1>
  <div id="app"></div>
  <script>
  const MODE = ${JSON.stringify(mode)};
  function show(f, via) {
    const img = document.createElement("img");
    img.id = "uploaded";
    img.src = URL.createObjectURL(f);
    img.dataset.name = f.name; img.dataset.size = f.size; img.dataset.type = f.type; img.dataset.via = via;
    document.getElementById("zone").style.display = "none";
    document.body.appendChild(img);
    window.__drops = (window.__drops || 0) + 1;
  }
  function render() {
    document.getElementById("app").innerHTML =
      '<div id="zone" style="width:640px;height:320px;border:2px dashed #888;margin:40px">' +
      '<div><span>Drag and drop</span> or <label>Browse your files<input id="fi" type="file" accept="image/jpeg,image/png,.jpg" style="display:none"></label></div></div>';
    const zone = document.getElementById("zone");
    if (MODE === "drop" || MODE === "delayed") {
      zone.addEventListener("dragover", (e) => e.preventDefault());
      // Listener on an ancestor, like real apps: relies on bubbling.
      document.getElementById("app").addEventListener("drop", (e) => { e.preventDefault(); show(e.dataTransfer.files[0], "drop"); });
    }
    if (MODE === "input") {
      document.getElementById("fi").addEventListener("change", (e) => show(e.target.files[0], "input"));
    }
  }
  if (MODE === "delayed") setTimeout(render, 2000); else render();
  </script></body></html>`;
}

// --- test runner -------------------------------------------------------------
const results = [];
async function t(name, fn) {
  try {
    await fn();
    results.push([name, true]);
    console.log(`  ✓ ${name}`);
  } catch (e) {
    results.push([name, false, e]);
    console.log(`  ✗ ${name}\n      ${String(e.stack).split("\n").slice(0, 8).join("\n      ")}`);
  }
}

// One local HTTPS server impersonates all three hosts (via --host-resolver-rules).
// Throwaway self-signed cert for the fake hosts, generated on first run (gitignored).
const certDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "certs");
if (!fs.existsSync(path.join(certDir, "key.pem"))) {
  fs.mkdirSync(certDir, { recursive: true });
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650", "-subj", "/CN=ptx-test",
    "-keyout", path.join(certDir, "key.pem"), "-out", path.join(certDir, "cert.pem"),
    "-addext", "subjectAltName=DNS:translate.google.com,DNS:www.pixiv.net,DNS:i.pximg.net",
  ], { stdio: "ignore" });
}
const server = https.createServer({
  key: fs.readFileSync(path.join(certDir, "key.pem")),
  cert: fs.readFileSync(path.join(certDir, "cert.pem")),
}, (req, res) => {
  const host = req.headers.host.split(":")[0];
  const url = `https://${host}${req.url}`;
  if (host === "www.pixiv.net") {
    res.setHeader("content-type", "text/html");
    return res.end(`<html><body><img src="${THUMB}"></body></html>`);
  }
  if (host === "translate.google.com") {
    res.setHeader("content-type", "text/html");
    return res.end(translateHtml(state.translateMode));
  }
  // i.pximg.net — like the real CDN, 403 unless the Referer is pixiv.
  state.requests.push({ method: req.method, url, referer: req.headers.referer });
  if (req.headers.referer !== "https://www.pixiv.net/") { res.statusCode = 403; return res.end("forbidden"); }
  const img = state.images[url];
  if (!img) { res.statusCode = 404; return res.end("nope"); }
  res.statusCode = img.status ?? 200;
  res.setHeader("content-type", img.type);
  res.setHeader("content-length", String(req.method === "HEAD" ? (img.headLength ?? img.body.length) : img.body.length));
  res.end(req.method === "HEAD" ? undefined : img.body);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ptx-e2e-"));
const launch = () => chromium.launchPersistentContext(userDataDir, {
  executablePath: findChrome(),
  headless: true,
  ignoreHTTPSErrors: true,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    "--ignore-certificate-errors",
    `--host-resolver-rules=${["translate.google.com", "www.pixiv.net", "i.pximg.net"]
      .map((h) => `MAP ${h}:443 127.0.0.1:${PORT}`).join(",")}`,
  ],
});
async function getWorker(ctx) {
  return ctx.serviceWorkers()[0] || ctx.waitForEvent("serviceworker");
}
let context = await launch();
let sw = await getWorker(context);

// Record notifications from inside the service worker.
async function installNotifySpy() {
  await sw.evaluate(() => {
    self.__notes = [];
    if (!self.__origCreate) self.__origCreate = chrome.notifications.create.bind(chrome.notifications);
    chrome.notifications.create = (opts, cb) => { self.__notes.push(opts.message); return self.__origCreate(opts, cb); };
  });
}
const notes = () => sw.evaluate(() => self.__notes);

const pixivPage = await context.newPage();
await pixivPage.goto(`https://www.pixiv.net/artworks/${ID}`);

async function setSettings(s) {
  await sw.evaluate(async (s) => { await chrome.storage.sync.clear(); await chrome.storage.sync.set(s); }, s);
}

/** Simulate the context-menu click and wait for the translate tab to finish. */
async function runJob(srcUrl, { expectTab = true } = {}) {
  state.requests = [];
  await installNotifySpy();
  const pagePromise = expectTab ? context.waitForEvent("page") : null;
  const res = await sw.evaluate(async (src) => {
    const [tab] = await chrome.tabs.query({ url: "https://www.pixiv.net/*" });
    return self.__ptxHandleImage(src, tab);
  }, srcUrl);
  if (!expectTab) return { res };
  const page = await pagePromise;
  const consoleMsgs = [];
  page.on("console", (m) => { consoleMsgs.push(m); if (process.env.DEBUG) console.log("    [page]", m.type(), m.text()); });
  await page.waitForLoadState();
  // Wait until the job has been consumed (JOB_DONE removes it).
  await waitFor(async () => {
    const left = await sw.evaluate((id) => chrome.storage.session.get(`job:${id}`), res.tabId);
    return Object.keys(left).length === 0;
  }, 25000, "job never completed");
  return { res, page, consoleMsgs };
}

async function waitFor(fn, ms, msg) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(msg);
}

async function uploaded(page) {
  return page.evaluate(() => {
    const img = document.getElementById("uploaded");
    return img ? { ...img.dataset, drops: window.__drops } : null;
  });
}

const masterUrl = (p = 0) => `https://i.pximg.net/img-master/img/${DATE}/${ID}_p${p}_master1200.jpg`;
const origUrl = (ext, p = 0) => `https://i.pximg.net/img-original/img/${DATE}/${ID}_p${p}.${ext}`;

function resetImages() {
  state.images = {
    [masterUrl(0)]: { body: fakeImage(5000, "m0"), type: "image/jpeg" },
    [origUrl("png", 0)]: { body: fakeImage(20000, "o0"), type: "image/png" },
    [masterUrl(2)]: { body: fakeImage(4000, "m2"), type: "image/jpeg" },
    [origUrl("jpg", 2)]: { body: fakeImage(9000, "o2"), type: "image/jpeg" },
  };
}

console.log("e2e:");

await t("session DNR Referer rule installed and scoped to extension", async () => {
  const rules = await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  assert.equal(rules.length, 1);
  const r = rules[0];
  assert.equal(r.id, 1);
  assert.deepEqual(r.condition.requestDomains, ["i.pximg.net"]);
  assert.deepEqual(r.condition.initiatorDomains, [await sw.evaluate(() => chrome.runtime.id)]);
  assert.equal(r.action.requestHeaders[0].value, "https://www.pixiv.net/");
});

await t("#1/#3/#4 thumbnail -> PNG original dropped into Translate, ja→en, no clicks", async () => {
  resetImages();
  state.translateMode = "drop";
  await setSettings({});
  const { res, page } = await runJob(THUMB);
  assert.equal(res.ok, true);
  const u = new URL(page.url());
  assert.equal(u.searchParams.get("sl"), "ja");
  assert.equal(u.searchParams.get("tl"), "en");
  assert.equal(u.searchParams.get("op"), "images");
  const up = await uploaded(page);
  assert.deepEqual(up, { name: `${ID}_p0.png`, size: "20000", type: "image/png", via: "drop", drops: 1 });
  // jpg probed first (404), then png found; master/thumbnail never downloaded
  const gets = state.requests.filter((r) => r.method === "GET").map((r) => r.url);
  assert.deepEqual(gets, [origUrl("png")]);
  assert.deepEqual(state.requests.filter((r) => r.method === "HEAD").map((r) => r.url), [origUrl("jpg"), origUrl("png")]);
  // new tab opened right after the pixiv tab
  const idx = await sw.evaluate(async (id) => (await chrome.tabs.get(id)).index, res.tabId);
  const pidx = await sw.evaluate(async () => (await chrome.tabs.query({ url: "https://www.pixiv.net/*" }))[0].index);
  assert.equal(idx, pidx + 1);
  assert.ok(state.requests.every((r) => r.referer === "https://www.pixiv.net/"), "DNR Referer set on extension fetches");
  assert.deepEqual(await notes(), []);
  await page.close();
});

await t("#11 DNR rule does not touch ordinary page requests", async () => {
  state.requests = [];
  const page = await context.newPage();
  await page.goto("https://translate.google.com/?op=images");
  await page.evaluate((u) => new Promise((r) => { const i = new Image(); i.onload = i.onerror = r; i.src = u; document.body.append(i); }), masterUrl(0));
  const r = state.requests.find((x) => x.url === masterUrl(0));
  assert.ok(r, "request seen");
  assert.equal(r.referer, "https://translate.google.com/");
  await page.close();
});

await t("#2 manga page 3 -> _p2 used", async () => {
  resetImages();
  const { page } = await runJob(MANGA_P2);
  const up = await uploaded(page);
  assert.equal(up.name, `${ID}_p2.jpg`);
  assert.equal(up.size, "9000");
  await page.close();
});

await t("#5 preferOriginal=false -> master1200 used", async () => {
  resetImages();
  await setSettings({ preferOriginal: false });
  const { page } = await runJob(THUMB);
  const up = await uploaded(page);
  assert.equal(up.name, `${ID}_p0.jpg`);
  assert.equal(up.size, "5000");
  assert.ok(!state.requests.some((r) => r.url.includes("img-original")), "original should not be probed");
  await page.close();
});

await t("#6 targetLang=fr / sourceLang=auto reflected in URL", async () => {
  resetImages();
  await setSettings({ targetLang: "fr", sourceLang: "auto" });
  const { page } = await runJob(THUMB);
  const u = new URL(page.url());
  assert.equal(u.searchParams.get("tl"), "fr");
  assert.equal(u.searchParams.get("sl"), "auto");
  await page.close();
});

await t("openInBackground=true opens inactive tab", async () => {
  resetImages();
  await setSettings({ openInBackground: true });
  const { res, page } = await runJob(THUMB);
  const active = await sw.evaluate(async (id) => (await chrome.tabs.get(id)).active, res.tabId);
  assert.equal(active, false);
  assert.ok(await uploaded(page), "still uploads in background tab");
  await page.close();
});

await t("original larger than limit -> master used", async () => {
  resetImages();
  state.images[origUrl("png")].headLength = 50 * 1024 * 1024;
  await setSettings({});
  const { page } = await runJob(THUMB);
  assert.equal((await uploaded(page)).name, `${ID}_p0.jpg`);
  assert.ok(!state.requests.some((r) => r.method === "GET" && r.url.includes("img-original")));
  await page.close();
});

await t("unknown URL shape fetched as-is", async () => {
  resetImages();
  const odd = "https://i.pximg.net/some/new/format/abc.png";
  state.images[odd] = { body: fakeImage(1234, "x"), type: "image/png" };
  const { page } = await runJob(odd);
  const up = await uploaded(page);
  assert.equal(up.name, "abc.png");
  assert.equal(up.size, "1234");
  await page.close();
});

await t("drop zone rendered late (2s) is still found", async () => {
  resetImages();
  state.translateMode = "delayed";
  const { page } = await runJob(THUMB);
  assert.equal((await uploaded(page)).via, "drop");
  await page.close();
});

await t("#9a page ignores drop -> Fallback A (file input) succeeds", async () => {
  resetImages();
  state.translateMode = "input";
  const { page } = await runJob(THUMB);
  const up = await uploaded(page);
  assert.equal(up.via, "input");
  assert.equal(up.drops, 1);
  assert.deepEqual(await notes(), []);
  await page.close();
});

await t("#9b nothing works -> error notification", async () => {
  resetImages();
  state.translateMode = "dead";
  const { page } = await runJob(THUMB);
  assert.equal(await uploaded(page), null);
  assert.deepEqual(await notes(), ["Could not insert image into Google Translate"]);
  await page.close();
});

await t("image fetch failure -> notification with HTTP status, no tab", async () => {
  state.images = {};
  for (const u of [masterUrl(0), THUMB]) state.images[u] = { status: 403, body: Buffer.from("x"), type: "text/plain" };
  const pagesBefore = context.pages().length;
  const { res } = await runJob(THUMB, { expectTab: false });
  assert.equal(res.ok, false);
  assert.deepEqual(await notes(), ["Image fetch failed: HTTP 403"]);
  assert.equal(context.pages().length, pagesBefore);
});

await t("#8 manual visit to translate.google.com: no action, no errors", async () => {
  state.translateMode = "drop";
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("https://translate.google.com/?op=images");
  await page.waitForTimeout(2500); // > 5 retries x 300ms
  assert.equal(await uploaded(page), null);
  assert.deepEqual(errors, []);
  await page.close();
});

await t("job cleaned up when tab closed before content script runs", async () => {
  resetImages();
  state.translateMode = "drop";
  await installNotifySpy();
  const res = await sw.evaluate(async (src) => self.__ptxHandleImage(src, undefined), THUMB);
  await sw.evaluate((id) => chrome.tabs.remove(id), res.tabId);
  await new Promise((r) => setTimeout(r, 300));
  const all = await sw.evaluate(() => chrome.storage.session.get(null));
  assert.deepEqual(Object.keys(all).filter((k) => k.startsWith("job:")), []);
});

await t("options page loads defaults and saves changes", async () => {
  const extId = await sw.evaluate(() => chrome.runtime.id);
  await setSettings({});
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extId}/options.html`);
  assert.equal(await page.inputValue("#sourceSelect"), "ja");
  assert.equal(await page.inputValue("#targetSelect"), "en");
  assert.equal(await page.isChecked("#preferOriginal"), true);
  assert.equal(await page.isChecked("#openInBackground"), false);
  await page.selectOption("#targetSelect", "fr");
  await page.waitForSelector("#status.show");
  await page.check("#openInBackground");
  await page.selectOption("#sourceSelect", "__other__");
  await page.fill("#sourceCustom", "eo");
  await page.press("#sourceCustom", "Tab");
  await page.waitForTimeout(200);
  const s = await sw.evaluate(() => chrome.storage.sync.get(null));
  assert.deepEqual(s, { targetLang: "fr", openInBackground: true, sourceLang: "eo" });
  await page.reload();
  assert.equal(await page.inputValue("#sourceSelect"), "__other__");
  assert.equal(await page.inputValue("#sourceCustom"), "eo");
  await page.close();
});

await t("#10 browser restart: DNR rule re-added, menu exists once, still works", async () => {
  await context.close();
  context = await launch();
  sw = await getWorker(context);
  await waitFor(async () => (await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).length === 1, 5000, "rule missing");
  // Menu exists (update succeeds) and creating it again would be a duplicate.
  const menu = await sw.evaluate(() => new Promise((res) => {
    chrome.contextMenus.update("ptx-translate", {}, () => {
      const updErr = chrome.runtime.lastError?.message || null;
      chrome.contextMenus.create({ id: "ptx-translate", title: "x", contexts: ["image"] }, () => {
        res({ updErr, dupErr: chrome.runtime.lastError?.message || null });
      });
    });
  }));
  assert.equal(menu.updErr, null);
  assert.match(menu.dupErr, /duplicate/i);
  const pix = await context.newPage();
  await pix.goto(`https://www.pixiv.net/artworks/${ID}`);
  resetImages();
  state.translateMode = "drop";
  await setSettings({});
  const { page } = await runJob(THUMB);
  assert.equal((await uploaded(page)).name, `${ID}_p0.png`);
});

await context.close();
server.close();
fs.rmSync(userDataDir, { recursive: true, force: true });

const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
