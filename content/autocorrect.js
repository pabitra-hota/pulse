/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — Safari-style auto-correct in AI prompt boxes (claude.ai, ChatGPT, Gemini, Grok, DeepSeek, Qwen).
 *
 *  • When you type a space or punctuation, the word you just finished is fixed (typos, misspellings,
 *    missing apostrophes, "i" → "I") and an immediately repeated word is removed ("the the" → "the").
 *  • Press Backspace right after a fix and the original comes back, and is never fixed again.
 *  • Fully offline: a bundled frequency dictionary, loaded the first time you focus a message box.
 *  • Leaves code, URLs, paths, @mentions, ALL-CAPS, camelCase and proper nouns alone. Never sends anything.
 */
(() => {
  "use strict";
  const SP = globalThis.PulseSpell;
  if (!SP || !chrome.runtime?.id) return;

  const TOKEN = Math.random().toString(36).slice(2);
  globalThis.__pulseSpellToken = TOKEN; // a newer injection retires this one
  const alive = () => globalThis.__pulseSpellToken === TOKEN && !!chrome.runtime?.id;

  const SETTINGS = "pulse:settings";
  const LEARNED = "pulse:spell-learned";
  const MAX_LEARNED = 2000;
  const BOUNDARY = new Set([" ", ",", ".", "!", "?", ";", ":", ")"]);
  const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"]);
  const LEAD_PUNCT = /^[(\["'“‘*_~]+/;
  const CODE_EDITORS = ".cm-editor, .cm-content, .CodeMirror, .monaco-editor, pre, code, kbd, samp";

  let enabled = true;
  let speller = null;
  let loading = null;
  let learnedList = [];
  let lastFix = null; // { el, original, fixed, boundary }

  // ───────────────────────── settings + dictionary ─────────────────────────
  chrome.storage.local.get([SETTINGS, LEARNED]).then((r) => {
    enabled = (r[SETTINGS] || {}).autocorrect !== false;
    learnedList = Array.isArray(r[LEARNED]) ? r[LEARNED] : [];
    if (speller) learnedList.forEach((w) => speller.learn(w));
    // Preload while the page is idle so the very first word you type is covered (~1 MB, read from the extension).
    if (enabled) (globalThis.requestIdleCallback || setTimeout)(() => alive() && ensureSpeller(), { timeout: 1500 });
  }).catch(() => {});

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !alive()) return;
    if (changes[SETTINGS]) {
      enabled = (changes[SETTINGS].newValue || {}).autocorrect !== false;
      if (!enabled) lastFix = null;
      else ensureSpeller();
    }
    if (changes[LEARNED]) {
      learnedList = Array.isArray(changes[LEARNED].newValue) ? changes[LEARNED].newValue : [];
      if (speller) {
        speller.forget();
        learnedList.forEach((w) => speller.learn(w));
      }
    }
  });

  function ensureSpeller() {
    if (speller || loading || !enabled) return loading;
    const url = (p) => chrome.runtime.getURL(p);
    loading = Promise.all([
      fetch(url("lib/dict/en-words.txt")).then((r) => r.text()),
      fetch(url("lib/dict/en-typos.json")).then((r) => r.json()),
    ])
      .then(([text, typos]) => {
        speller = SP.createSpeller(SP.parseDict(text), { typos });
        learnedList.forEach((w) => speller.learn(w));
        // the scrambled-letters index takes a moment to build: do it while the page is idle
        if (speller.warm) (globalThis.requestIdleCallback || setTimeout)(() => speller.warm(), { timeout: 3000 });
      })
      .catch((e) => {
        console.debug("[pulse] auto-correct dictionary unavailable", e?.message);
        loading = null;
      });
    return loading;
  }

  // How many fixes Pulse made (shown in Settings). Batched so typing never waits on storage.
  const STATS = "pulse:spell-stats";
  let pending = { fixed: 0, undone: 0 }, statsTimer = 0;
  function countStat(k) {
    pending[k]++;
    clearTimeout(statsTimer);
    statsTimer = setTimeout(async () => {
      const add = pending;
      pending = { fixed: 0, undone: 0 };
      try {
        const cur = (await chrome.storage.local.get(STATS))[STATS] || {};
        await chrome.storage.local.set({ [STATS]: { fixed: (cur.fixed || 0) + add.fixed, undone: (cur.undone || 0) + add.undone } });
      } catch {}
    }, 1500);
  }

  function persistLearned(word) {
    const w = String(word).toLowerCase();
    if (!w || learnedList.includes(w)) return;
    learnedList = [...learnedList, w].slice(-MAX_LEARNED);
    chrome.storage.local.set({ [LEARNED]: learnedList }).catch(() => {});
  }

  // ───────────────────────── editors ─────────────────────────
  function editableOf(t) {
    if (!t || t.nodeType !== 1) return null;
    if (t.tagName === "TEXTAREA") return t.readOnly || t.disabled ? null : t;
    if (!t.isContentEditable) return null;
    if (t.closest(CODE_EDITORS)) return null;
    return t;
  }

  const norm = (s) => s.replace(/\u00a0/g, " ");

  /** Resolve a caret that sits on an element (between children) to the end of the text just before it. */
  function textPoint(node, offset) {
    if (!node) return null;
    if (node.nodeType === 3) return { node, offset };
    let n = node.childNodes[offset - 1];
    while (n && n.nodeType === 1 && n.lastChild && n.tagName !== "BR") n = n.lastChild;
    return n && n.nodeType === 3 ? { node: n, offset: n.data.length } : null;
  }

  /** The caret position as { before: text before caret, node?, offset? } — collapsed selections only. */
  function caretInfo(el) {
    if (el.tagName === "TEXTAREA") {
      if (el.selectionStart !== el.selectionEnd) return null;
      return { before: el.value.slice(0, el.selectionStart), pos: el.selectionStart };
    }
    const sel = el.ownerDocument.getSelection();
    if (!sel || !sel.isCollapsed || !sel.rangeCount) return null;
    const at = textPoint(sel.anchorNode, sel.anchorOffset);
    if (!at || !el.contains(at.node)) return null;
    const { node, offset } = at;
    if (node.parentElement?.closest(CODE_EDITORS)) return null;
    const r = document.createRange();
    r.setStart(el, 0);
    r.setEnd(node, offset);
    return { before: norm(r.toString()), node, offset, local: norm(textBefore(blockOf(node, el), node, offset)) };
  }

  const BLOCK_TAGS = /^(P|DIV|LI|H[1-6]|BLOCKQUOTE|PRE|TD|TH)$/;

  function blockOf(node, el) {
    for (let n = node.parentElement; n && n !== el; n = n.parentElement) if (BLOCK_TAGS.test(n.tagName)) return n;
    return el;
  }

  function textBefore(block, node, offset) {
    let out = "";
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n === node) return out + n.data.slice(0, offset);
      if (n.nodeType === 3) out += n.data;
      else if (n.tagName === "BR" || BLOCK_TAGS.test(n.tagName)) out += "\n";
    }
    return out;
  }

  function typeOver(el, info, original, text) {
    let keep = 0;
    while (keep < original.length && keep < text.length && original[keep] === text[keep]) keep++;
    const expected = info.local.slice(0, info.local.length - original.length) + text;
    try {
      for (let i = keep; i < original.length; i++) document.execCommand("delete", false);
      if (text.length > keep) document.execCommand("insertText", false, text.slice(keep));
    } catch {}
    return caretInfo(el)?.local === expected;
  }

  /** Is the caret inside a fenced code block or an inline `code` span? */
  function inCode(before) {
    if ((before.match(/```/g) || []).length % 2 === 1) return true;
    const line = before.slice(before.lastIndexOf("\n") + 1).replace(/```/g, "");
    return (line.match(/`/g) || []).length % 2 === 1;
  }

  /** Replace [start, end) of the textarea value with text. */
  function replaceInTextarea(el, start, end, text) {
    el.setSelectionRange(start, end);
    let ok = false;
    try {
      ok = text ? document.execCommand("insertText", false, text) : document.execCommand("delete", false);
    } catch {}
    if (!ok) {
      el.setRangeText(text, start, end, "end");
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: text }));
    }
    return el.value.slice(0, start + text.length).endsWith(text);
  }

  function replaceBeforeCaret(el, info, original, text) {
    if (el.tagName !== "TEXTAREA") return typeOver(el, info, original, text);
    const end = info.pos;
    return replaceInTextarea(el, end - original.length, end, text);
  }

  // ───────────────────────── correcting ─────────────────────────
  function tryCorrect(el, boundary) {
    const info = caretInfo(el);
    if (!info) return;
    const before = info.before;
    if (inCode(before)) return;
    const local = el.tagName === "TEXTAREA" ? before : info.local;

    const tokenMatch = local.match(/(\S+)$/);
    if (!tokenMatch) return;
    const token = tokenMatch[1];
    if (/[`@#/\\<>=$%&|{}^+]/.test(token) || /\w\.\w/.test(token) || /:\/\//.test(token)) return;
    const lead = (token.match(LEAD_PUNCT) || [""])[0];
    const word = token.slice(lead.length);
    if (!/^[A-Za-z]+(?:['’][A-Za-z]+)?$/.test(word)) return;

    const wordEnd = local.length;
    const wordStart = wordEnd - word.length;
    const head = before.slice(0, before.length - word.length - lead.length);
    const sentenceStart = /(^|[.!?…]\s+|\n\s*)$/.test(head) || head.trim() === "";
    const prevMatch = !lead && head.match(/(?:^|\s)([A-Za-z]+(?:'[A-Za-z]+)?) $/);
    const prev = prevMatch ? prevMatch[1] : null;

    const fix = speller.correct(word.replace(/’/g, "'"), { prev, sentenceStart });
    if (!fix) return;

    let original = word;
    if (fix.kind === "duplicate") {
      // remove " word" (the space before it, and the word)
      if (local.length < word.length + 1 || local[wordStart - 1] !== " " || lead) return;
      original = local.slice(wordStart - 1, wordEnd);
    }
    if (!replaceBeforeCaret(el, info, original, fix.fixed)) return;

    lastFix = { el, original, fixed: fix.fixed, boundary, word };
    countStat("fixed");
    hint(el, fix.kind === "duplicate" ? `Removed repeated “${word}”` : `${word} → ${fix.fixed}`);
  }

  function tryRevert(el) {
    const f = lastFix;
    lastFix = null;
    if (!f || f.el !== el) return false;
    const info = caretInfo(el);
    if (!info) return false;
    const tail = f.fixed + f.boundary;
    const local = el.tagName === "TEXTAREA" ? info.before : info.local;
    if (!local.endsWith(tail)) return false;
    if (!replaceBeforeCaret(el, info, tail, f.original)) return false;
    const learnKey = f.fixed === "" ? `${f.word.toLowerCase()} ${f.word.toLowerCase()}` : f.word;
    speller?.learn(learnKey);
    persistLearned(learnKey);
    countStat("undone");
    hint(el, f.fixed === "" ? "Kept the repeated word" : `Kept “${f.word}”`);
    return true;
  }

  function onKeyDown(e) {
    if (!alive() || !enabled || !e.isTrusted) return;
    if (MODIFIER_KEYS.has(e.key)) return;
    const el = editableOf(e.target);
    if (!el) {
      lastFix = null;
      return;
    }
    if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) {
      lastFix = null;
      return;
    }
    if (!speller) ensureSpeller();
    if (e.key === "Backspace") {
      if (lastFix && tryRevert(el)) e.preventDefault();
      lastFix = null;
      return;
    }
    lastFix = null;
    if (!BOUNDARY.has(e.key)) return;
    if (!speller) {
      ensureSpeller();
      return;
    }
    try {
      tryCorrect(el, e.key);
    } catch (err) {
      console.debug("[pulse] auto-correct skipped", err?.message);
    }
  }

  // ───────────────────────── hint chip ─────────────────────────
  let chip = null, chipText = null, chipTimer = 0;
  function hint(el, msg) {
    if (!chip) {
      chip = document.createElement("div");
      chip.setAttribute("data-pulse-autocorrect", "");
      const sh = chip.attachShadow({ mode: "closed" });
      sh.innerHTML = `<style>
        :host{all:initial}
        div{position:fixed;z-index:2147483646;pointer-events:none;padding:4px 9px;border-radius:9px;white-space:nowrap;
          background:rgba(18,20,28,.94);color:#e9ebf2;font:12px/1.35 ui-sans-serif,system-ui,sans-serif;
          box-shadow:0 6px 22px rgba(0,0,0,.3);border:1px solid rgba(255,255,255,.08);opacity:0;transform:translateY(4px);
          transition:opacity .15s ease,transform .15s ease}
        div.on{opacity:1;transform:none}
        b{color:#9fb3ff;font-weight:600;margin-left:8px}
        @media (prefers-reduced-motion: reduce){div{transition:none}}
      </style><div role="status" aria-live="polite"><span></span><b></b></div>`;
      chipText = sh.querySelector("div");
      document.documentElement.appendChild(chip);
    }
    if (!chip.isConnected) document.documentElement.appendChild(chip);
    chipText.querySelector("span").textContent = msg;
    chipText.querySelector("b").textContent = lastFix ? "⌫ undo" : "";
    let rect = null;
    if (el.tagName !== "TEXTAREA") {
      const sel = document.getSelection();
      if (sel?.rangeCount) rect = [...sel.getRangeAt(0).getClientRects()].pop() || null;
    }
    const box = el.getBoundingClientRect();
    const x = rect ? rect.left : box.left + 12;
    const y = rect ? rect.top : box.top;
    chipText.style.left = `${Math.max(8, Math.min(x - 8, innerWidth - 240))}px`;
    chipText.style.top = `${Math.max(8, y - 34)}px`;
    chipText.classList.add("on");
    clearTimeout(chipTimer);
    chipTimer = setTimeout(() => chipText?.classList.remove("on"), 1800);
  }

  // ───────────────────────── wiring ─────────────────────────
  window.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("focusin", (e) => {
    if (alive() && enabled && editableOf(e.target)) ensureSpeller();
  }, true);
  document.addEventListener("mousedown", () => (lastFix = null), true);
  document.addEventListener("focusout", () => (lastFix = null), true);
  // A message box that already has focus when Pulse loads
  if (editableOf(document.activeElement)) ensureSpeller();
})();
