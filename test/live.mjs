// Live smoke test against the real pixiv CDN and the real translate.google.com.
// Not part of `npm test` (needs network, and Google's UI can change). Run: npm run test:live
// Screenshots are written to test/live-out/.
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { findChrome } from "./chrome-path.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(here, "../pixiv-translate");
const OUT = path.join(here, "live-out");
fs.mkdirSync(OUT, { recursive: true });

const PAGE = Number(process.env.PAGE ?? 1); // manga page index to translate (p1 = 2nd page)
const PREFER_ORIGINAL = process.env.PREFER_ORIGINAL !== "0";

// Pick a current multi-page manga from the public daily ranking.
const rank = await (await fetch("https://www.pixiv.net/ranking.php?format=json&mode=daily&content=manga&p=1", {
  headers: { "user-agent": "Mozilla/5.0" },
})).json();
const work = rank.contents.find((c) => c.illust_page_count > PAGE);
const thumb = work.url.replace("_p0_", `_p${PAGE}_`);
console.log("work:", work.illust_id, work.title, "\nthumb:", thumb);

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ptx-live-"));
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: findChrome(),
  headless: process.env.HEADED !== "1",
  viewport: { width: 1400, height: 900 },
  locale: "en-US",
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--lang=en-US"],
});
const sw = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
await sw.evaluate((p) => chrome.storage.sync.set({ preferOriginal: p }), PREFER_ORIGINAL);
await sw.evaluate(() => {
  self.__notes = [];
  const orig = chrome.notifications.create.bind(chrome.notifications);
  chrome.notifications.create = (o, cb) => { self.__notes.push(o.message); return orig(o, cb); };
});

const pixiv = await context.newPage();
await pixiv.goto(`https://www.pixiv.net/artworks/${work.illust_id}`, { waitUntil: "domcontentloaded" }).catch(() => {});

const pagePromise = context.waitForEvent("page");
const res = await sw.evaluate(async (src) => {
  const [tab] = await chrome.tabs.query({ url: "https://www.pixiv.net/*" });
  return self.__ptxHandleImage(src, tab);
}, thumb);
console.log("handleImage:", res);
if (!res.ok) { console.log("notes:", await sw.evaluate(() => self.__notes)); process.exit(1); }

const page = await pagePromise;
page.on("console", (m) => { if (m.text().includes("[PTX]")) console.log("  [page]", m.text()); });
const t0 = Date.now();
let done = false;
while (Date.now() - t0 < 90000) {
  const left = await sw.evaluate((id) => chrome.storage.session.get(`job:${id}`), res.tabId);
  if (!done && Object.keys(left).length === 0) { done = true; console.log(`job finished after ${Date.now() - t0} ms`); }
  if (done && Date.now() - t0 > Number(process.env.SETTLE_MS ?? 15000)) break;
  await new Promise((r) => setTimeout(r, 500));
}
console.log("tab url:", page.url());
await page.screenshot({ path: path.join(OUT, "translate.png") });
const info = await page.evaluate(() => ({
  fileInputs: [...document.querySelectorAll('input[type="file"]')].map((i) => i.accept),
  blobImgs: document.querySelectorAll('img[src^="blob:"], img[src^="data:"]').length,
  bodyText: document.body.innerText.slice(0, 600),
}));
console.log("page info:", JSON.stringify(info, null, 2));
console.log("notifications:", await sw.evaluate(() => self.__notes));
await context.close();
fs.rmSync(userDataDir, { recursive: true, force: true });
