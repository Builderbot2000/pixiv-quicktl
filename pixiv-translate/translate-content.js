// Runs on translate.google.com. Does nothing unless the background has a job for this tab.
// Depends on config.js (loaded first, exposes self.PTX_CONFIG).
(() => {
  if (self.__ptxContentLoaded) return; // guard against double injection
  self.__ptxContentLoaded = true;

  const CFG = self.PTX_CONFIG;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let dropStarted = false; // once per job, per page

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          void chrome.runtime.lastError; // e.g. SW asleep / context invalidated
          resolve(resp === undefined ? null : resp);
        });
      } catch {
        resolve(null);
      }
    });
  }

  async function getJob() {
    for (let i = 0; i < CFG.GET_JOB_RETRIES; i++) {
      const job = await send({ type: "GET_JOB" });
      if (job && job.dataUrl) return job;
      if (i < CFG.GET_JOB_RETRIES - 1) await sleep(CFG.GET_JOB_INTERVAL_MS);
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Drop zone discovery
  // -------------------------------------------------------------------------

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  }

  function wideAncestor(el) {
    for (let cur = el; cur && cur !== document.documentElement; cur = cur.parentElement) {
      if (isVisible(cur) && cur.getBoundingClientRect().width > CFG.MIN_DROPZONE_WIDTH) return cur;
    }
    return null;
  }

  function findFileInput() {
    // Prefer an input whose ancestor area is visible (the Images panel may keep hidden copies).
    const inputs = [...document.querySelectorAll(CFG.SELECTORS.fileInput)];
    return inputs.find((i) => wideAncestor(i)) || inputs[0] || null;
  }

  const strategies = {
    fileInput() {
      const input = findFileInput();
      return input ? wideAncestor(input) : null;
    },
    textHint() {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!CFG.DROP_TEXT_PATTERN.test(n.textContent)) continue;
        const el = n.parentElement;
        if (!el || el.closest("script,style,noscript") || !isVisible(el)) continue;
        const target = wideAncestor(el);
        if (target) return target;
      }
      return null;
    },
    centerPoint() {
      return document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    }
  };

  function waitForDropZone() {
    return new Promise((resolve) => {
      const start = Date.now();
      let done = false;
      let observer = null;
      let timer = null;

      const finish = (target, strategy) => {
        if (done) return;
        done = true;
        if (observer) observer.disconnect();
        clearInterval(timer);
        console.debug("[PTX] dropzone via", strategy, target);
        resolve({ target, strategy });
      };

      const check = () => {
        if (done) return;
        const elapsed = Date.now() - start;
        const a = strategies.fileInput();
        if (a) return finish(a, "fileInput");
        if (elapsed >= CFG.TEXT_HINT_DELAY_MS) {
          const b = strategies.textHint();
          if (b) return finish(b, "textHint");
        }
        if (elapsed >= CFG.DROPZONE_TIMEOUT_MS) {
          const c = strategies.centerPoint();
          finish(c, c ? "centerPoint" : "none");
        }
      };

      observer = new MutationObserver(check);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
      timer = setInterval(check, 250);
      check();
    });
  }

  // -------------------------------------------------------------------------
  // Upload detection
  // -------------------------------------------------------------------------

  function snapshot() {
    return {
      previews: new Set(document.querySelectorAll(CFG.SELECTORS.uploadedPreview)),
      spinners: new Set(document.querySelectorAll(CFG.SELECTORS.spinner))
    };
  }

  function waitForUpload(target, before) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok, why) => {
        if (done) return;
        done = true;
        observer.disconnect();
        clearInterval(timer);
        clearTimeout(timeout);
        if (ok) console.debug("[PTX] upload detected:", why);
        resolve(ok);
      };
      const check = () => {
        for (const img of document.querySelectorAll(CFG.SELECTORS.uploadedPreview)) {
          if (!before.previews.has(img)) return finish(true, "new preview image");
        }
        for (const sp of document.querySelectorAll(CFG.SELECTORS.spinner)) {
          if (!before.spinners.has(sp) && isVisible(sp)) return finish(true, "spinner");
        }
        if (target && !isVisible(target)) return finish(true, "dropzone removed/hidden");
      };
      const observer = new MutationObserver(check);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
      const timer = setInterval(check, 200);
      const timeout = setTimeout(() => finish(false), CFG.UPLOAD_DETECT_TIMEOUT_MS);
      check();
    });
  }

  // -------------------------------------------------------------------------
  // Drop simulation
  // -------------------------------------------------------------------------

  function dataUrlToFile(job) {
    // Decode manually rather than fetch(dataUrl): avoids depending on the page's CSP.
    const b64 = job.dataUrl.slice(job.dataUrl.indexOf(",") + 1);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], job.filename, { type: job.mimeType, lastModified: Date.now() });
  }

  async function simulateDrop(target, dt) {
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
  }

  async function run() {
    const job = await getJob();
    if (!job || dropStarted) return;
    dropStarted = true;

    try {
      const file = dataUrlToFile(job);
      const dt = new DataTransfer();
      dt.items.add(file);

      const { target, strategy } = await waitForDropZone();
      let ok = false;

      if (target) {
        const before = snapshot();
        await simulateDrop(target, dt);
        ok = await waitForUpload(target, before);
      } else {
        console.debug("[PTX] no drop target found (strategy:", strategy + ")");
      }

      if (!ok) {
        // Fallback A: set the file input directly.
        const input = findFileInput();
        if (input) {
          console.debug("[PTX] drop not detected, trying file input fallback");
          const before = snapshot();
          input.files = dt.files;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
          ok = await waitForUpload(null, before);
        }
      }

      await send(ok
        ? { type: "JOB_DONE", ok: true }
        : { type: "JOB_DONE", ok: false, error: "Could not insert image into Google Translate" });
    } catch (e) {
      console.error("[PTX]", e);
      await send({ type: "JOB_DONE", ok: false, error: `Could not insert image: ${e.message}` });
    }
  }

  run();
})();
