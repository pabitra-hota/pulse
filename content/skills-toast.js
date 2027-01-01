/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
(() => {
  "use strict";

  const SK = globalThis.PulseSkills;
  if (!SK || /(^|\.)claude\.ai$/.test(location.hostname)) return;

  const TOKEN = {};
  globalThis.__pulseSkillsToast = TOKEN;
  const alive = () => globalThis.__pulseSkillsToast === TOKEN && !!chrome.runtime?.id;

  const SEEN = "pulse:skills-seen";
  const SETTINGS = "pulse:settings";
  const FEED = "pulse:skills-feed";
  const SHOW_AFTER_MS = 2500;
  const SHOWN_ITEMS = 2;
  const SITE_SUFFIX = /\s*[-|]\s*(ChatGPT|Google Gemini|Gemini|Grok|DeepSeek|Qwen[\w\s]*)\s*$/i;
  const GENERIC_TITLE = /^(chatgpt|google gemini|gemini|grok|deepseek|qwen[\w\s]*|new chat|untitled)$/i;

  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .t { --bg: rgba(20,22,30,.96); --bg2: rgba(255,255,255,.07); --bg3: rgba(255,255,255,.12); --line: rgba(255,255,255,.1); --text: #e9ebf2; --muted: #8b91a5;
       --accent: #5b8cff; --shadow: 0 12px 36px rgba(0,0,0,.35);
       font: 12.5px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--text); -webkit-font-smoothing: antialiased; }
  .t.light { --bg: rgba(255,255,255,.98); --bg2: rgba(20,24,40,.05); --bg3: rgba(20,24,40,.1); --line: rgba(20,24,40,.12); --text: #1b1f2b; --muted: #687085;
       --accent: #3461f5; --shadow: 0 12px 36px rgba(20,24,40,.16); }
  button { all: unset; box-sizing: border-box; cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 8px; }
  .card { position: fixed; right: 16px; bottom: 24px; z-index: 2147483000; width: 300px; max-height: min(300px, calc(100vh - 120px)); display: flex; flex-direction: column; gap: 8px;
          padding: 12px; border-radius: 14px; background: var(--bg); border: 1px solid var(--line); box-shadow: var(--shadow);
          backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .eye { font-size: 10px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; color: var(--accent); }
  .x { flex: none; width: 24px; height: 24px; margin: -4px -4px -4px 0; display: grid; place-items: center; border-radius: 7px; color: var(--muted); }
  .x svg { width: 12px; height: 12px; }
  .x:hover { background: var(--bg2); color: var(--text); }
  .list { overflow-y: auto; overscroll-behavior: contain; margin-right: -10px; padding-right: 10px;
          scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--muted) 35%, transparent) transparent; }
  .list::-webkit-scrollbar { width: 5px; }
  .list::-webkit-scrollbar-track { background: transparent; }
  .list::-webkit-scrollbar-thumb { border-radius: 5px; background: color-mix(in srgb, var(--muted) 35%, transparent); }
  .it + .it { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--line); }
  .head { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .name { flex: 1 1 auto; min-width: 0; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tag { flex: none; padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 700; background: var(--bg3); color: var(--muted); }
  .tag.new { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--accent); }
  .meta { font-size: 10.5px; color: var(--muted); }
  .desc { margin: 3px 0 0; font-size: 11.5px; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .why { margin-top: 2px; font-size: 11px; color: var(--muted); }
  .acts { display: flex; gap: 5px; margin-top: 6px; }
  .btn { flex: 1; min-width: 0; padding: 5px 6px; border-radius: 8px; background: var(--bg2); text-align: center; font-size: 11px; font-weight: 600;
         white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .btn:hover { color: var(--accent); }
  .btn.go { color: var(--accent); }
  .foot { display: flex; justify-content: flex-end; }
  .later { font-size: 11px; color: var(--muted); }
  .later:hover { color: var(--text); }
  `;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function send(msg) {
    if (!alive()) return Promise.resolve(null);
    return chrome.runtime.sendMessage(msg).catch(() => null);
  }

  function localDate(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function pageIsLight() {
    const bg = getComputedStyle(document.body || document.documentElement).backgroundColor;
    const m = bg.match(/\d+(\.\d+)?/g);
    if (!m || (m.length === 4 && +m[3] === 0)) return !matchMedia("(prefers-color-scheme: dark)").matches;
    const [r, g, b] = m.map(Number);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
  }

  function chatTitle() {
    const t = document.title.replace(SITE_SUFFIX, "").trim();
    return t && !GENERIC_TITLE.test(t) ? t : null;
  }

  let host = null;
  let box = null;
  let items = [];
  let signature = "";
  let lastTitle = null;

  function remove() {
    host?.remove();
    host = box = null;
  }

  async function remember(patch) {
    const seen = (await chrome.storage.local.get(SEEN))[SEEN] || {};
    await chrome.storage.local.set({ [SEEN]: { ...seen, ...patch } });
  }

  function tagHtml(it) {
    if (it.tag === "new") return `<span class="tag new">New ${esc(SK.ageLabel(it.releasedAt))}</span>`;
    if (it.tag === "latest") return `<span class="tag">Latest, ${esc(SK.ageLabel(it.releasedAt))}</span>`;
    return `<span class="tag">${it.tag === "fit" ? "Fits you" : "Top pick"}</span>`;
  }

  function whyText(it) {
    if (it.reasons?.length) return `Matches your chats about ${it.reasons.join(" and ")}`;
    if (it.tag === "new" || it.tag === "latest") return "The newest release";
    return it.official ? "Popular official pick" : "Popular community pick";
  }

  function draw() {
    if (!items.length) return remove();
    if (!host) {
      host = document.createElement("div");
      host.id = "pulse-skills-toast";
      const shadow = host.attachShadow({ mode: "closed" });
      shadow.innerHTML = `<style>${CSS}</style><div class="t"></div>`;
      box = shadow.querySelector(".t");
      box.addEventListener("click", onClick);
      document.documentElement.appendChild(host);
    }
    box.classList.toggle("light", pageIsLight());
    box.innerHTML = `<section class="card" role="dialog" aria-label="Claude skills for you">
      <div class="top"><span class="eye">Claude skills for you</span><button class="x" data-act="close" title="Close" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button></div>
      <div class="list">${items.map((it, i) => `<div class="it">
        <div class="head"><span class="name" title="${esc(it.name)}">${esc(it.name)}</span>${tagHtml(it)}</div>
        <div class="meta">${esc(it.label)}${it.type === "plugin" ? " &middot; plugin" : ""}</div>
        <p class="desc" title="${esc(it.desc)}">${esc(it.desc)}</p>
        <div class="why">${esc(whyText(it))}</div>
        <div class="acts"><button class="btn go" data-act="view" data-i="${i}" title="${esc(it.install ? `Open on GitHub. Install in Claude Code with ${it.install}` : "Open on GitHub")}">View</button><button class="btn" data-act="have" data-i="${i}">I have it</button><button class="btn" data-act="dismiss" data-i="${i}">Not for me</button></div>
      </div>`).join("")}</div>
      <div class="foot"><button class="later" data-act="later">Hide for today</button></div>
    </section>`;
  }

  function onClick(e) {
    const btn = e.target.closest?.("[data-act]");
    if (!btn || !alive()) return;
    const act = btn.dataset.act;
    if (act === "close") {
      remember({ [location.hostname]: signature });
      return remove();
    }
    if (act === "later") {
      remember({ hiddenOn: localDate() });
      return remove();
    }
    const it = items[Number(btn.dataset.i)];
    if (!it) return;
    if (act === "view") {
      send({ type: "pulse:open-url", url: it.url });
      remember({ [location.hostname]: signature });
      return remove();
    }
    send({ type: "pulse:skills-mark", id: it.id, act });
    items = items.filter((x) => x !== it);
    if (!items.length) remember({ [location.hostname]: signature });
    draw();
  }

  async function consider(feed) {
    if (!alive()) return;
    const list = (feed?.items || []).slice(0, SHOWN_ITEMS);
    if (!list.length) return;
    const sig = list.map((it) => it.id).join("|");
    const r = await chrome.storage.local.get([SEEN, SETTINGS]);
    if (r[SETTINGS]?.skills === false) return remove();
    const seen = r[SEEN] || {};
    if (seen.hiddenOn === localDate() || seen[location.hostname] === sig) return;
    if (host && sig === signature) return;
    signature = sig;
    items = list;
    draw();
  }

  function noteTitle() {
    const t = chatTitle();
    if (!t || t === lastTitle) return;
    lastTitle = t;
    send({ type: "pulse:skills-title", title: t });
  }

  async function start() {
    const r = await send({ type: "pulse:skills-get", reason: "ai-site" });
    if (r?.feed) consider(r.feed);
    noteTitle();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (!alive()) return;
    if (area === "local" && changes[FEED]?.newValue) consider(changes[FEED].newValue);
    if (area === "local" && changes[SETTINGS]?.newValue?.skills === false) remove();
  });
  window.addEventListener("online", () => alive() && send({ type: "pulse:skills-get", reason: "online" }));
  setInterval(() => alive() && document.visibilityState === "visible" && noteTitle(), 30000);
  setTimeout(start, SHOW_AFTER_MS);
})();
