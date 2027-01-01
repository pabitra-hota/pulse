/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — writing into chat composers (claude.ai, ChatGPT, Gemini, Grok, DeepSeek, Qwen).
 * Finds the message box, inserts text the way the site's editor expects, and
 * attaches a file through the site's own file input (or a synthetic drop).
 */
(function (root) {
  "use strict";

  const SITES = {
    claude: {
      match: /(^|\.)claude\.ai$/,
      home: "https://claude.ai/new",
      blank: (p) => /^\/new\/?$/.test(p) || /^\/project\/[^/]+\/?$/.test(p),
      composer: ['div[contenteditable="true"].ProseMirror', 'fieldset div[contenteditable="true"]', 'div[contenteditable="true"]', "textarea"],
    },
    chatgpt: {
      match: /(^|\.)(chatgpt\.com|chat\.openai\.com)$/,
      home: "https://chatgpt.com/",
      blank: (p) => p === "/" || /^\/g\/[^/]+\/?$/.test(p) || /^\/\?/.test(p),
      composer: ["#prompt-textarea", 'div[contenteditable="true"][id*="prompt"]', 'textarea[data-testid*="prompt"]', 'div[contenteditable="true"]', "textarea"],
    },
    gemini: {
      match: /(^|\.)gemini\.google\.com$/,
      home: "https://gemini.google.com/app",
      blank: (p) => /^\/app\/?$/.test(p) || /^\/u\/\d+\/app\/?$/.test(p),
      composer: ['rich-textarea div.ql-editor[contenteditable="true"]', 'div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"]', "textarea"],
    },
    grok: {
      match: /(^|\.)grok\.com$/,
      home: "https://grok.com/",
      blank: (p) => p === "/" || /^\/chat\/?$/.test(p),
      composer: ['textarea[aria-label*="Ask"]', 'textarea[placeholder*="Ask"]', 'div[contenteditable="true"].ProseMirror', "textarea", 'div[contenteditable="true"]'],
    },
    deepseek: {
      match: /(^|\.)chat\.deepseek\.com$/,
      home: "https://chat.deepseek.com/",
      blank: (p) => p === "/" || /^\/a\/chat\/?$/.test(p),
      composer: ["textarea#chat-input", 'textarea[placeholder*="DeepSeek"]', "textarea", 'div[contenteditable="true"]'],
    },
    qwen: {
      match: /(^|\.)chat\.qwen\.ai$/,
      home: "https://chat.qwen.ai/",
      blank: (p) => p === "/" || /^\/c\/new\/?$/.test(p),
      composer: ["textarea#chat-input", 'textarea[placeholder*="Qwen"]', 'textarea[placeholder*="help"]', "textarea", 'div[contenteditable="true"]'],
    },
  };

  function siteFor(host) {
    for (const [id, s] of Object.entries(SITES)) if (s.match.test(host)) return id;
    return null;
  }

  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  }

  function findComposer(site) {
    for (const sel of SITES[site]?.composer || []) {
      for (const el of document.querySelectorAll(sel)) if (visible(el)) return el;
    }
    return null;
  }

  async function waitFor(fn, timeoutMs = 15000, every = 200) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, every));
    }
    return null;
  }

  function composerText(el) {
    if (!el) return "";
    return (el.tagName === "TEXTAREA" ? el.value : el.innerText || "").trim();
  }

  /** Insert text. Tries a synthetic paste (editors handle it natively), then execCommand, then a raw set. */
  function insertText(el, text) {
    el.focus();
    if (el.tagName === "TEXTAREA") {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(el, (el.value ? el.value + "\n\n" : "") + text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      if (ev.defaultPrevented) return true;
    } catch {}
    try {
      if (document.execCommand("insertText", false, text)) return true;
    } catch {}
    el.textContent = text;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return true;
  }

  /** Attach a file through the page's own uploader; returns how it was attached or null. */
  function attachFile(file, near) {
    const inputs = [...document.querySelectorAll('input[type="file"]')];
    const accepts = (fi) => !fi.accept || /(^|,)\s*(\*|text\/|\.md|\.txt|text\/markdown|text\/plain)/i.test(fi.accept);
    for (const fi of inputs.filter(accepts)) {
      try {
        const dt = new DataTransfer();
        dt.items.add(file);
        fi.files = dt.files;
        fi.dispatchEvent(new Event("input", { bubbles: true }));
        fi.dispatchEvent(new Event("change", { bubbles: true }));
        return "input";
      } catch {}
    }
    const target = near || document.body;
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      for (const type of ["dragenter", "dragover", "drop"]) {
        target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      }
      return "drop";
    } catch {}
    return null;
  }

  function downloadText(name, text, type = "text/markdown") {
    const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  /** Small self-contained toast for pages where the Pulse overlay isn't mounted. */
  function toast(msg, ms = 6000) {
    const host = document.createElement("div");
    const sh = host.attachShadow({ mode: "closed" });
    sh.innerHTML = `<style>div{position:fixed;left:50%;top:20px;transform:translateX(-50%);z-index:2147483646;max-width:440px;padding:10px 14px;border-radius:12px;
      background:rgba(18,20,28,.96);color:#e9ebf2;font:12.5px/1.4 ui-sans-serif,system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.08)}</style><div></div>`;
    sh.querySelector("div").textContent = msg;
    document.documentElement.appendChild(host);
    setTimeout(() => host.remove(), ms);
  }

  /** "compacted to ≈2.1k tokens (63% smaller)" — only when compaction actually saved something. */
  function savings(f) {
    if (!f || !f.tokens || !f.fullTokens || f.mode === "selection") return "";
    const k = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
    const pct = Math.round((1 - f.tokens / f.fullTokens) * 100);
    return pct >= 10 ? `compacted to ≈${k(f.tokens)} tokens (${pct}% smaller)` : `≈${k(f.tokens)} tokens`;
  }

  /**
   * Deliver a pending fork into the current page's composer.
   * pending = { text, fileText, filename, title }
   */
  async function deliver(site, pending) {
    const el = await waitFor(() => findComposer(site));
    if (!el) {
      try {
        await navigator.clipboard.writeText(pending.text);
      } catch {}
      if (pending.fileText) downloadText(pending.filename, pending.fileText);
      toast("Pulse couldn't find the message box — the fork is on your clipboard" + (pending.fileText ? " and the transcript was downloaded." : "."));
      return { ok: false };
    }
    await new Promise((r) => setTimeout(r, 350)); // let the editor finish mounting
    insertText(el, pending.text);

    let attached = null;
    if (pending.fileText) {
      const file = new File([pending.fileText], pending.filename || "transcript.md", { type: "text/markdown" });
      attached = attachFile(file, el.closest("form, fieldset") || el.parentElement);
      if (!attached) downloadText(file.name, pending.fileText);
    }
    const saved = savings(pending);
    toast(
      (pending.fileText
        ? attached
          ? "Fork ready, full transcript attached. Add your question, then send."
          : "Fork ready. The full transcript was downloaded: drag it into the chat, then send."
        : "Fork ready. Add your question, then send.") + (saved ? ` (${saved}.)` : ""),
      7000
    );
    return { ok: true, attached };
  }

  const api = { SITES, siteFor, findComposer, composerText, insertText, attachFile, downloadText, deliver, waitFor, toast, savings };
  root.PulseComposer = api;
})(globalThis);
