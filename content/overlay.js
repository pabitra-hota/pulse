/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — on-page UI for claude.ai.
 *   • meter: docked as a slim bar above the message box (default) or a floating, draggable pill
 *   • details panel: every window, forecast, pace, this chat's cost, actions
 *   • fork menu: carry the chat (or a highlighted excerpt) to Claude / ChatGPT / Gemini / Grok
 *   • sidebar card: compact usage in the conversation list
 * Everything renders in closed Shadow DOMs so claude.ai's CSS can't leak in or out.
 */
(function (root) {
  "use strict";

  const F = root.PulseFormat;
  const U = root.PulseUsage;
  const ACCENT = { dark: "#5b8cff", light: "#3461f5" };

  const BASE_CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .t { --bg: rgba(20,22,30,.94); --bg2: rgba(255,255,255,.06); --bg3: rgba(255,255,255,.12); --line: rgba(255,255,255,.09);
       --text: #e9ebf2; --muted: #8b91a5; --accent: ${ACCENT.dark}; --accent-btn: #3d6bff; --ok: #7ce3b1; --warn: #ffb547; --danger: #ff5f6d;
       --shadow: 0 10px 30px rgba(0,0,0,.32);
       font: 12px/1.35 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--text); -webkit-font-smoothing: antialiased; }
  .t.light { --bg: rgba(255,255,255,.97); --bg2: rgba(20,24,40,.045); --bg3: rgba(20,24,40,.1); --line: rgba(20,24,40,.1);
       --text: #1b1f2b; --muted: #687085; --accent: ${ACCENT.light}; --accent-btn: #3461f5; --ok: #0f9f6e; --warn: #b86e00; --danger: #d93a48;
       --shadow: 0 10px 30px rgba(20,24,40,.14); }
  @keyframes pop { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  button { all: unset; box-sizing: border-box; cursor: pointer; }
  button:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }
  .num { font-variant-numeric: tabular-nums; }
  .muted { color: var(--muted); }
  `;

  const CSS = BASE_CSS + `
  .wrap { user-select: none; }
  /* Floating pill sits above the page, but is hidden while claude.ai shows a dialog (see mount). */
  .wrap.floating { position: fixed; z-index: 2147483000; }
  /* Docked bar is part of the page flow: low z-index so claude.ai's dialogs, menus and popovers cover it. */
  .wrap.docked { position: relative; z-index: 1; margin: 0 0 6px; }
  .wrap.docked.open { z-index: 30; }
  .wrap.hidden { display: none; }

  /* floating pill */
  .pill { display: flex; align-items: center; gap: 8px; padding: 6px 11px 6px 7px; border-radius: 999px; cursor: grab;
          background: var(--bg); backdrop-filter: blur(10px) saturate(1.4); -webkit-backdrop-filter: blur(10px) saturate(1.4);
          border: 1px solid var(--line); box-shadow: var(--shadow); transition: transform .15s ease; }
  .pill:hover { transform: translateY(-1px); }
  .pill.dragging { cursor: grabbing; transform: none; }

  /* docked bar */
  .bar-row { display: flex; align-items: center; gap: 9px; padding: 5px 6px 5px 10px; border-radius: 12px; cursor: pointer;
             background: var(--bg2); border: 1px solid var(--line); min-height: 32px; }
  .bar-row:hover { background: var(--bg3); }
  .seg { display: flex; gap: 2px; flex: none; align-items: flex-end; height: 14px; }
  .seg i { width: 4px; height: 10px; border-radius: 1.5px; background: var(--bg3); transition: background .3s, height .3s; }
  .seg i.on { background: var(--lv); }
  .seg i.pc { height: 14px; box-shadow: 0 0 0 1px var(--muted) inset; }
  .seg i.on.pc { box-shadow: none; }
  .chip.warn { color: var(--warn); background: color-mix(in srgb, var(--warn) 14%, transparent); }
  .tip { position: absolute; bottom: calc(100% + 10px); right: 40px; width: 250px; padding: 11px 12px; border-radius: 12px; background: var(--accent-btn); color: #fff;
         box-shadow: var(--shadow); user-select: none; }
  .tip::after { content: ""; position: absolute; bottom: -5px; right: 26px; width: 10px; height: 10px; background: inherit; transform: rotate(45deg); }
  .limit { position: absolute; bottom: calc(100% + 10px); left: 0; right: 0; padding: 12px 34px 12px 14px; border-radius: 14px; background: var(--bg);
           border: 1px solid var(--warn); box-shadow: var(--shadow); display: grid; gap: 3px; font-size: 12.5px; }
  .limit span { color: var(--muted); }
  .lx { position: absolute; top: 8px; right: 10px; color: var(--muted); padding: 2px 4px; }
  .lrow { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
  .lchip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 9px 4px 4px; border-radius: 9px; background: var(--bg2); font-weight: 600; }
  .lchip:hover { background: var(--bg3); }
  .lchip i { width: 20px; height: 20px; border-radius: 6px; display: grid; place-items: center; color: #fff; font-style: normal; font-size: 11px; font-weight: 700; }
  .tip b { display: block; margin-bottom: 2px; }
  .tip button { margin-top: 8px; padding: 4px 10px; border-radius: 7px; background: rgba(255,255,255,.2); font-weight: 650; }
  .grow { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; column-gap: 9px; row-gap: 0; overflow: hidden; white-space: nowrap; }
  .chip { padding: 1px 7px; border-radius: 99px; background: var(--bg3); color: var(--muted); font-size: 11px; font-weight: 600; white-space: nowrap; }
  .act { padding: 4px 9px; border-radius: 8px; font-weight: 600; font-size: 11.5px; color: var(--text); white-space: nowrap; }
  .act:hover { background: var(--bg3); }

  .ring { width: 22px; height: 22px; flex: none; }
  .ring circle { fill: none; stroke-width: 3; }
  .ring .bg { stroke: var(--bg3); }
  .ring .fg { stroke-linecap: round; transform: rotate(-90deg); transform-origin: 50% 50%; transition: stroke-dashoffset .6s cubic-bezier(.2,.8,.2,1), stroke .3s; }
  .main { font-weight: 650; font-size: 13px; letter-spacing: -.01em; }
  .sub { color: var(--muted); }
  .sep { width: 1px; height: 14px; background: var(--line); flex: none; }
  .flash { color: var(--ok); font-weight: 650; animation: pop .5s ease; }
  .heavy-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--warn); flex: none; }

  /* panel + menu */
  .panel, .menu { position: absolute; bottom: calc(100% + 8px); right: 0; padding: 12px; border-radius: 14px;
           background: var(--bg); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
           border: 1px solid var(--line); box-shadow: var(--shadow); cursor: default; }
  .fresh { animation: pop .16s ease; }
  .panel { width: 310px; user-select: text; }
  .menu { width: 256px; padding: 6px; }
  .below { bottom: auto; top: calc(100% + 8px); }
  .left { right: auto; left: 0; }
  .hd { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
  .brand { font-weight: 700; letter-spacing: .02em; }
  .brand b { color: var(--accent); }
  .win { margin: 0 0 11px; }
  .row { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .val { font-weight: 650; }
  .bar { position: relative; height: 6px; border-radius: 999px; background: var(--bg3); margin: 5px 0 4px; }
  .fill { position: absolute; inset: 0 auto 0 0; border-radius: 999px; transition: width .6s cubic-bezier(.2,.8,.2,1); }
  .pace { position: absolute; top: -3px; width: 2px; height: 12px; border-radius: 1px; background: var(--text); opacity: .5; }
  .meta { color: var(--muted); font-size: 11px; }
  .fc { font-size: 11px; margin-top: 1px; color: var(--muted); }
  .fc.will-hit, .fc.maxed { color: var(--warn); }
  .fc.safe { color: var(--ok); }
  .box { margin: 4px 0 10px; padding: 8px 9px; border-radius: 10px; background: var(--bg2); border: 1px solid var(--line); }
  .warn { margin: 0 0 10px; padding: 8px 9px; border-radius: 10px; background: color-mix(in srgb, var(--warn) 12%, transparent);
          border: 1px solid color-mix(in srgb, var(--warn) 30%, transparent); }
  .err { margin: 0 0 10px; color: var(--danger); }
  .btns { display: flex; gap: 6px; }
  .btn { flex: 1; text-align: center; padding: 7px 8px; border-radius: 9px; font-weight: 600; font-size: 11.5px; background: var(--bg3); }
  .btn:hover { filter: brightness(1.15); }
  .btn.primary { background: var(--accent-btn); color: #fff; }
  .btn[disabled] { opacity: .5; pointer-events: none; }
  .x { color: var(--muted); padding: 2px 6px; border-radius: 6px; }
  .x:hover { background: var(--bg3); color: var(--text); }
  .link { color: var(--accent); cursor: pointer; }
  .mi { display: flex; align-items: center; gap: 9px; width: 100%; padding: 8px 9px; border-radius: 9px; }
  .mi:hover { background: var(--bg3); }
  .mi[disabled] { opacity: .5; pointer-events: none; }
  .mi .ic { width: 20px; height: 20px; border-radius: 6px; display: grid; place-items: center; font-size: 11px; font-weight: 800; color: #fff; flex: none; }
  .mi small { display: block; color: var(--muted); font-size: 10.5px; }
  .mhd { padding: 6px 9px 7px; color: var(--muted); font-size: 11px; border-bottom: 1px solid var(--line); margin-bottom: 4px; }
  .mhd b { color: var(--text); }
  .toast { position: fixed; left: 50%; top: 20px; transform: translateX(-50%); z-index: 2147483001; max-width: 440px;
           padding: 10px 14px; border-radius: 12px; background: var(--bg); color: var(--text);
           box-shadow: var(--shadow); border: 1px solid var(--line); animation: pop .2s ease; }
  `;

  const LEVEL_VAR = { ok: "var(--accent)", warn: "var(--warn)", danger: "var(--danger)", none: "var(--accent)" };
  const RING_C = 2 * Math.PI * 8;
  const DESTS = [
    { id: "claude", name: "New Claude chat", color: "#d97757", ic: "C", hint: "Fresh context, same work" },
    { id: "chatgpt", name: "ChatGPT", color: "#10a37f", ic: "G", hint: "chatgpt.com" },
    { id: "gemini", name: "Gemini", color: "#4f7df3", ic: "✦", hint: "gemini.google.com" },
    { id: "grok", name: "Grok", color: "#222", ic: "X", hint: "grok.com" },
    { id: "deepseek", name: "DeepSeek", color: "#4d6bfe", ic: "D", hint: "chat.deepseek.com" },
    { id: "qwen", name: "Qwen", color: "#615ced", ic: "Q", hint: "chat.qwen.ai" },
  ];

  const STATUS_TEXT = {
    "no-tab": "Open claude.ai to start",
    "stale-tab": "Reload this tab to reconnect",
    "signed-out": "Sign in to claude.ai",
    unavailable: "claude.ai isn't reporting usage for this account",
  };

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function heavyInfo(cost) {
    const r = cost?.replies || [];
    if (r.length < 3) return null;
    const avg = r.slice(-3).reduce((a, x) => a + x.d, 0) / 3;
    return avg >= 2.5 ? { avg } : null;
  }

  /** Is claude.ai currently showing a light theme? (sampled from the page background) */
  function pageIsLight() {
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const m = getComputedStyle(el).backgroundColor.match(/\d+(\.\d+)?/g);
      if (!m) continue;
      const [r, g, b, a = 1] = m.map(Number);
      if (a === 0) continue;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
    }
    return false;
  }

  /** Where the docked bar goes: directly above the composer's container. */
  function findDockTarget() {
    const comp = root.PulseComposer?.findComposer("claude");
    if (!comp) return null;
    let box = comp.closest("fieldset") || comp.closest("form") || comp.parentElement?.parentElement || null;
    if (!box) return null;
    box = composerCard(box) || box;
    while (box.parentElement && box.parentElement !== document.body && laysOutInRow(box.parentElement)) box = box.parentElement;
    return box.parentElement ? box : null;
  }

  const CARD_MAX_SHARE = 0.45;
  const CARD_MAX_DEPTH = 8;

  function looksLikeCard(el) {
    const cs = getComputedStyle(el);
    if ((parseFloat(cs.borderTopLeftRadius) || 0) < 8) return false;
    const bordered = (parseFloat(cs.borderTopWidth) || 0) > 0 && cs.borderTopStyle !== "none";
    const filled = !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor);
    return bordered || filled;
  }

  function composerCard(from) {
    let card = null;
    for (let el = from, depth = 0; el && el !== document.body && depth < CARD_MAX_DEPTH; el = el.parentElement, depth++) {
      if (el.getBoundingClientRect().height > window.innerHeight * CARD_MAX_SHARE) break;
      if (looksLikeCard(el)) card = el;
    }
    return card;
  }

  function laysOutInRow(el) {
    const cs = getComputedStyle(el);
    return cs.display.includes("flex") && !cs.flexDirection.startsWith("column");
  }

  /** True while claude.ai shows a modal (settings, share, rename, …). Our own host is excluded. */
  function pageDialogOpen() {
    for (const el of document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) {
      if (el.closest("#pulse-overlay-host, #pulse-sidebar-host, #pulse-word-host")) continue;
      if (el.getAttribute("aria-modal") === "true" || el.closest("[data-state='open']") || el.offsetParent !== null) {
        const r = el.getBoundingClientRect();
        if (r.width > 200 && r.height > 150) return true; // ignore tooltips / small popovers
      }
    }
    return false;
  }

  // ───────────────────────── meter ─────────────────────────
  function create(handlers) {
    const host = document.createElement("div");
    host.id = "pulse-overlay-host";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${CSS}</style><div class="wrap t"></div>`;
    const wrap = shadow.querySelector(".wrap");

    let view = null;
    let open = null; // null | "panel" | "menu"
    let lastHtml = "";
    let drag = null;
    let busy = null;
    let tick = null;
    let selection = "";
    let mode = "floating";
    let dialogWas = false;
    let fresh = false; // animate a popover only on the render that opens it (not on every 1s tick)

    function placeFloating() {
      const pos = view?.settings?.overlayPos;
      wrap.style.right = `${Math.max(4, Math.min(window.innerWidth - 60, pos?.right ?? 20))}px`;
      wrap.style.bottom = `${Math.max(4, Math.min(window.innerHeight - 30, pos?.bottom ?? 92))}px`;
    }

    /** Put the host where it belongs: docked above the composer, or floating on <body>. */
    function mount() {
      const dock = view.settings.meterStyle !== "floating" ? findDockTarget() : null;
      if (dock) {
        if (host.nextElementSibling !== dock) dock.parentElement.insertBefore(host, dock);
        if (mode !== "docked") {
          mode = "docked";
          wrap.style.right = wrap.style.bottom = "";
          lastHtml = "";
        }
      } else {
        const body = document.body || document.documentElement;
        if (host.parentElement !== body) body.appendChild(host);
        if (mode !== "floating") {
          mode = "floating";
          lastHtml = "";
        }
        if (!drag) placeFloating();
      }
      const dialog = pageDialogOpen();
      if (dialog && !dialogWas && open) { open = null; lastHtml = ""; } // a claude.ai dialog just opened: close our popovers
      dialogWas = dialog;
      wrap.classList.toggle("hidden", dialog && mode === "floating");
      wrap.classList.toggle("open", !!open);
      wrap.classList.toggle("docked", mode === "docked");
      wrap.classList.toggle("floating", mode === "floating");
      wrap.classList.toggle("light", pageIsLight());
    }

    // ── markup ──
    function ringSvg(pct, color) {
      const off = RING_C * (1 - Math.min(100, pct) / 100);
      return `<svg class="ring" viewBox="0 0 22 22" aria-hidden="true"><circle class="bg" cx="11" cy="11" r="8"/>
        <circle class="fg" cx="11" cy="11" r="8" stroke="${color}" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${off.toFixed(2)}"/></svg>`;
    }

    function summary(v) {
      const s = v.state;
      const wins = s?.windows || [];
      const prim = U.primaryWindow(wins);
      const weekly = U.topWeekly(wins.filter((w) => w !== prim));
      const binding = U.bindingWindow(wins);
      const lv = F.level(U.worstPct(wins), v.settings.warnAt, v.settings.dangerAt);
      const cost = v.convId ? v.costs?.[v.convId] : null;
      const lr = s?.lastReply;
      const flash = lr && lr.convId === v.convId && v.now - lr.at < 12000 ? `<span class="flash num">${F.delta(lr.delta)}</span>` : "";
      const heavy = heavyInfo(cost) ? `<span class="heavy-dot" title="This chat is getting expensive per reply"></span>` : "";
      return { s, prim, weekly, binding, lv, flash, heavy, cost };
    }

    function pillHtml(v) {
      const x = summary(v);
      if (!x.prim) return `<div class="pill" role="button" tabindex="0" data-toggle="panel"><svg class="ring" viewBox="0 0 22 22"><circle class="bg" cx="11" cy="11" r="8"/></svg><span class="sub">${esc(STATUS_TEXT[x.s?.status] || "Pulse · loading…")}</span></div>`;
      return `<div class="pill" role="button" tabindex="0" data-toggle="panel" aria-label="Pulse usage meter">
        ${ringSvg(x.prim.pct, LEVEL_VAR[x.lv])}
        <span class="main num">${F.pct(x.prim.pct)}</span>
        <span class="sub num">${esc(x.prim.short)}${x.prim.resetsAt ? " · " + F.duration(x.prim.resetsAt - v.now) : ""}</span>
        ${x.weekly ? `<span class="sep"></span><span class="sub num">${esc(x.weekly.short)} <span class="val">${F.pct(x.weekly.pct)}</span></span>` : ""}
        ${x.flash}${x.heavy}</div>`;
    }

    function dockedHtml(v) {
      const x = summary(v);
      const model = v.model ? `<span class="chip" title="Model for the next message">${esc(v.model)}</span>` : "";
      const actions = `${v.convId ? `<button class="act" data-toggle="menu" title="Fork this chat (Alt+Shift+F)">✂ Fork</button>` : ""}<button class="act" data-toggle="panel" title="Details" aria-label="Usage details">⋯</button>`;
      if (!x.prim) {
        return `<div class="bar-row" data-toggle="panel"><div class="grow"><span class="sub">${esc(STATUS_TEXT[x.s?.status] || "Pulse · loading usage…")}</span>${model}</div>${actions}</div>`;
      }
      const f = x.prim.forecast || {};
      // 16-segment level meter that simply fills one segment at a time.
      const N = 16;
      const lit = Math.round((Math.min(100, x.prim.pct) / 100) * N);
      const segs = Array.from({ length: N }, (_, i) => `<i class="${i < lit ? "on" : ""}"></i>`).join("");
      const budget = root.PulseForecast?.replyBudget(x.prim.pct, x.cost?.replies);
      const left = budget && x.prim.pct < 100 && !v.limitHit ? `<span class="chip ${budget.left <= 5 ? "warn" : ""}" title="This chat's recent replies cost about ${budget.next.toFixed(1)}% each">≈ ${budget.left} replies left</span>` : "";
      const fc = f.status === "will-hit" ? `<span class="sub num" title="${esc(F.forecastLine(x.prim, v.now))}">full by ${esc(F.clock(f.hitAt, v.now))}</span>` : f.status === "maxed" ? `<span class="sub num">back ${esc(F.clock(x.prim.resetsAt, v.now))}</span>` : "";
      const bindNote = x.binding && x.binding !== x.prim && x.binding.pct > x.prim.pct && x.binding.pct >= 50 ? `<span class="chip" title="This limit is closer to cutting you off">limit: ${esc(x.binding.short)} ${F.pct(x.binding.pct)}</span>` : "";
      return `<div class="bar-row" data-toggle="panel" role="button" tabindex="0" aria-label="Pulse usage — open details">
        <div class="grow">
          <span class="seg" style="--lv:${LEVEL_VAR[x.lv]}" aria-hidden="true">${segs}</span>
          <span class="main num">${F.pct(x.prim.pct)}</span>
          <span class="sub num" title="${x.prim.resetsAt ? esc(`Resets ${F.dateTime(x.prim.resetsAt, v.now)} (in ${F.duration(x.prim.resetsAt - v.now)})`) : ""}">${x.prim.resetsAt ? "resets in " + F.duration(x.prim.resetsAt - v.now) : "session not started"}</span>
          ${x.weekly ? `<span class="sep"></span><span class="sub num" title="${x.weekly.resetsAt ? esc(`${x.weekly.label} resets ${F.dateTime(x.weekly.resetsAt, v.now)} (in ${F.duration(x.weekly.resetsAt - v.now)})`) : ""}">${esc(x.weekly.short)} <span class="val">${F.pct(x.weekly.pct)}</span>${x.weekly.resetsAt ? ` · in ${F.duration(x.weekly.resetsAt - v.now)}` : ""}</span>` : ""}
          ${fc}${left}${bindNote}${model}${x.flash}${x.heavy}
        </div>${actions}</div>${limitHtml(v, x) || tipHtml(v)}`;
    }

    /** Out of messages: offer to carry the chat to another AI right away. */
    let limitDismissedAt = 0;
    function limitHtml(v, x) {
      const out = v.limitHit || (x.prim && x.prim.pct >= 100) || (x.binding && x.binding.pct >= 100);
      if (!out || !v.convId || open || Date.now() - limitDismissedAt < 30 * 60e3) return "";
      const back = (x.binding && x.binding.pct >= 100 ? x.binding : x.prim)?.resetsAt;
      return `<div class="limit" role="alert">
        <button class="lx" data-act="limit-x" aria-label="Dismiss">✕</button>
        <b>You're out of Claude messages${back ? ` until ${esc(F.clock(back, v.now))}` : ""}.</b>
        <span>Keep going: Pulse carries this chat, with its full history, to another AI.</span>
        <div class="lrow">${DESTS.filter((d) => d.id !== "claude").map((d) => `<button class="lchip" data-fork="${d.id}"><i style="background:${d.color}">${d.ic}</i>${esc(d.name)}</button>`).join("")}</div>
      </div>`;
    }

    /** One-time introduction to Fork, shown the first time a chat is open with the docked bar. */
    function tipHtml(v) {
      if (!v.convId || v.settings.forkTipSeen || open) return "";
      return `<div class="tip" role="note"><b>New: ✂ Fork</b>Carry this chat, or just a highlighted part, into a fresh chat on Claude, ChatGPT, Gemini, Grok, DeepSeek or Qwen. Long chats get cheaper per reply.<br><button data-act="tip-ok">Got it</button></div>`;
    }

    function winHtml(w, v) {
      const lv = F.level(w.pct, v.settings.warnAt, v.settings.dangerAt);
      const f = w.forecast || {};
      const warnAt = Number(v.settings.warnAt);
      const pace = warnAt > 0 && warnAt < 100 ? `<div class="pace" style="left:calc(${warnAt}% - 1px)" title="Warn at ${warnAt}%"></div>` : "";
      return `<div class="win">
          <div class="row"><span>${esc(w.label)}</span><span class="val num">${F.pct(w.pct)}</span></div>
          <div class="bar"><div class="fill" style="width:${Math.min(100, w.pct)}%;background:${LEVEL_VAR[lv]}"></div>${pace}</div>
          <div class="row meta num"><span>${w.resetsAt ? `resets ${esc(F.dateTime(w.resetsAt, v.now))}` : "not started"}</span><span>${w.resetsAt ? "in " + F.duration(w.resetsAt - v.now) : ""}</span></div>
          <div class="fc ${esc(f.status || "")}">${esc(F.forecastLine(w, v.now))}</div></div>`;
    }

    function popClass() {
      const r = wrap.getBoundingClientRect();
      const c = [];
      if (r.top < 460) c.push("below");
      if (mode === "floating" && r.right < 330) c.push("left");
      return c.join(" ");
    }

    function panelHtml(v) {
      const s = v.state || {};
      const wins = s.windows || [];
      const cost = v.convId ? v.costs?.[v.convId] : null;
      const heavy = heavyInfo(cost);
      const lr = s.lastReply && s.lastReply.convId === v.convId ? s.lastReply : null;
      const x = s.extra;
      const status = STATUS_TEXT[s.status];
      return `<div class="panel ${popClass()}${fresh ? " fresh" : ""}" role="dialog" aria-label="Pulse usage">
          <div class="hd"><span class="brand"><b>●</b> Pulse</span>
            <span><span class="muted">${s.updatedAt ? "updated " + (v.now - s.updatedAt < 60000 ? "just now" : esc(F.ago(s.updatedAt, v.now))) : ""}</span><button class="x" data-act="close" title="Close" aria-label="Close">✕</button></span></div>
          ${status && !wins.length ? `<div class="err">${esc(status)}</div>` : ""}
          ${s.warning ? `<div class="err">⚠ ${esc(s.warning)}</div>` : ""}
          ${wins.map((w) => winHtml(w, v)).join("")}
          ${x ? `<div class="win"><div class="row"><span>Extra usage</span><span class="val num">${x.pct != null ? F.pct(x.pct) : ""}</span></div>
             ${x.pct != null ? `<div class="bar"><div class="fill" style="width:${Math.min(100, x.pct)}%;background:var(--accent)"></div></div>` : ""}
             <div class="meta num">${esc(F.money(x.used, x.currency))}${x.limit != null ? " of " + esc(F.money(x.limit, x.currency)) : ""}${x.resetsAt ? " · resets " + esc(F.dateTime(x.resetsAt, v.now)) : ""}</div></div>` : ""}
          ${v.convId ? `<div class="box">
              <div class="row"><span>This chat</span><span class="val num">${cost ? "≈ " + F.pct(cost.total) + " of 5h" : "—"}</span></div>
              <div class="meta num">${cost ? `${cost.replies.length} ${cost.replies.length === 1 ? "reply" : "replies"} tracked · last reply ${F.delta(cost.replies[cost.replies.length - 1]?.d)}${lr && v.now - lr.at < 60000 ? " · just now" : ""}` : "Cost appears after the next reply"}</div>
            </div>` : ""}
          ${heavy ? `<div class="warn">Each reply here now costs ≈ ${heavy.avg.toFixed(1)}%. Long context makes every message more expensive. <b>Fork</b> to a fresh chat to keep the context and reset the cost.</div>` : ""}
          <div class="btns">
            <button class="btn" data-act="refresh" ${busy === "refresh" ? "disabled" : ""}>${busy === "refresh" ? "…" : "Refresh"}</button>
            ${v.convId ? `<button class="btn" data-act="export" ${busy === "export" ? "disabled" : ""}>${busy === "export" ? "…" : "Export .md"}</button>
            <button class="btn ${heavy ? "primary" : ""}" data-toggle="menu">✂ Fork</button>` : ""}
          </div>
          <div class="meta" style="margin-top:9px;display:flex;justify-content:space-between"><span class="link" data-act="usage">claude.ai usage page ↗</span><span class="link" data-act="settings">Pulse settings</span></div>
        </div>`;
    }

    function menuHtml() {
      const sel = root.PulseTranscript.isMeaningfulSelection(selection);
      return `<div class="menu ${popClass()}${fresh ? " fresh" : ""}" role="menu" aria-label="Fork this chat">
        <div class="mhd">${sel ? `Forking your <b>highlighted excerpt</b> (${selection.trim().length} chars)` : `Fork <b>this chat</b> into a new one<br>Tip: highlight text first to fork just that part`}</div>
        ${DESTS.map((d) => `<button class="mi" role="menuitem" data-fork="${d.id}" ${busy ? "disabled" : ""}>
          <span class="ic" style="background:${d.color}">${d.ic}</span><span>${esc(d.name)}<small>${busy === "fork" ? "building…" : esc(d.hint)}</small></span></button>`).join("")}
      </div>`;
    }

    function fitRow() {
      const row = mode === "docked" ? wrap.querySelector(".bar-row > .grow") : null;
      if (!row) return;
      const kids = [...row.children];
      for (const k of kids) k.style.display = "";
      const firstLineBottom = kids[0]?.getBoundingClientRect().bottom;
      if (firstLineBottom == null) return;
      for (const k of kids) if (k.getBoundingClientRect().top >= firstLineBottom - 1) k.style.display = "none";
    }

    function draw() {
      if (!view) return;
      if (!view.settings.overlay || view.hidden) {
        host.remove();
        return;
      }
      view.now = Date.now();
      mount();
      const body = mode === "docked" ? dockedHtml(view) : pillHtml(view);
      const pop = open === "panel" ? panelHtml(view) : open === "menu" && view.convId ? menuHtml() : "";
      const html = pop + body;
      if (html !== lastHtml && !drag) {
        lastHtml = html;
        wrap.innerHTML = html;
      }
      fitRow();
      if (fresh) {
        fresh = false;
        // Remember the markup without the animation class: identical next ticks then skip the DOM write,
        // and the class is dropped when the animation ends.
        lastHtml = html.replace(/ fresh"/g, '"');
        wrap.querySelectorAll(".fresh").forEach((el) => el.addEventListener("animationend", () => el.classList.remove("fresh"), { once: true }));
      }
    }

    function restartTick() {
      clearInterval(tick);
      tick = setInterval(() => document.visibilityState === "visible" && draw(), open ? 1000 : 5000);
    }

    function setOpen(next) {
      open = next && open !== next ? next : null;
      fresh = !!open;
      restartTick();
      draw();
    }

    async function run(act, arg) {
      if (busy) return;
      busy = act;
      draw();
      try {
        if (act === "refresh") await handlers.onRefresh?.();
        else if (act === "export") await handlers.onExport?.();
        else if (act === "fork") await handlers.onFork?.(arg, { selection });
      } catch (e) {
        toast(e?.message || String(e));
      } finally {
        busy = null;
        if (act === "fork") {
          open = null;
          selection = "";
          restartTick();
        }
        draw();
      }
    }

    // Capture highlighted chat text *before* the click collapses the selection.
    function grabSelection() {
      const sel = document.getSelection();
      const text = sel ? sel.toString() : "";
      if (!text.trim()) return;
      const node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      if (node?.closest?.('[contenteditable="true"], textarea')) return; // the user's own draft, not the chat
      selection = text;
    }

    // ── interaction ──
    wrap.addEventListener("pointerdown", (e) => {
      if (!open) selection = "";
      grabSelection();
      const pill = e.target.closest?.(".pill");
      if (!pill || e.button !== 0) return;
      const r = wrap.getBoundingClientRect();
      drag = { x: e.clientX, y: e.clientY, right: window.innerWidth - r.right, bottom: window.innerHeight - r.bottom, moved: false, pill };
      pill.setPointerCapture(e.pointerId);
    }, true);
    wrap.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      drag.pill.classList.add("dragging");
      wrap.style.right = `${Math.max(4, drag.right - dx)}px`;
      wrap.style.bottom = `${Math.max(4, drag.bottom - dy)}px`;
    });
    let suppressClick = false;
    wrap.addEventListener("pointerup", () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (d.moved) {
        suppressClick = true;
        const pos = { right: parseFloat(wrap.style.right), bottom: parseFloat(wrap.style.bottom) };
        if (view) view.settings = { ...view.settings, overlayPos: pos };
        handlers.onMove?.(pos);
        lastHtml = "";
        draw();
      }
    });
    wrap.addEventListener("click", (e) => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      const t = e.target;
      const forkBtn = t.closest?.("[data-fork]");
      if (forkBtn) return run("fork", forkBtn.dataset.fork);
      const act = t.closest?.("[data-act]");
      if (act) {
        const a = act.dataset.act;
        if (a === "close") setOpen(null);
        else if (a === "usage") handlers.onOpenUrl?.("https://claude.ai/settings/usage");
        else if (a === "settings") handlers.onOpenSettings?.();
        else if (a === "limit-x") {
          limitDismissedAt = Date.now();
          draw();
        } else if (a === "tip-ok") {
          view.settings = { ...view.settings, forkTipSeen: true };
          handlers.onTipSeen?.();
          draw();
        }
        else run(a);
        return;
      }
      if (t.closest?.(".panel, .menu") && !t.closest("[data-toggle]")) return; // clicks inside the panel body
      const tog = t.closest?.("[data-toggle]");
      if (tog) setOpen(tog.dataset.toggle);
    });
    wrap.addEventListener("keydown", (e) => {
      const tog = e.target.closest?.("[data-toggle]");
      if ((e.key === "Enter" || e.key === " ") && tog && e.target === tog && tog.tagName !== "BUTTON") {
        e.preventDefault();
        setOpen(tog.dataset.toggle);
      } else if (e.key === "Escape" && open) setOpen(null);
    });
    const onDocDown = (e) => {
      if (open && !e.composedPath().includes(host)) setOpen(null);
    };
    document.addEventListener("pointerdown", onDocDown, true);

    let toastEl = null;
    function toast(msg, ms = 4500) {
      toastEl?.remove();
      toastEl = document.createElement("div");
      toastEl.className = "toast t" + (pageIsLight() ? " light" : "");
      toastEl.textContent = msg;
      shadow.appendChild(toastEl);
      const el = toastEl;
      setTimeout(() => el.remove(), ms);
    }

    const onResize = () => {
      lastHtml = "";
      draw();
    };
    window.addEventListener("resize", onResize);
    restartTick();

    return {
      render(v) {
        view = { ...v };
        draw();
      },
      /** Re-dock if claude.ai rebuilt the composer. */
      remount() {
        if (view) draw();
      },
      openMenu() {
        selection = "";
        grabSelection();
        open = "menu";
        fresh = true;
        restartTick();
        lastHtml = "";
        draw();
      },
      toast,
      destroy() {
        clearInterval(tick);
        window.removeEventListener("resize", onResize);
        document.removeEventListener("pointerdown", onDocDown, true);
        host.remove();
      },
    };
  }

  // ───────────────────────── sidebar card ─────────────────────────
  const CARD_CSS = BASE_CSS + `
  .card { margin: 8px 8px 6px; padding: 9px 10px; border-radius: 11px; background: var(--bg2); border: 1px solid var(--line); cursor: pointer; }
  .card:hover { background: var(--bg3); }
  .r { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; }
  .k { font-size: 11px; color: var(--muted); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .v { font-weight: 700; font-size: 12.5px; }
  .b { position: relative; height: 4px; border-radius: 99px; background: var(--bg3); margin: 5px 0 6px; }
  .b i { position: absolute; inset: 0 auto 0 0; border-radius: 99px; transition: width .6s; }
  .s { font-size: 10.5px; color: var(--muted); }
  /* Without the free-reset box the card keeps its size and the limits spread out to fill it. */
  .s + .s { margin-top: 2px; }
  /* Free limit reset: a small "ticket" with a countdown ring that drains toward the expiry. */
  .gr { --gc: var(--ok); position: relative; overflow: hidden; margin-top: 6px; padding: 6px 8px 5px; border-radius: 10px;
        background: linear-gradient(135deg, color-mix(in srgb, var(--gc) 20%, transparent), color-mix(in srgb, var(--gc) 5%, transparent) 60%);
        border: 1px solid color-mix(in srgb, var(--gc) 38%, transparent);
        box-shadow: 0 6px 18px -8px color-mix(in srgb, var(--gc) 55%, transparent), inset 0 1px 0 rgba(255,255,255,.06); }
  .gr.soon { --gc: var(--warn); }
  .gr::after { content: ""; position: absolute; inset: 0; pointer-events: none;
        background: linear-gradient(105deg, transparent 35%, color-mix(in srgb, var(--gc) 22%, transparent) 50%, transparent 65%);
        transform: translateX(-120%); animation: grShine 5.5s ease-in-out 1s infinite; }
  @keyframes grShine { 0%, 70% { transform: translateX(-120%); } 100% { transform: translateX(120%); } }
  .gr-top { display: flex; align-items: center; gap: 8px; }
  .gr-ring { position: relative; flex: none; width: 26px; height: 26px; }
  .gr-ring svg { width: 26px; height: 26px; transform: rotate(-90deg); }
  .gr-ring circle { fill: none; stroke-width: 3; }
  .gr-ring .trk { stroke: color-mix(in srgb, var(--gc) 18%, transparent); }
  .gr-ring .arc { stroke: var(--gc); stroke-linecap: round; transition: stroke-dasharray .6s; }
  .gr-ic { position: absolute; inset: 0; display: grid; place-items: center; color: var(--gc); font-size: 13px; font-weight: 700; }
  .gr-tx { min-width: 0; display: grid; gap: 0; }
  .gr-eye { font-size: 9px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--gc); opacity: .9; }
  .gr-tl { font-size: 12px; font-weight: 700; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .gr-mid { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: 4px; font-size: 10.5px; color: var(--muted); white-space: nowrap; }
  .gr-mid > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .gr-pill { flex: none; padding: 0 6px; border-radius: 99px; font-weight: 700; font-size: 10.5px; color: var(--gc);
        background: color-mix(in srgb, var(--gc) 16%, transparent); }
  .gr-how { display: flex; align-items: center; gap: 2px; margin-top: 4px; padding-top: 4px; font-size: 9.5px; color: var(--muted); white-space: nowrap; overflow: hidden;
        border-top: 1px dashed color-mix(in srgb, var(--gc) 30%, transparent); }
  .gr-how kbd { font: inherit; font-weight: 600; color: var(--text); padding: 0 4px; border-radius: 4px; background: var(--bg3); }
  @media (prefers-reduced-motion: reduce) { .gr::after { animation: none; display: none; } }
  `;

  function findSidebar() {
    return document.querySelector('nav[aria-label="Conversations"]') || document.querySelector("nav[aria-label]") || document.querySelector("aside nav") || null;
  }

  function sideGrant(state, now) {
    const g = (state?.grants || []).find((x) => x.endsAt == null || x.endsAt > now);
    if (!g) return "";
    const t = F.grant(g, now);
    // ring = share of the grant's lifetime still left (falls back to a 7-day window)
    const C = 2 * Math.PI * 15;
    const span = g.endsAt ? g.endsAt - (g.startsAt && g.startsAt < g.endsAt ? g.startsAt : g.endsAt - 7 * 864e5) : 0;
    const frac = g.endsAt ? Math.max(0.04, Math.min(1, (g.endsAt - now) / span)) : 1;
    const left = g.endsAt ? `${F.duration(g.endsAt - now)} left` : "no expiry";
    return `<div class="gr${t.soon ? " soon" : ""}" role="note" title="${esc(`${t.clears}. Use it in claude.ai → Settings → Usage → Limit resets.`)}">
        <div class="gr-top">
          <div class="gr-ring" aria-hidden="true"><svg viewBox="0 0 36 36"><circle class="trk" cx="18" cy="18" r="15"/><circle class="arc" cx="18" cy="18" r="15" stroke-dasharray="${(frac * C).toFixed(1)} ${C.toFixed(1)}"/></svg><span class="gr-ic">↻</span></div>
          <div class="gr-tx"><span class="gr-eye">${t.soon ? "Expiring soon" : "Ready to use"}</span><span class="gr-tl">${esc(t.title.replace(/ available$/, ""))}</span></div>
        </div>
        <div class="gr-mid num"><span>${g.endsAt ? `By ${esc(F.dateTime(g.endsAt, now))}` : "Use it any time"}</span><span class="gr-pill">${esc(left)}</span></div>
        <div class="gr-how"><kbd>Settings</kbd>›<kbd>Usage</kbd>›<kbd>Limit resets</kbd></div>
      </div>`;
  }

  function createSidebarCard(handlers) {
    const host = document.createElement("div");
    host.id = "pulse-sidebar-host";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${CARD_CSS}</style><div class="t"></div>`;
    const box = shadow.querySelector(".t");
    let view = null;
    let lastHtml = "";
    box.addEventListener("click", () => handlers.onClick?.());

    function draw() {
      if (!view || !view.settings.sidebar || view.hidden) return host.remove();
      const nav = findSidebar();
      if (!nav || nav.getBoundingClientRect().width < 150) return host.remove(); // collapsed sidebar
      if (host.parentElement !== nav) nav.insertBefore(host, nav.firstChild);
      box.classList.toggle("light", pageIsLight());
      const wins = view.state?.windows || [];
      const now = Date.now();
      const rows = wins.filter((w) => w.kind !== "other" && U.isShown(w)).slice(0, 3).map((w) => {
        const lv = F.level(w.pct, view.settings.warnAt, view.settings.dangerAt);
        return `<div class="lim"><div class="r" title="${w.resetsAt ? esc(`Resets ${F.dateTime(w.resetsAt, now)} (in ${F.duration(w.resetsAt - now)})`) : ""}"><span class="k">${esc(w.label)}</span><span class="v num">${F.pct(w.pct)}</span></div>
          <div class="b"><i style="width:${Math.min(100, w.pct)}%;background:${LEVEL_VAR[lv]}"></i></div></div>`;
      });
      const prim = U.primaryWindow(wins);
      const grant = sideGrant(view.state, now);
      const html = rows.length
        ? `<div class="card" data-n="${rows.length}" role="button" tabindex="0" title="Pulse — open details"><div class="lims">${rows.join("")}</div><div class="s num">${prim?.resetsAt ? `Session resets ${esc(F.dateTime(prim.resetsAt, now))}` : ""}</div>${(() => { const wk = U.topWeekly(wins); return wk?.resetsAt ? `<div class="s num">Weekly resets ${esc(F.dateTime(wk.resetsAt, now))}</div>` : ""; })()}${grant}</div>`
        : `<div class="card"><span class="s">Pulse · ${esc(STATUS_TEXT[view.state?.status] || "loading usage…")}</span></div>`;
      if (html !== lastHtml) {
        lastHtml = html;
        box.innerHTML = html;
      }
    }

    const iv = setInterval(() => document.visibilityState === "visible" && draw(), 15000);
    return {
      render(v) {
        view = v;
        draw();
      },
      remount: () => draw(),
      destroy() {
        clearInterval(iv);
        host.remove();
      },
    };
  }

  const WORD_CSS = BASE_CSS + `
  .wd { margin: 0 8px 8px; padding: 10px 11px 9px; border-radius: 11px; background: var(--bg2); border: 1px solid var(--line);
        display: flex; flex-direction: column; gap: 6px; max-height: 280px; overflow: hidden; }
  .wd-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; min-height: 22px; }
  .wd-eye { min-width: 0; font-size: 9.5px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; color: var(--accent);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wd-cat::before { content: ""; display: inline-block; width: 3px; height: 3px; border-radius: 50%; background: currentColor; margin: 0 5px; vertical-align: middle; }
  .wd-say { flex: none; width: 24px; height: 24px; display: grid; place-items: center; border-radius: 7px; color: var(--muted); }
  .wd-say:hover { background: var(--bg3); color: var(--text); }
  .wd-say.on { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--accent); }
  .wd-say svg { width: 14px; height: 14px; }
  .wd-tools { flex: none; display: flex; align-items: center; gap: 2px; margin-right: -4px; }
  .wd-x { flex: none; width: 22px; height: 22px; display: grid; place-items: center; border-radius: 7px; color: var(--muted); }
  .wd-x:hover { background: var(--bg3); color: var(--text); }
  .wd-x svg { width: 12px; height: 12px; }
  .wd-word { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 6px; min-width: 0; }
  .wd-word b { font-size: 16px; font-weight: 700; letter-spacing: -.01em; overflow-wrap: anywhere; }
  .wd-pos { font-size: 10.5px; color: var(--muted); font-style: italic; }
  .wd-pron { margin-top: 1px; font-size: 10.5px; color: var(--muted); overflow-wrap: anywhere; }
  .wd-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
  .wd-mean { margin: 0; font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
  .wd-ex { margin: 6px 0 0; font-size: 11.5px; line-height: 1.4; overflow-wrap: anywhere; }
  .wd-lbl { display: block; margin-bottom: 1px; font-size: 9.5px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--muted); }
  .wd-toggle { margin-top: 5px; font-size: 11px; font-weight: 600; color: var(--accent); }
  .wd-more { margin-top: 6px; padding-top: 6px; border-top: 1px dashed var(--line); }
  .wd-more > * + * { margin-top: 6px; }
  .wd-row { font-size: 11px; line-height: 1.4; overflow-wrap: anywhere; }
  .wd-acts { display: flex; gap: 6px; }
  .wd-btn { flex: 1; min-width: 0; padding: 5px 6px; border-radius: 8px; background: var(--bg3); text-align: center; font-size: 11px; font-weight: 600;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wd-btn:hover { color: var(--accent); }
  .wd-btn.on { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--accent); }
  `;

  const CLOSE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`;
  const SPEAKER_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

  const canSpeak = () => !!root.PulseVoice?.canSpeak();

  function wordHtml(today, open) {
    const w = today.word;
    const theme = today.repeat ? "Review" : root.PulseWords?.CATEGORY_NAMES[w.category] || "";
    const example = (label, text) => `<p class="wd-ex"><span class="wd-lbl">${label}</span>${esc(text)}</p>`;
    const row = (label, text) => `<div class="wd-row"><span class="wd-lbl">${label}</span>${esc(text)}</div>`;
    const btn = (act, label) => `<button class="wd-btn${today.status === act ? " on" : ""}" data-act="${act}" aria-pressed="${today.status === act}">${label}</button>`;
    return `<section class="wd" aria-label="Word of the day">
      <div class="wd-top"><span class="wd-eye">Word of the day${theme ? `<span class="wd-cat">${esc(theme)}</span>` : ""}</span><span class="wd-tools">${canSpeak() ? `<button class="wd-say" data-act="say" title="Hear it (click again for slow)" aria-label="Say ${esc(w.word)} aloud">${SPEAKER_SVG}</button>` : ""}<button class="wd-x" data-act="close" title="Close until you reload the page" aria-label="Close">${CLOSE_SVG}</button></span></div>
      <div><div class="wd-word"><b>${esc(w.word)}</b><span class="wd-pos">${esc(w.pos)}</span></div><div class="wd-pron">${esc(w.pronunciation)}</div></div>
      <div class="wd-body">
        <p class="wd-mean">${esc(w.meaning)}</p>
        ${example("In conversation", w.examples.conversation)}
        <button class="wd-toggle" data-act="more" aria-expanded="${open}">${open ? "Less" : "More"}</button>
        ${open ? `<div class="wd-more">${row("Synonyms", w.synonyms.join(", "))}${row("Antonyms", w.antonyms.join(", "))}${example("In a presentation or interview", w.examples.presentation)}${row("Try it today", w.task)}</div>` : ""}
      </div>
      <div class="wd-acts">${btn("known", "I know it")}${btn("review", "Review later")}</div>
    </section>`;
  }

  function createWordCard(handlers) {
    const host = document.createElement("div");
    host.id = "pulse-word-host";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${WORD_CSS}</style><div class="t"></div>`;
    const box = shadow.querySelector(".t");
    let view = null;
    let open = false;
    let shownId = null;
    let lastHtml = "";
    let spokeAt = 0;
    let closed = false;

    async function say() {
      const slow = Date.now() - spokeAt < 4000;
      const btn = () => box.querySelector(".wd-say");
      btn()?.classList.add("on");
      await root.PulseVoice.speak(view.today.word.word, { voice: view.settings.wotdVoice, slow });
      btn()?.classList.remove("on");
      spokeAt = slow ? 0 : Date.now();
    }

    box.addEventListener("click", (e) => {
      const act = e.target.closest?.("[data-act]")?.dataset.act;
      if (!act || !view?.today?.word) return;
      if (act === "close") {
        closed = true;
        globalThis.speechSynthesis?.cancel();
        return host.remove();
      }
      if (act === "say") return say();
      if (act === "more") {
        open = !open;
        return draw();
      }
      handlers.onMark?.(act);
    });

    function draw() {
      const today = view?.today;
      if (closed || !view || view.hidden || view.settings.wotd === false || !today?.word) return host.remove();
      const nav = findSidebar();
      if (!nav || nav.getBoundingClientRect().width < 150) return host.remove();
      const above = nav.querySelector(":scope > #pulse-skills-host") || nav.querySelector(":scope > #pulse-sidebar-host");
      if (above) {
        if (host.previousElementSibling !== above) above.after(host);
      } else if (host.parentElement !== nav) nav.insertBefore(host, nav.firstChild);
      box.classList.toggle("light", pageIsLight());
      if (today.word.id !== shownId) {
        shownId = today.word.id;
        open = false;
      }
      const html = wordHtml(today, open);
      if (html !== lastHtml) {
        lastHtml = html;
        box.innerHTML = html;
      }
    }

    const iv = setInterval(() => document.visibilityState === "visible" && draw(), 15000);
    return {
      render(v) {
        view = v;
        draw();
      },
      remount: () => draw(),
      destroy() {
        clearInterval(iv);
        host.remove();
      },
    };
  }

  const SKILLS_CSS = BASE_CSS + `
  .sk { margin: 0 8px 8px; padding: 10px 11px 9px; border-radius: 11px; background: var(--bg2); border: 1px solid var(--line);
        display: flex; flex-direction: column; gap: 7px; max-height: 280px; overflow: hidden; }
  .sk-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 20px; }
  .sk-eye { min-width: 0; font-size: 9.5px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; color: var(--accent);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sk-x { flex: none; width: 22px; height: 22px; margin: -3px -4px -3px 0; display: grid; place-items: center; border-radius: 7px; color: var(--muted); }
  .sk-x:hover { background: var(--bg3); color: var(--text); }
  .sk-x svg { width: 12px; height: 12px; }
  .sk-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; margin-right: -9px; padding-right: 9px;
        scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--muted) 35%, transparent) transparent; }
  .sk-list::-webkit-scrollbar { width: 5px; }
  .sk-list::-webkit-scrollbar-track { background: transparent; }
  .sk-list::-webkit-scrollbar-thumb { border-radius: 5px; background: color-mix(in srgb, var(--muted) 35%, transparent); }
  .sk-it + .sk-it { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--line); }
  .sk-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .sk-name { flex: 1 1 auto; min-width: 0; font-size: 12.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sk-tag { flex: none; padding: 1px 6px; border-radius: 999px; font-size: 9.5px; font-weight: 700; background: var(--bg3); color: var(--muted); }
  .sk-tag.new { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--accent); }
  .sk-meta { margin-top: 1px; font-size: 10px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sk-desc { margin: 3px 0 0; font-size: 11px; line-height: 1.4; overflow-wrap: anywhere;
        display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .sk-why { margin-top: 3px; font-size: 10.5px; color: var(--muted); overflow-wrap: anywhere; }
  .sk-acts { display: flex; gap: 5px; margin-top: 6px; }
  .sk-btn { flex: 1 1 auto; min-width: 0; padding: 4px 6px; border-radius: 7px; background: var(--bg3); text-align: center; font-size: 10.5px; font-weight: 600;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sk-btn:hover { color: var(--accent); }
  .sk-btn.go { flex: 0 0 auto; color: var(--accent); }
  .sk-empty { font-size: 11px; line-height: 1.4; color: var(--muted); }
  `;

  function skillTag(it, now) {
    if (it.tag === "new") return `<span class="sk-tag new">New ${esc(root.PulseSkills?.ageLabel(it.releasedAt, now) || "")}</span>`;
    if (it.tag === "latest") return `<span class="sk-tag">Latest, ${esc(root.PulseSkills?.ageLabel(it.releasedAt, now) || "")}</span>`;
    return `<span class="sk-tag">${it.tag === "fit" ? "Fits you" : "Top pick"}</span>`;
  }

  function skillWhy(it) {
    if (it.reasons?.length) return `Matches your chats about ${esc(it.reasons.join(" and "))}`;
    if (it.tag === "new" || it.tag === "latest") return "The newest release";
    return it.official ? "Popular official pick" : "Popular community pick";
  }

  function skillsHtml(feed, now) {
    const items = feed?.items || [];
    const top = `<div class="sk-top"><span class="sk-eye">Claude skills for you</span><button class="sk-x" data-act="close" title="Close until you reload the page" aria-label="Close">${CLOSE_SVG}</button></div>`;
    if (!items.length) {
      const text = feed?.ready ? "You already have the best picks. New skills show up here the day they are released." : "Looking for new Claude skills...";
      return `<section class="sk" aria-label="Claude skills for you">${top}<div class="sk-empty">${text}</div></section>`;
    }
    const rows = items.map((it, i) => `<div class="sk-it">
        <div class="sk-head"><span class="sk-name" title="${esc(it.name)}">${esc(it.name)}</span>${skillTag(it, now)}</div>
        <div class="sk-meta">${esc(it.label)}${it.type === "plugin" ? " &middot; plugin" : ""}</div>
        <p class="sk-desc" title="${esc(it.desc)}">${esc(it.desc)}</p>
        <div class="sk-why">${skillWhy(it)}</div>
        <div class="sk-acts"><button class="sk-btn go" data-act="view" data-i="${i}" title="${esc(it.install ? `Open on GitHub. Install in Claude Code with ${it.install}` : "Open on GitHub")}">View</button><button class="sk-btn" data-act="have" data-i="${i}">I have it</button><button class="sk-btn" data-act="dismiss" data-i="${i}">Not for me</button></div>
      </div>`);
    return `<section class="sk" aria-label="Claude skills for you">${top}<div class="sk-list">${rows.join("")}</div></section>`;
  }

  function createSkillsCard(handlers) {
    const host = document.createElement("div");
    host.id = "pulse-skills-host";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${SKILLS_CSS}</style><div class="t"></div>`;
    const box = shadow.querySelector(".t");
    let view = null;
    let lastHtml = "";
    let closed = false;
    const gone = new Set();

    box.addEventListener("click", (e) => {
      const btn = e.target.closest?.("[data-act]");
      if (btn?.dataset.act === "close") {
        closed = true;
        return host.remove();
      }
      const it = btn && shownItems()[Number(btn.dataset.i)];
      if (!it) return;
      if (btn.dataset.act !== "view") {
        gone.add(it.id);
        draw();
      }
      handlers.onAct?.(btn.dataset.act, it);
    });

    function shownItems() {
      return (view?.skills?.items || []).filter((it) => !gone.has(it.id));
    }

    function draw() {
      if (closed || !view || view.hidden || view.settings.skills === false) return host.remove();
      const feed = view.skills;
      if (!feed && !navigator.onLine) return host.remove();
      const nav = findSidebar();
      if (!nav || nav.getBoundingClientRect().width < 150) return host.remove();
      const usage = nav.querySelector(":scope > #pulse-sidebar-host");
      if (usage) {
        if (host.previousElementSibling !== usage) usage.after(host);
      } else if (host.parentElement !== nav) nav.insertBefore(host, nav.firstChild);
      box.classList.toggle("light", pageIsLight());
      const html = skillsHtml(feed && { ...feed, items: shownItems() }, Date.now());
      if (html !== lastHtml) {
        lastHtml = html;
        box.innerHTML = html;
      }
    }

    const iv = setInterval(() => document.visibilityState === "visible" && draw(), 15000);
    return {
      render(v) {
        if (v.skills !== view?.skills) gone.clear();
        view = v;
        draw();
      },
      remount: () => draw(),
      destroy() {
        clearInterval(iv);
        host.remove();
      },
    };
  }

  root.PulseOverlay = { create, createSidebarCard, createWordCard, createSkillsCard, heavyInfo, pageIsLight, ACCENT };
})(globalThis);
