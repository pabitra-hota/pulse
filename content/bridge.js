/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — content-script bridge (isolated world on claude.ai).
 *
 *  hook events ─▶ fast usage refresh ─▶ service worker (normalise, store, badge)
 *                                   └─▶ per-chat / per-model cost attribution
 *  chrome.storage changes ─▶ meter + sidebar card render
 *  meter actions ─▶ export / fork (Claude, ChatGPT, Gemini, Grok)
 */
(() => {
  "use strict";

  const { PulseApi: Api, PulseUsage: U, PulseTranscript: T, PulseOverlay: O, PulseComposer: C, PulseFormat: F, PulseWords: W } = globalThis;

  // A fresh injection (after an extension update) replaces older copies in this world.
  const TOKEN = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  globalThis.__pulseToken = TOKEN;
  const alive = () => globalThis.__pulseToken === TOKEN && !!chrome.runtime?.id;

  const K = {
    state: "pulse:state",
    costs: "pulse:costs",
    settings: "pulse:settings",
    org: "pulse:org",
    handoff: "pulse:handoff",
    wotd: "pulse:wotd-today",
    skills: "pulse:skills-feed",
  };
  const DEFAULT_SETTINGS = { overlay: true, meterStyle: "docked", sidebar: true, warnAt: 75, dangerAt: 90, overlayPos: null, wotd: true, wotdVoice: "", skills: true };

  // Gaps between post-reply refreshes: dense while claude.ai usually updates (first ~4s),
  // then backing off (cumulative ≈ 0.3, 0.8, 1.4, 2.1, 2.9, 3.8, 5.3, 8.3, 14, 26, 46s).
  // Stops as soon as the number moves, so a typical reply costs 3–6 small GETs.
  const SETTLE_GAPS = [300, 500, 600, 700, 800, 900, 1500, 3000, 6000, 12000, 20000];
  const HANDOFF_FRESH_MS = 3 * 60e3;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.debug("[pulse]", ...a);

  let state = null;
  let costs = {};
  let settings = { ...DEFAULT_SETTINGS };
  let cachedOrg = null;
  let activeOrg = null;
  let lastModelId = null;
  let overlay = null;
  let sidebar = null;
  let wordCard = null;
  let wordToday = null;
  let skillsCard = null;
  let skillsFeed = null;

  // ───────────────────────── messaging ─────────────────────────
  function send(msg) {
    if (!alive()) return Promise.resolve(null);
    return chrome.runtime.sendMessage(msg).catch(() => null);
  }

  function cookieOrg() {
    const m = document.cookie.match(/(?:^|;\s*)lastActiveOrg=([0-9a-f-]{36})/i);
    return m ? m[1] : null;
  }

  /** The conversation id is the last UUID in the path (covers /chat/<id> and /project/<p>/chat/<id>). */
  function currentConvId() {
    const m = location.pathname.match(/\/chat\/([0-9a-f-]{36})/i);
    return m ? m[1] : null;
  }

  /** The model the next message will use: the model picker's label, else the last request's model. */
  function currentModel() {
    const el = document.querySelector('[data-testid="model-selector-dropdown"]');
    const txt = el?.textContent?.trim();
    if (txt) return F.prettyModel(txt) || txt.slice(0, 24);
    return lastModelId ? F.prettyModel(lastModelId) : null;
  }

  // ───────────────────────── organisation info (name + plan) ─────────────────────────
  let orgList = null, orgListAt = 0;
  async function orgMetaFor(uuid) {
    if (!orgList || Date.now() - orgListAt > 60 * 60e3) {
      orgListAt = Date.now();
      orgList = await Api.getJson(location.origin, "/api/organizations").catch(() => orgList);
    }
    const o = Array.isArray(orgList) ? orgList.find((x) => x?.uuid === uuid) || (uuid ? null : orgList[0]) : null;
    return o ? { uuid: o.uuid, name: o.name || null, plan: U.planOf(o) } : null;
  }

  // ───────────────────────── usage refresh ─────────────────────────
  let inflight = null;
  let lastFetchAt = 0;
  let backoffUntil = 0;

  /** Fetch usage once (de-duplicated). Resolves to normalised usage or null. */
  function refresh(reason) {
    if (!alive()) return Promise.resolve(null);
    if (inflight) return inflight;
    if (Date.now() < backoffUntil) return Promise.resolve(null);

    inflight = (async () => {
      try {
        const res = await Api.fetchUsage(location.origin, { preferredOrg: activeOrg || cookieOrg(), cachedOrg });
        if (res.org?.uuid && res.org.uuid !== cachedOrg) {
          cachedOrg = res.org.uuid;
          chrome.storage.local.set({ [K.org]: cachedOrg }).catch(() => {});
        }
        const orgMeta = await orgMetaFor(res.org?.uuid);
        await send({ type: "pulse:reading", ok: true, raw: res.raw, org: res.org, orgMeta, source: reason });
        return U.normalizeUsage(res.raw);
      } catch (e) {
        if (e.code === "rate-limited") backoffUntil = Date.now() + 30000;
        const orgMeta = e.code === "unavailable" ? await orgMetaFor(activeOrg || cookieOrg() || cachedOrg) : null;
        await send({ type: "pulse:reading", ok: false, code: e.code || "error", message: e.message, orgMeta, source: reason });
        return null;
      } finally {
        lastFetchAt = Date.now();
        inflight = null;
      }
    })();
    return inflight;
  }

  const sessionPct = (norm) => U.primaryWindow(norm?.windows)?.pct ?? null;
  const weeklyPct = (norm) => norm?.windows?.find((w) => w.id === "seven_day")?.pct ?? null;

  // ───────────────────────── reply tracking ─────────────────────────
  const streams = new Map();

  function onStart(ev) {
    activeOrg = ev.org || activeOrg;
    if (ev.model) lastModelId = ev.model;
    const s = { id: ev.id, convId: ev.convId, model: ev.model ? F.prettyModel(ev.model) : currentModel(), base: sessionPct(state), baseW: weeklyPct(state), ended: false };
    streams.set(ev.id, s);
    // A fresh baseline right as the request goes out (the server counts after the reply).
    refresh("reply-start").then((n) => {
      if (n && !s.ended) {
        s.base = sessionPct(n);
        s.baseW = weeklyPct(n);
      }
    });
  }

  async function onEnd(ev) {
    const s = streams.get(ev.id) || { id: ev.id, convId: ev.convId, model: currentModel(), base: sessionPct(state), baseW: weeklyPct(state) };
    s.ended = true;
    streams.delete(ev.id);

    let after = null, afterW = null;
    for (const gap of SETTLE_GAPS) {
      await sleep(gap);
      if (!alive()) return;
      if (inflight) await inflight; // don't stack requests
      const n = await refresh("reply-end");
      if (!n) continue;
      after = sessionPct(n);
      afterW = weeklyPct(n);
      if (s.base == null || (after != null && after > s.base)) break;
    }
    if (s.base == null || after == null || !s.convId) return;
    const delta = Math.max(0, after - s.base);
    const deltaW = s.baseW != null && afterW != null ? Math.max(0, afterW - s.baseW) : null;
    log("reply cost", { convId: s.convId, delta, deltaW, model: s.model });
    send({ type: "pulse:cost", convId: s.convId, delta, deltaW, model: s.model, title: chatTitle(), at: Date.now() });
  }

  let limitHitAt = 0;
  /** After a limit event, the next reading under 100% means the window reset. */
  const usageRecovered = () => {
    const w = state?.windows || [];
    return state?.updatedAt > limitHitAt + 60e3 && w.length > 0 && w.every((x) => x.pct < 100);
  };

  /** claude.ai's own usage page loaded fresh numbers (including reset grants): use them. */
  async function onPageUsage(d) {
    const orgMeta = await orgMetaFor(d.org).catch(() => null);
    send({ type: "pulse:reading", ok: true, raw: d.raw, org: { uuid: d.org }, orgMeta, source: "usage-page" });
  }

  async function onResetUsed() {
    send({ type: "pulse:reset-used" });
    for (const gap of [1500, 3500, 10000]) {
      await sleep(gap);
      if (!alive()) return;
      if (inflight) await inflight;
      await refresh("reset-used");
    }
  }

  function onLimit(ev) {
    const l = ev.limit || {};
    if (/exceed/i.test(String(l.type || ""))) {
      limitHitAt = Date.now();
      send({ type: "pulse:limit-hit", resetsAt: U.toMs(l.resetsAt ?? l.resets_at) });
      render();
    }
    refresh("limit-event");
  }

  function chatTitle() {
    const t = document.title.replace(/\s*[-–—|]\s*Claude\s*$/i, "").trim();
    return t && t.toLowerCase() !== "claude" ? t.slice(0, 120) : null;
  }

  function onWindowMessage(e) {
    if (!alive()) return teardown();
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data;
    if (!d || d.__pulse !== 1 || typeof d.kind !== "string") return;
    if (d.kind === "start") onStart(d);
    else if (d.kind === "end") onEnd(d);
    else if (d.kind === "limit") onLimit(d);
    else if (d.kind === "usage" && d.raw && typeof d.raw === "object") onPageUsage(d);
    else if (d.kind === "reset-used") onResetUsed();
    else if (d.kind === "skills" && d.data && typeof d.data === "object") onPageSkills(d);
  }

  // ───────────────────────── export & fork ─────────────────────────
  async function loadConversation(convId) {
    let org = activeOrg || cookieOrg() || cachedOrg;
    if (!org) {
      const orgs = await Api.getJson(location.origin, "/api/organizations").catch(() => null);
      org = Array.isArray(orgs) && orgs[0]?.uuid;
    }
    if (!org) throw new Error("Couldn't find your claude.ai organisation. Refresh the page and try again.");
    try {
      return await Api.getJson(location.origin, `/api/organizations/${org}/chat_conversations/${convId}?tree=True&rendering_mode=messages&render_all_tools=true`);
    } catch (e) {
      if (e.status === 404 || e.status === 403) throw new Error("claude.ai didn't return this chat. Make sure it has finished loading.");
      throw new Error(`Couldn't load the chat (${e.message}).`);
    }
  }

  function saveToLibrary(convId, conv) {
    const md = T.toMarkdown(conv, { url: location.href });
    send({ type: "pulse:library-add", entry: { convId, title: conv.name || "Untitled", markdown: md, at: Date.now() } });
    return md;
  }

  async function exportChat() {
    const convId = currentConvId();
    if (!convId) throw new Error("Open a chat to export it.");
    const conv = await loadConversation(convId);
    const md = saveToLibrary(convId, conv);
    C.downloadText(`${T.safeFilename(conv.name)}.md`, md);
    overlay?.toast("Exported to Markdown and saved in the Pulse library.");
  }

  /** Build a fork and open it in `dest` (claude | chatgpt | gemini | grok | deepseek | qwen). */
  async function forkChat(dest, { selection } = {}) {
    const convId = currentConvId();
    if (!convId) throw new Error("Open a chat to fork it.");
    if (!C.SITES[dest]) throw new Error("Unknown destination.");
    const conv = await loadConversation(convId);
    const draft = C.composerText(C.findComposer("claude"));
    const fork = T.toFork(conv, { selection, draft, dest });
    saveToLibrary(convId, conv);
    try {
      await navigator.clipboard.writeText(fork.text); // safety net if the paste is blocked
    } catch {}
    await chrome.storage.local.set({
      [K.handoff]: { dest, text: fork.text, fileText: fork.fileText, filename: fork.filename, title: fork.title, mode: fork.mode, tokens: fork.tokens, fullTokens: fork.fullTokens, compacted: fork.compacted, at: Date.now() },
    });
    log("fork", { dest, mode: fork.mode, chars: fork.text.length, tokens: fork.tokens, fullTokens: fork.fullTokens, compacted: fork.compacted, file: !!fork.fileText });
    if (dest === "claude") location.assign("/new");
    else {
      const r = await send({ type: "pulse:open-url", url: C.SITES[dest].home });
      if (!r?.ok) throw new Error("Couldn't open the destination tab.");
      overlay?.toast(`Fork opened in ${T.AI_NAMES[dest] || dest}${C.savings(fork) ? ` · ${C.savings(fork)}` : ""}.`);
    }
  }

  async function consumePendingHandoff() {
    if (!C.SITES.claude.blank(location.pathname)) return;
    const r = await chrome.storage.local.get(K.handoff);
    const h = r[K.handoff];
    if (!h?.text || (h.dest && h.dest !== "claude") || Date.now() - h.at > HANDOFF_FRESH_MS) return;
    await chrome.storage.local.remove(K.handoff); // claim it: exactly-once
    await C.deliver("claude", h);
  }

  // ───────────────────────── UI ─────────────────────────
  const isAuthPage = () => /^\/(login|logout|oauth|magic-link)/.test(location.pathname);

  function render() {
    if (!alive()) return;
    const v = { state, costs, settings, convId: currentConvId(), hidden: isAuthPage(), model: currentModel(), limitHit: Date.now() - limitHitAt < 5 * 3600e3 && !usageRecovered(), today: wordToday, skills: skillsFeed };
    overlay?.render(v);
    sidebar?.render(v);
    skillsCard?.render(v);
    wordCard?.render(v);
  }

  let wordRequest = null;
  function ensureWord() {
    if (!alive() || settings.wotd === false || wordRequest) return;
    if (wordToday?.word && wordToday.date === W.localDate()) return;
    wordRequest = send({ type: "pulse:wotd-get" })
      .then((r) => {
        if (r?.today?.word) {
          wordToday = r.today;
          render();
        }
      })
      .finally(() => (wordRequest = null));
  }

  function markWord(status) {
    send({ type: "pulse:wotd-mark", status }).then((r) => {
      if (r?.today?.word) {
        wordToday = r.today;
        render();
      }
    });
  }

  function onOnline() {
    if (!alive()) return teardown();
    send({ type: "pulse:wotd-online" });
    ensureSkills("online", true);
  }

  const SKILLS_ASK_MS = 60e3;
  let skillsAskedAt = 0;
  function ensureSkills(reason = "open", force = false) {
    if (!alive() || settings.skills === false) return;
    if (!force && Date.now() - skillsAskedAt < SKILLS_ASK_MS) return;
    skillsAskedAt = Date.now();
    send({ type: "pulse:skills-get", reason }).then((r) => {
      if (r?.feed) {
        skillsFeed = r.feed;
        render();
      }
    });
  }

  function onSkill(act, item) {
    if (act === "view") return send({ type: "pulse:open-url", url: item.url });
    send({ type: "pulse:skills-mark", id: item.id, act }).then((r) => {
      if (r?.feed) {
        skillsFeed = r.feed;
        render();
      }
    });
  }

  function onPageSkills(d) {
    const names = globalThis.PulseSkills?.namesFromJson(d.data) || [];
    if (names.length) send({ type: "pulse:skills-installed", names });
  }

  async function saveSetting(patch) {
    settings = { ...settings, ...patch };
    const r = await chrome.storage.local.get(K.settings);
    await chrome.storage.local.set({ [K.settings]: { ...DEFAULT_SETTINGS, ...(r[K.settings] || {}), ...patch } });
  }

  function mountUI() {
    document.getElementById("pulse-overlay-host")?.remove(); // leftovers from an older copy
    document.getElementById("pulse-sidebar-host")?.remove();
    document.getElementById("pulse-word-host")?.remove();
    document.getElementById("pulse-skills-host")?.remove();
    overlay = O.create({
      onRefresh: () => refresh("manual"),
      onExport: exportChat,
      onFork: forkChat,
      onOpenUrl: (url) => send({ type: "pulse:open-url", url }),
      onOpenSettings: () => send({ type: "pulse:open-popup" }),
      onTipSeen: () => saveSetting({ forkTipSeen: true }),
      onMove: (pos) => saveSetting({ overlayPos: pos }),
    });
    sidebar = O.createSidebarCard({ onClick: () => send({ type: "pulse:open-popup" }) });
    skillsCard = O.createSkillsCard({ onAct: onSkill });
    wordCard = O.createWordCard({ onMark: markWord });
    render();
  }

  // SPA navigation & composer rebuilds: re-render on URL change, re-dock when the page reshuffles.
  let lastPath = location.pathname;
  let remountQueued = false;
  const pageObserver = new MutationObserver(() => {
    if (!alive()) return teardown();
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      render();
      consumePendingHandoff();
      return;
    }
    if (remountQueued) return;
    remountQueued = true;
    // Throttled: streaming replies mutate the DOM constantly.
    setTimeout(() => {
      remountQueued = false;
      if (!alive() || isAuthPage()) return;
      const model = currentModel();
      if (model !== lastModelShown) {
        lastModelShown = model;
        return render();
      }
      if (settings.overlay) overlay?.remount(); // cheap when nothing moved; re-docks after composer rebuilds
      if (settings.sidebar && !document.getElementById("pulse-sidebar-host")) sidebar?.remount();
      if (settings.skills !== false && !document.getElementById("pulse-skills-host")) skillsCard?.remount();
      if (settings.wotd !== false && !document.getElementById("pulse-word-host")) wordCard?.remount();
    }, 400);
  });
  let lastModelShown = null;

  // ───────────────────────── lifecycle ─────────────────────────
  function onStorage(changes, area) {
    if (area !== "local" || !alive()) return;
    if (changes[K.state]) state = changes[K.state].newValue || null;
    if (changes[K.costs]) costs = changes[K.costs].newValue || {};
    if (changes[K.settings]) settings = { ...DEFAULT_SETTINGS, ...(changes[K.settings].newValue || {}) };
    if (changes[K.wotd]) wordToday = changes[K.wotd].newValue || null;
    if (changes[K.skills]) skillsFeed = changes[K.skills].newValue || null;
    if (changes[K.state] || changes[K.costs] || changes[K.settings] || changes[K.wotd] || changes[K.skills]) render();
    if (changes[K.settings]) {
      ensureWord();
      ensureSkills("settings");
    }
  }

  function onRuntimeMessage(msg, _sender, sendResponse) {
    if (!alive()) return;
    switch (msg?.type) {
      case "pulse:fetch":
        refresh(msg.reason || "background").then((n) => sendResponse({ handled: true, ok: !!n }));
        return true;
      case "pulse:export":
        exportChat().then(
          () => sendResponse({ ok: true }),
          (e) => {
            overlay?.toast(e.message);
            sendResponse({ ok: false, error: e.message });
          }
        );
        return true;
      case "pulse:fork":
        if (msg.dest) {
          forkChat(msg.dest).then(
            () => sendResponse({ ok: true }),
            (e) => {
              overlay?.toast(e.message);
              sendResponse({ ok: false, error: e.message });
            }
          );
          return true;
        }
        if (!currentConvId()) overlay?.toast("Open a chat to fork it.");
        else overlay?.openMenu();
        sendResponse({ ok: true });
        return;
      case "pulse:ping":
        sendResponse({ ok: true, convId: currentConvId(), title: chatTitle() });
        return;
    }
  }

  function onVisible() {
    if (!alive()) return teardown();
    if (document.visibilityState === "visible" && Date.now() - lastFetchAt > 15000) refresh("visible");
    if (document.visibilityState === "visible") {
      ensureWord();
      ensureSkills("visible");
    }
  }

  function teardown() {
    window.removeEventListener("message", onWindowMessage);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
    window.removeEventListener("online", onOnline);
    clearInterval(dayCheck);
    pageObserver.disconnect();
    overlay?.destroy();
    sidebar?.destroy();
    wordCard?.destroy();
    skillsCard?.destroy();
    overlay = sidebar = wordCard = skillsCard = null;
    try {
      chrome.storage.onChanged.removeListener(onStorage);
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch {}
  }

  let dayCheck = null;

  async function init() {
    const r = await chrome.storage.local.get([K.state, K.costs, K.settings, K.org, K.wotd, K.skills]);
    state = r[K.state] || null;
    costs = r[K.costs] || {};
    settings = { ...DEFAULT_SETTINGS, ...(r[K.settings] || {}) };
    cachedOrg = r[K.org] || null;
    wordToday = r[K.wotd] || null;
    skillsFeed = r[K.skills] || null;

    window.addEventListener("message", onWindowMessage);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("online", onOnline);
    dayCheck = setInterval(() => document.visibilityState === "visible" && ensureWord(), 60e3);
    chrome.storage.onChanged.addListener(onStorage);
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
    pageObserver.observe(document.documentElement, { childList: true, subtree: true });

    mountUI();
    ensureWord();
    ensureSkills("page-load", true);
    consumePendingHandoff();
    refresh("page-load");
  }

  init().catch((e) => console.warn("[pulse] init failed", e));
})();
