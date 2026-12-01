// Build pipeline: validate → test → copy → zip → verify.
//
//   npm run build                       # full pipeline
//   npm run build -- --skip-tests       # skip unit + e2e tests
//   npm run build -- --copy-to /mnt/c/Users/me/Desktop/ptx   # also copy the unpacked build there
//
// Output:
//   dist/pixiv-translate/                 unpacked build → chrome://extensions → Load unpacked
//   dist/pixiv-translate-<version>.zip    same files, manifest.json at the zip root
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "pixiv-translate");
const DIST = path.join(ROOT, "dist");
const OUT = path.join(DIST, "pixiv-translate");

const args = process.argv.slice(2);
const skipTests = args.includes("--skip-tests");
const copyToIdx = args.indexOf("--copy-to");
const copyTo = copyToIdx >= 0 ? args[copyToIdx + 1] : process.env.PTX_COPY_TO;
if (copyToIdx >= 0 && !copyTo) fail("--copy-to needs a directory");

// Only these get shipped (no tests, no dev files).
const SHIP_EXT = new Set([".js", ".json", ".html", ".css", ".png"]);

function step(msg) { console.log(`\n▶ ${msg}`); }
function fail(msg) { console.error(`\n✗ ${msg}`); process.exit(1); }

// 1. Validate ----------------------------------------------------------------
step("Validate manifest");
let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(SRC, "manifest.json"), "utf8"));
} catch (e) {
  fail(`manifest.json is not valid JSON: ${e.message}`);
}
if (manifest.manifest_version !== 3) fail("manifest_version must be 3");
if (!/^\d+(\.\d+){0,3}$/.test(manifest.version)) fail(`invalid version "${manifest.version}"`);

const referenced = [
  manifest.background?.service_worker,
  manifest.options_page,
  ...Object.values(manifest.icons || {}),
  ...(manifest.content_scripts || []).flatMap((c) => [...(c.js || []), ...(c.css || [])]),
].filter(Boolean);
// Static ES-module imports from shipped JS files (e.g. background.js → pixiv-url.js).
for (const f of fs.readdirSync(SRC).filter((f) => f.endsWith(".js"))) {
  const code = fs.readFileSync(path.join(SRC, f), "utf8");
  for (const m of code.matchAll(/^\s*import\s+(?:[^"']*from\s+)?["'](\.\/[^"']+)["']/gm)) referenced.push(m[1].slice(2));
}
// <script src> in HTML pages.
for (const f of fs.readdirSync(SRC).filter((f) => f.endsWith(".html"))) {
  const html = fs.readFileSync(path.join(SRC, f), "utf8");
  for (const m of html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)) referenced.push(m[1]);
}
const missing = [...new Set(referenced)].filter((f) => !fs.existsSync(path.join(SRC, f)));
if (missing.length) fail(`missing files referenced by the extension: ${missing.join(", ")}`);

// Syntax-check every JS file (ES modules and the classic content scripts).
for (const f of fs.readdirSync(SRC).filter((f) => f.endsWith(".js"))) {
  try {
    execFileSync(process.execPath, ["--check", "--input-type=module"], {
      input: fs.readFileSync(path.join(SRC, f)), stdio: ["pipe", "ignore", "pipe"],
    });
  } catch (e) {
    fail(`syntax error in ${f}:\n${e.stderr}`);
  }
}
console.log(`  ${manifest.name} v${manifest.version}, ${new Set(referenced).size} referenced files OK`);

// 2. Test ----------------------------------------------------------------------
if (skipTests) {
  step("Tests skipped (--skip-tests)");
} else {
  step("Run tests");
  try {
    execFileSync("npm", ["test"], { cwd: ROOT, stdio: "inherit" });
  } catch {
    fail("tests failed; not packaging (use --skip-tests to override)");
  }
}

// 3. Copy ----------------------------------------------------------------------
step("Copy extension files");
fs.rmSync(DIST, { recursive: true, force: true });
const shipped = [];
(function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    if (ent.name.startsWith(".")) continue;
    const s = path.join(from, ent.name);
    const d = path.join(to, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else if (SHIP_EXT.has(path.extname(ent.name))) {
      fs.copyFileSync(s, d);
      shipped.push(path.relative(OUT, d));
    }
  }
})(SRC, OUT);
console.log(`  ${shipped.length} files → ${path.relative(ROOT, OUT)}/`);

// 4. Zip -----------------------------------------------------------------------
step("Create zip");
const zipName = `pixiv-translate-${manifest.version}.zip`;
const zipPath = path.join(DIST, zipName);
try {
  // -X: no extra file attributes, -r: recurse; run inside OUT so manifest.json is at the zip root.
  execFileSync("zip", ["-q", "-X", "-r", zipPath, "."], { cwd: OUT, stdio: "inherit" });
} catch {
  fail("zip failed (is the `zip` command installed? apt install zip)");
}

// 5. Verify ----------------------------------------------------------------------
step("Verify zip");
const listing = execFileSync("unzip", ["-Z1", zipPath], { encoding: "utf8" })
  .split("\n").filter((l) => l && !l.endsWith("/"));
if (!listing.includes("manifest.json")) fail("manifest.json is not at the zip root");
const notInZip = shipped.filter((f) => !listing.includes(f));
if (notInZip.length) fail(`files missing from zip: ${notInZip.join(", ")}`);
const kb = (fs.statSync(zipPath).size / 1024).toFixed(1);
console.log(`  ${listing.length} files, ${kb} KB`);

// 6. Optional copy (e.g. to a Windows folder when building in WSL) ---------------
if (copyTo) {
  step(`Copy unpacked build to ${copyTo}`);
  const dest = path.resolve(copyTo);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(OUT, dest, { recursive: true });
  fs.copyFileSync(zipPath, path.join(path.dirname(dest), zipName));
}

console.log(`
✓ Build complete
  Unpacked: ${copyTo ? path.resolve(copyTo) : OUT}
  Zip:      ${zipPath}

  Load in Chrome: chrome://extensions → enable Developer mode → Load unpacked → pick the Unpacked folder.
  After rebuilding, press the reload ↻ icon on the extension's card.`);
