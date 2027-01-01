/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — "continue elsewhere" on ChatGPT, Gemini, Grok, DeepSeek and Qwen.
 *
 *  • Receiver: pastes a pending fork into a blank chat on this site (claimed exactly once,
 *    only if it was created in the last 3 minutes and addressed to this site).
 *  • Source: a small tab on the right edge carries the open chat to any other AI, or exports
 *    it to Markdown. Highlight text first to carry just that excerpt.
 *  • Limit watch: when the site says you've hit a message/usage limit, Pulse offers to move
 *    the chat right away.
 * Reads the chat only when you click; nothing leaves the browser except into the AI you pick.
 */
(() => {
  "use strict";
  const C = globalThis.PulseComposer;
  const R = globalThis.PulseReaders;
  const T = globalThis.PulseTranscript;
  const site = C?.siteFor(location.hostname);
  if (!site || site === "claude" || !R || !T) return;

  const TOKEN = Math.random().toString(36).slice(2);
  globalThis.__pulseHopToken = TOKEN; // a newer injection retires this one
  const alive = () => globalThis.__pulseHopToken === TOKEN && !!chrome.runtime?.id;

  const KEY = "pulse:handoff";
  const SETTINGS = "pulse:settings";
  const FRESH_MS = 3 * 60e3;
  const NAMES = T.AI_NAMES;
  const DESTS = [
    { id: "claude", color: "#d97757", ic: "C" },
    { id: "chatgpt", color: "#10a37f", ic: "G" },
    { id: "gemini", color: "#4f7df3", ic: "✦" },
    { id: "grok", color: "#2b2f3a", ic: "X" },
    { id: "deepseek", color: "#4d6bfe", ic: "D" },
    { id: "qwen", color: "#615ced", ic: "Q" },
  ].filter((d) => d.id !== site);
  const HOME = { ...Object.fromEntries(Object.entries(C.SITES).map(([k, v]) => [k, v.home])), claude: "https://claude.ai/new" };

  const send = (msg) => new Promise((res) => {
    try {
      chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? null : r));
    } catch {
      res(null);
    }
  });

  // ───────────────────────── receiver ─────────────────────────
  let delivered = false;
  async function tryDeliver() {
    if (delivered || !alive()) return;
    if (!C.SITES[site].blank(location.pathname)) return;
    const r = await chrome.storage.local.get(KEY);
    const p = r[KEY];
    if (!p || p.dest !== site || Date.now() - p.at > FRESH_MS) return;
    delivered = true;
    await chrome.storage.local.remove(KEY); // claim it before pasting: exactly-once
    await C.deliver(site, p);
  }

  // ───────────────────────── source: read + fork ─────────────────────────
  let busy = false;
  let selection = "";

  async function buildChat() {
    return R.readChat(site);
  }
  const libraryId = () => `${site}:${R.chatIdOf(site, location.pathname) || location.pathname}`;

  function saveToLibrary(chat, md) {
    send({ type: "pulse:library-add", entry: { convId: libraryId(chat), title: chat.title || `${NAMES[site]} chat`, markdown: md, at: Date.now(), source: site } });
  }

  async function fork(dest) {
    if (busy) return { ok: false, error: "Already working on it." };
    busy = true;
    draw();
    try {
      const chat = await buildChat();
      const draft = C.composerText(C.findComposer(site));
      const f = T.toFork(chat, { selection, dest, draft });
      saveToLibrary(chat, T.toMarkdown(chat, { url: location.href }));
      try {
        await navigator.clipboard.writeText(f.text); // safety net if the paste is blocked
      } catch {}
      await chrome.storage.local.set({ [KEY]: { dest, text: f.text, fileText: f.fileText, filename: f.filename, title: f.title, mode: f.mode, tokens: f.tokens, fullTokens: f.fullTokens, compacted: f.compacted, from: site, at: Date.now() } });
      const r = await send({ type: "pulse:open-url", url: HOME[dest] });
      if (!r?.ok) throw new Error("Pulse couldn't open a new tab. The briefing is on your clipboard.");
      C.toast(`${f.mode === "selection" ? "Excerpt" : `${f.turns} turns`} carried to ${NAMES[dest]}${C.savings(f) ? ` · ${C.savings(f)}` : ""}${f.fileText ? ", with the full transcript attached" : ""}.`, 5000);
      close();
      return { ok: true };
    } catch (e) {
      C.toast(e.message || "That didn't work.", 7000);
      return { ok: false, error: e.message };
    } finally {
      busy = false;
      selection = "";
      draw();
    }
  }

  async function exportMd() {
    if (busy) return { ok: false, error: "Already working on it." };
    busy = true;
    draw();
    try {
      const chat = await buildChat();
      const md = T.toMarkdown(chat, { url: location.href });
      saveToLibrary(chat, md);
      C.downloadText(`${T.safeFilename(chat.title || `${NAMES[site]} chat`)}.md`, md);
      C.toast("Exported to Markdown and saved in the Pulse library.");
      close();
      return { ok: true };
    } catch (e) {
      C.toast(e.message || "That didn't work.", 7000);
      return { ok: false, error: e.message };
    } finally {
      busy = false;
      draw();
    }
  }

  // ───────────────────────── UI ─────────────────────────
  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .t { --bg: rgba(20,22,30,.95); --bg2: rgba(255,255,255,.07); --line: rgba(255,255,255,.1); --text: #e9ebf2; --muted: #8b91a5;
       --accent: #5b8cff; --warn: #ffb547; --shadow: 0 12px 36px rgba(0,0,0,.35);
       font: 12.5px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--text); -webkit-font-smoothing: antialiased; }
  .t.light { --bg: rgba(255,255,255,.98); --bg2: rgba(20,24,40,.05); --line: rgba(20,24,40,.12); --text: #1b1f2b; --muted: #687085;
       --accent: #3461f5; --warn: #b86e00; --shadow: 0 12px 36px rgba(20,24,40,.16); }
  button { all: unset; box-sizing: border-box; cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 8px; }
  .wrap { position: fixed; right: 0; top: 50%; margin-top: -17px; z-index: 2147483000; display: flex; align-items: center; gap: 8px; user-select: none; }
  .wrap.hidden { display: none; }
  .tab { display: flex; align-items: center; gap: 6px; height: 34px; padding: 0 9px 0 10px; border-radius: 10px 0 0 10px; background: var(--bg);
         border: 1px solid var(--line); border-right: 0; box-shadow: var(--shadow); color: var(--text); transition: padding .15s ease; }
  .tab svg { width: 16px; height: 16px; flex: none; color: var(--accent); }
  .tab .lbl { max-width: 0; overflow: hidden; white-space: nowrap; font-weight: 600; transition: max-width .2s ease; }
  .tab:hover .lbl, .tab:focus-visible .lbl, .wrap.open .tab .lbl { max-width: 160px; }
  .wrap.alert .tab { border-color: var(--warn); }
  .wrap.alert .tab svg { color: var(--warn); }
  .menu { position: absolute; right: 8px; top: calc(100% + 8px); width: 252px; padding: 10px; border-radius: 14px; background: var(--bg);
          border: 1px solid var(--line); box-shadow: var(--shadow); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); }
  .hd { font-weight: 650; margin: 2px 4px 2px; }
  .sub { color: var(--muted); font-size: 11.5px; margin: 0 4px 8px; }
  .mi { display: flex; align-items: center; gap: 10px; width: 100%; padding: 7px 6px; border-radius: 9px; }
  .mi:hover { background: var(--bg2); }
  .mi[disabled] { opacity: .5; pointer-events: none; }
  .ic { width: 24px; height: 24px; border-radius: 7px; display: grid; place-items: center; color: #fff; font-weight: 700; font-size: 12px; flex: none; }
  .sep { height: 1px; background: var(--line); margin: 6px 2px; }
  .alert-card { position: fixed; right: 16px; bottom: 110px; z-index: 2147483000; width: 300px; padding: 12px; border-radius: 14px; background: var(--bg);
          border: 1px solid var(--warn); box-shadow: var(--shadow); }
  .alert-card .row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; padding: 5px 9px 5px 5px; border-radius: 9px; background: var(--bg2); font-weight: 600; }
  .chip .ic { width: 20px; height: 20px; border-radius: 6px; font-size: 11px; }
  .chip:hover { outline: 1px solid var(--line); }
  .x { position: absolute; top: 8px; right: 10px; color: var(--muted); font-size: 14px; padding: 2px 4px; }
  `;
  const LOGO = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12.5h4l2.2-5.5 4.4 11 2.6-5.5h5.8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  let host = null;
  let wrap = null;
  let open = false;
  let limitHit = false;
  let alertDismissed = false;
  let enabled = true;
  let lastHtml = "";

  function pageIsLight() {
    const bg = getComputedStyle(document.body || document.documentElement).backgroundColor;
    const m = bg.match(/\d+(\.\d+)?/g);
    if (!m || (m.length === 4 && +m[3] === 0)) return !matchMedia("(prefers-color-scheme: dark)").matches;
    const [r, g, b] = m.map(Number);
    return 0.299 * r + 0.587 * g + 0.114 * b > 150;
  }

  /** A site dialog/modal is open (settings, share, …): stay out of its way. */
  function dialogOpen() {
    for (const el of document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) {
      if (host && host.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 200 && r.height > 150) return true;
    }
    return false;
  }

  const hasChat = () => !C.SITES[site].blank(location.pathname) && (R.chatIdOf(site, location.pathname) || R.domMessages(site).length > 0);
  const chip = (d) => `<button class="chip" data-fork="${d.id}" ${busy ? "disabled" : ""}><span class="ic" style="background:${d.color}">${d.ic}</span>${NAMES[d.id]}</button>`;

  function html() {
    const sel = T.isMeaningfulSelection(selection);
    const menu = open
      ? `<div class="menu" role="menu" aria-label="Continue this chat">
          <div class="hd">${sel ? "Continue the highlighted part in…" : "Continue this chat in…"}</div>
          <div class="sub">${busy ? "Reading the chat…" : sel ? `${selection.trim().length} characters selected` : "Goal, latest state, recent turns and the full transcript as a file. Nothing is sent for you."}</div>
          ${DESTS.map((d) => `<button class="mi" role="menuitem" data-fork="${d.id}" ${busy ? "disabled" : ""}><span class="ic" style="background:${d.color}">${d.ic}</span><span>${NAMES[d.id]}</span></button>`).join("")}
          <div class="sep"></div>
          <button class="mi" role="menuitem" data-act="export" ${busy ? "disabled" : ""}><span class="ic" style="background:#6b7280">↓</span><span>Export as Markdown</span></button>
        </div>`
      : "";
    const alert = limitHit && !alertDismissed
      ? `<div class="alert-card" role="alert">
          <button class="x" data-act="dismiss" aria-label="Dismiss">✕</button>
          <div class="hd">Out of messages on ${NAMES[site]}?</div>
          <div class="sub" style="margin-bottom:0">Pulse can carry this chat to another AI so you can keep going.</div>
          <div class="row">${DESTS.map(chip).join("")}</div>
        </div>`
      : "";
    return `${alert}<button class="tab" data-act="toggle" aria-expanded="${open}" aria-label="Continue this chat in another AI" title="Pulse · continue in another AI">${LOGO}<span class="lbl">Continue elsewhere</span></button>${menu}`;
  }

  function mount() {
    if (host) return;
    host = document.createElement("div");
    host.id = "pulse-hop-host";
    const sh = host.attachShadow({ mode: "closed" });
    sh.innerHTML = `<style>${CSS}</style><div class="wrap t"></div>`;
    wrap = sh.querySelector(".wrap");
    // Capture the page selection before the click clears it.
    wrap.addEventListener("pointerdown", () => {
      if (!open) selection = String(getSelection() || "");
    }, true);
    wrap.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b || b.disabled) return;
      if (b.dataset.fork) return void fork(b.dataset.fork);
      const act = b.dataset.act;
      if (act === "toggle") {
        open = !open;
        if (!open) selection = "";
        draw();
      } else if (act === "export") exportMd();
      else if (act === "dismiss") {
        alertDismissed = true;
        draw();
      }
    });
    document.addEventListener("pointerdown", (e) => {
      if (open && !e.composedPath().includes(host)) close();
    }, true);
    document.addEventListener("keydown", (e) => {
      if (open && e.key === "Escape") close();
    });
  }

  function close() {
    if (!open) return;
    open = false;
    selection = "";
    draw();
  }

  function draw() {
    if (!alive()) return teardown();
    const show = enabled && hasChat();
    if (!show) {
      host?.remove();
      return;
    }
    mount();
    if (!host.isConnected) (document.body || document.documentElement).appendChild(host);
    const dlg = dialogOpen();
    if (dlg && open) open = false;
    wrap.classList.toggle("hidden", dlg);
    wrap.classList.toggle("open", open);
    wrap.classList.toggle("alert", limitHit && !alertDismissed);
    wrap.classList.toggle("light", pageIsLight());
    const h = html();
    if (h !== lastHtml) {
      lastHtml = h;
      wrap.innerHTML = h;
    }
  }

  // ───────────────────────── limit watch ─────────────────────────
  const LIMIT_RE = new RegExp(
    [
      String.raw`\byou(?:'|’)?ve (?:hit|reached) (?:the |your |our )?(?:[\w-]+ ){0,5}limit`,
      String.raw`\byou have (?:hit|reached) (?:the |your |our )?(?:[\w-]+ ){0,5}limit`,
      String.raw`\b(?:message|usage|rate|daily|free[- ]plan|conversation) limit (?:reached|exceeded|hit)`,
      String.raw`\blimit reached\b`,
      String.raw`\bout of (?:free )?messages\b`,
      String.raw`\btoo many (?:messages|requests) in\b`,
    ].join("|"),
    "i"
  );
  /** Is this text inside one of the chat's messages (i.e. something someone wrote, not site UI)? */
  function inMessage(el) {
    for (const m of R.domMessages(site)) if (m.el.contains(el) || el.contains(m.el)) return true;
    return false;
  }
  function scanForLimit(nodes) {
    if (limitHit) return;
    for (const n of nodes) {
      const el = n.nodeType === 1 ? n : n.parentElement;
      if (!el || (host && host.contains(el))) continue;
      const text = (el.innerText || el.textContent || "").slice(0, 600);
      if (text.length < 8 || !LIMIT_RE.test(text)) continue;
      if (inMessage(el)) continue;
      limitHit = true;
      alertDismissed = false;
      draw();
      return;
    }
  }

  // ───────────────────────── wiring ─────────────────────────
  let queued = false;
  const added = [];
  const obs = new MutationObserver((muts) => {
    if (!alive()) return teardown();
    for (const m of muts) for (const n of m.addedNodes) if (added.length < 200) added.push(n);
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      const batch = added.splice(0);
      scanForLimit(batch);
      draw();
      tryDeliver();
    }, 600);
  });

  let lastUrl = location.href;
  const urlTick = setInterval(() => {
    if (!alive()) return teardown();
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      limitHit = false;
      open = false;
      tryDeliver();
      draw();
    }
  }, 500);

  function onMsg(msg, _sender, sendResponse) {
    if (!alive()) return;
    switch (msg?.type) {
      case "pulse:ping":
        if (!hasChat()) sendResponse({ ok: true, site, convId: null });
        else sendResponse({ ok: true, site, convId: libraryId(), title: (document.title || "").replace(/\s*[-|–—]\s*[^-|–—]+$/, "").trim() || `${NAMES[site]} chat` });
        return;
      case "pulse:fork":
        if (!hasChat()) {
          sendResponse({ ok: false, error: "Open a chat to carry it over." });
          return;
        }
        if (msg.dest) {
          fork(msg.dest).then(sendResponse);
          return true;
        }
        open = true;
        draw();
        sendResponse({ ok: true });
        return;
      case "pulse:export":
        exportMd().then(sendResponse);
        return true;
    }
  }
  chrome.runtime.onMessage.addListener(onMsg);

  function onStorage(changes, area) {
    if (area !== "local" || !alive()) return;
    if (changes[SETTINGS]) {
      enabled = changes[SETTINGS].newValue?.hop !== false;
      draw();
    }
    if (changes[KEY]?.newValue?.dest === site) tryDeliver();
  }
  chrome.storage.onChanged.addListener(onStorage);

  function teardown() {
    obs.disconnect();
    clearInterval(urlTick);
    try {
      chrome.runtime.onMessage.removeListener(onMsg);
      chrome.storage.onChanged.removeListener(onStorage);
    } catch {}
    host?.remove();
  }

  chrome.storage.local.get(SETTINGS).then((r) => {
    enabled = r[SETTINGS]?.hop !== false;
    draw();
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
  tryDeliver();
  // These apps route client-side and sometimes mount the composer late.
  setTimeout(tryDeliver, 1500);
  setTimeout(draw, 1500);
})();
