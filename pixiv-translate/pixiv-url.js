// Pure helpers for Pixiv image URLs (no chrome.* APIs, so they can be unit-tested in Node).

const PXIMG_HOST = "i.pximg.net";
const DATE_ID_PAGE = /\/img\/(\d{4}\/\d{2}\/\d{2}\/\d{2}\/\d{2}\/\d{2})\/(\d+)_p(\d+)(?:_[a-z0-9]+)?\.(jpe?g|png|gif)$/i;
const ORIGINAL_EXTS = ["jpg", "png", "gif"];

/**
 * Parse a Pixiv image URL (thumbnail, master, custom-thumb or original).
 * Returns null for anything unrecognised; callers must then use the URL as-is.
 */
export function parsePixivImageUrl(srcUrl) {
  let u;
  try {
    u = new URL(srcUrl);
  } catch {
    return null;
  }
  if (u.hostname !== PXIMG_HOST) return null;
  const m = u.pathname.match(DATE_ID_PAGE);
  if (!m) return null;
  const [, date, illustId, page, ext] = m;
  const isOriginal = u.pathname.includes("/img-original/");
  return { date, illustId, page: Number(page), isOriginal, ext: ext.toLowerCase() };
}

/**
 * Candidate URLs for the given src.
 * { master, originals: [...] } or null when the URL shape is unknown.
 */
export function buildCandidates(srcUrl) {
  const p = parsePixivImageUrl(srcUrl);
  if (!p) return null;
  const base = `https://${PXIMG_HOST}`;
  const stem = `${p.date}/${p.illustId}_p${p.page}`;
  const master = `${base}/img-master/img/${stem}_master1200.jpg`;

  let exts = ORIGINAL_EXTS;
  if (p.isOriginal) {
    const known = p.ext === "jpeg" ? "jpg" : p.ext;
    exts = [known, ...ORIGINAL_EXTS.filter((e) => e !== known)];
  }
  const originals = exts.map((e) => `${base}/img-original/img/${stem}.${e}`);
  return { ...p, master, originals, filenameBase: `${p.illustId}_p${p.page}` };
}

const MIME_BY_EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp" };

export function extFromUrl(url) {
  try {
    const m = new URL(url).pathname.match(/\.([a-z0-9]+)$/i);
    return m ? m[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

export function mimeFromExt(ext) {
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

export function extFromMime(mime) {
  const t = (mime || "").split(";")[0].trim().toLowerCase();
  const found = Object.entries(MIME_BY_EXT).find(([, v]) => v === t);
  return found ? (found[0] === "jpeg" ? "jpg" : found[0]) : null;
}

/** Filename for the File handed to Google, e.g. "123456789_p0.png". */
export function makeFilename(srcUrl, finalUrl, mimeType) {
  const parsed = parsePixivImageUrl(srcUrl);
  const ext = extFromUrl(finalUrl) || extFromMime(mimeType) || "jpg";
  if (parsed) return `${parsed.illustId}_p${parsed.page}.${ext}`;
  let name = "image";
  try {
    const last = new URL(finalUrl).pathname.split("/").pop();
    if (last) name = last.replace(/\.[a-z0-9]+$/i, "");
  } catch { /* keep default */ }
  return `${name}.${ext}`;
}

export function buildTranslateUrl(baseUrl, sourceLang, targetLang) {
  const u = new URL(baseUrl);
  u.searchParams.set("sl", sourceLang || "auto");
  u.searchParams.set("tl", targetLang || "en");
  u.searchParams.set("op", "images");
  return u.toString();
}

/** ArrayBuffer -> base64 without blowing the call stack on large images. */
export function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
