// Shared constants. Loaded two ways:
//  - as a classic content script (listed before translate-content.js in manifest.json)
//  - as a side-effect ES module import from background.js / options.js
// Either way it exposes the global `self.PTX_CONFIG`.
self.PTX_CONFIG = {
  TRANSLATE_URL: "https://translate.google.com/",

  // Largest image we will hand to Google. Anything bigger falls back to master1200.
  // Note: chrome.storage.session has a 10 MB quota and the image is stored as base64
  // (+33%), so the effective cap is min(MAX_UPLOAD_BYTES, SESSION_SAFE_BYTES).
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024, // verify real limit
  SESSION_SAFE_BYTES: 7 * 1024 * 1024,

  DROPZONE_TIMEOUT_MS: 10000,
  // Text-phrase matching (strategy 2) is only allowed after this delay, so the
  // more reliable file-input strategy gets a chance once the Images tab renders.
  TEXT_HINT_DELAY_MS: 2500,
  UPLOAD_DETECT_TIMEOUT_MS: 5000,
  GET_JOB_RETRIES: 5,
  GET_JOB_INTERVAL_MS: 300,
  MIN_DROPZONE_WIDTH: 300,

  SELECTORS: {
    fileInput: 'input[type="file"][accept*="image"]',
    uploadedPreview: 'img[src^="blob:"], img[src^="data:"]',
    spinner: '[role="progressbar"]'
  },
  DROP_TEXT_PATTERN: /drag|drop|browse/i,

  DEFAULTS: { sourceLang: "ja", targetLang: "en", preferOriginal: true, openInBackground: false }
};
