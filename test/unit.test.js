import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parsePixivImageUrl,
  buildCandidates,
  makeFilename,
  buildTranslateUrl,
  arrayBufferToBase64,
  extFromMime
} from "../pixiv-translate/pixiv-url.js";

const DATE = "2024/05/01/12/34/56";
const THUMB = `https://i.pximg.net/c/250x250_80_a2/img-master/img/${DATE}/123456789_p0_square1200.jpg`;
const MASTER = `https://i.pximg.net/img-master/img/${DATE}/123456789_p0_master1200.jpg`;
const ORIG_PNG = `https://i.pximg.net/img-original/img/${DATE}/123456789_p0.png`;

test("parses thumbnail", () => {
  assert.deepEqual(parsePixivImageUrl(THUMB), {
    date: DATE, illustId: "123456789", page: 0, isOriginal: false, ext: "jpg"
  });
});

test("thumbnail resolves to master + originals (jpg, png, gif)", () => {
  const c = buildCandidates(THUMB);
  assert.equal(c.master, MASTER);
  assert.deepEqual(c.originals, [
    `https://i.pximg.net/img-original/img/${DATE}/123456789_p0.jpg`,
    ORIG_PNG,
    `https://i.pximg.net/img-original/img/${DATE}/123456789_p0.gif`
  ]);
});

test("page index preserved (manga page 3 -> _p2)", () => {
  const c = buildCandidates(`https://i.pximg.net/img-master/img/${DATE}/987_p2_master1200.jpg`);
  assert.equal(c.page, 2);
  assert.match(c.master, /987_p2_master1200\.jpg$/);
  assert.ok(c.originals.every((u) => u.includes("987_p2.")));
});

test("original src tries its own extension first", () => {
  const c = buildCandidates(ORIG_PNG);
  assert.equal(c.originals[0], ORIG_PNG);
  assert.equal(c.master, MASTER);
});

test("custom-thumb and 360x360 thumbs parse", () => {
  assert.ok(buildCandidates(`https://i.pximg.net/c/360x360_70/custom-thumb/img/${DATE}/55_p1_custom1200.jpg`));
  assert.ok(buildCandidates(`https://i.pximg.net/c/360x360_10_webp/img-master/img/${DATE}/55_p0_square1200.jpg`));
});

test("unknown shapes return null (fail open)", () => {
  for (const u of [
    "not a url",
    "https://example.com/img/2024/05/01/12/34/56/1_p0.png",
    `https://i.pximg.net/img-master/img/${DATE}/123_ugoira0_master1200.jpg`,
    "https://i.pximg.net/user-profile/img/2020/01/01/00/00/00/1_abc_170.png",
    "https://i.pximg.net/novel-cover-master/img/x.jpg"
  ]) assert.equal(buildCandidates(u), null, u);
});

test("filenames", () => {
  assert.equal(makeFilename(THUMB, ORIG_PNG, "image/png"), "123456789_p0.png");
  assert.equal(makeFilename(THUMB, MASTER, "image/jpeg"), "123456789_p0.jpg");
  assert.equal(makeFilename("https://i.pximg.net/weird/foo.webp", "https://i.pximg.net/weird/foo.webp", "image/webp"), "foo.webp");
  assert.equal(makeFilename("https://i.pximg.net/weird/foo", "https://i.pximg.net/weird/foo", "image/png"), "foo.png");
  assert.equal(extFromMime("image/jpeg; charset=x"), "jpg");
});

test("translate URL", () => {
  assert.equal(buildTranslateUrl("https://translate.google.com/", "ja", "fr"),
    "https://translate.google.com/?sl=ja&tl=fr&op=images");
  assert.equal(buildTranslateUrl("https://translate.google.com/", "auto", "zh-TW"),
    "https://translate.google.com/?sl=auto&tl=zh-TW&op=images");
});

test("base64 matches Buffer for large input", () => {
  const bytes = new Uint8Array(300_001).map((_, i) => (i * 31) & 255);
  assert.equal(arrayBufferToBase64(bytes.buffer), Buffer.from(bytes).toString("base64"));
});
