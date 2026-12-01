import "./config.js";

const DEFAULTS = self.PTX_CONFIG.DEFAULTS;
const OTHER = "__other__";

const LANGS = [
  ["ja", "Japanese"], ["en", "English"], ["zh-CN", "Chinese (Simplified)"], ["zh-TW", "Chinese (Traditional)"],
  ["ko", "Korean"], ["fr", "French"], ["de", "German"], ["es", "Spanish"], ["pt", "Portuguese"],
  ["it", "Italian"], ["ru", "Russian"], ["id", "Indonesian"], ["th", "Thai"], ["vi", "Vietnamese"],
  ["pl", "Polish"], ["uk", "Ukrainian"], ["ar", "Arabic"], ["tr", "Turkish"]
];

const $ = (id) => document.getElementById(id);
const status = $("status");
let statusTimer;

function showStatus(text, isError = false) {
  status.textContent = text;
  status.classList.toggle("error", isError);
  status.classList.add("show");
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => status.classList.remove("show"), 1500);
}

function fillSelect(select, includeAuto) {
  const opts = includeAuto ? [["auto", "Detect language"], ...LANGS] : LANGS;
  for (const [code, name] of [...opts, [OTHER, "Other…"]]) {
    select.add(new Option(code === OTHER ? name : `${name} (${code})`, code));
  }
}

function setLang(select, custom, value) {
  if ([...select.options].some((o) => o.value === value && value !== OTHER)) {
    select.value = value;
    custom.hidden = true;
  } else {
    select.value = OTHER;
    custom.hidden = false;
    custom.value = value;
  }
}

function langValue(select, custom) {
  return select.value === OTHER ? custom.value.trim() : select.value;
}

async function save(patch) {
  try {
    await chrome.storage.sync.set(patch);
    showStatus("Saved");
  } catch (e) {
    showStatus(`Error: ${e.message}`, true);
  }
}

function wireLang(select, custom, key) {
  select.addEventListener("change", () => {
    custom.hidden = select.value !== OTHER;
    if (select.value === OTHER) {
      custom.focus();
      if (custom.value.trim()) save({ [key]: custom.value.trim() });
    } else {
      save({ [key]: select.value });
    }
  });
  custom.addEventListener("change", () => {
    const v = langValue(select, custom);
    if (v) save({ [key]: v });
    else showStatus("Enter a language code", true);
  });
}

async function init() {
  fillSelect($("sourceSelect"), true);
  fillSelect($("targetSelect"), false);
  const s = await chrome.storage.sync.get(DEFAULTS);
  setLang($("sourceSelect"), $("sourceCustom"), s.sourceLang);
  setLang($("targetSelect"), $("targetCustom"), s.targetLang);
  $("preferOriginal").checked = s.preferOriginal;
  $("openInBackground").checked = s.openInBackground;

  wireLang($("sourceSelect"), $("sourceCustom"), "sourceLang");
  wireLang($("targetSelect"), $("targetCustom"), "targetLang");
  for (const key of ["preferOriginal", "openInBackground"]) {
    $(key).addEventListener("change", (e) => save({ [key]: e.target.checked }));
  }
}

init();
