/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — service worker. The single source of truth:
 * normalises readings, holds values from going backwards, forecasts, keeps
 * history and per-chat costs, drives the badge, alarms and notifications.
 */
importScripts("/lib/usage.js", "/lib/forecast.js", "/lib/history.js", "/lib/api.js", "/lib/format.js", "/lib/wotd.js", "/lib/wordpack.js", "/lib/skills.js");

const U = self.PulseUsage;
const Fc = self.PulseForecast;
const H = self.PulseHistory;
const Api = self.PulseApi;
const Fmt = self.PulseFormat;
const W = self.PulseWords;
const WP = self.PulseWordPack;
const SK = self.PulseSkills;

const K = {
  state: "pulse:state",
  history: "pulse:history",
  costs: "pulse:costs",
  settings: "pulse:settings",
  notified: "pulse:notified",
  org: "pulse:org",
  library: "pulse:library",
};
const DEFAULT_SETTINGS = { overlay: true, meterStyle: "docked", sidebar: true, hop: true, autocorrect: true, notify: true, warnAt: 75, dangerAt: 90, resetPing: true, overlayPos: null, wotd: true, wotdVoice: "", skills: true };
// Tabs Pulse may open on request from its own UI (fork destinations + claude.ai pages).
const OPENABLE = [/^https:\/\/claude\.ai\//, /^https:\/\/github\.com\//, /^https:\/\/chatgpt\.com\/$/, /^https:\/\/gemini\.google\.com\/app$/, /^https:\/\/grok\.com\/$/, /^https:\/\/chat\.deepseek\.com\/$/, /^https:\/\/chat\.qwen\.ai\/$/];
/** The other AI sites Pulse can carry chats from/to (content/hop.js runs there). */
const AI_SITES = ["https://chatgpt.com/*", "https://chat.openai.com/*", "https://gemini.google.com/*", "https://grok.com/*", "https://chat.deepseek.com/*", "https://chat.qwen.ai/*"];
const AI_ORIGIN = /^https:\/\/(chatgpt\.com|chat\.openai\.com|gemini\.google\.com|grok\.com|chat\.deepseek\.com|chat\.qwen\.ai)\//;
const AI_SITE_MESSAGES = new Set(["pulse:library-add", "pulse:open-url", "pulse:skills-get", "pulse:skills-mark", "pulse:skills-title"]);
const POLL_ALARM = "pulse:poll";
const FRESH_MS = 25000;
const MAX_COST_CHATS = 200;
const MAX_LIBRARY = 50;
const CLAUDE = "https://claude.ai";

const SOFT_ERRORS = new Set(["rate-limited", "network", "http", "server", "error"]);
const WARNINGS = {
  "rate-limited": "claude.ai is rate-limiting usage checks. Retrying shortly.",
  server: "claude.ai is having trouble right now. Showing your last reading.",
};

// ── diagnostics: a small ring log of what Pulse did (never chat content) ──
const diagLog = [];
function diag(event, data) {
  diagLog.push({ t: new Date().toISOString(), event, ...(data || {}) });
  if (diagLog.length > 150) diagLog.splice(0, diagLog.length - 150);
  chrome.storage.session?.set({ "pulse:diag": diagLog }).catch(() => {});
}
chrome.storage.session?.get("pulse:diag").then((r) => {
  if (Array.isArray(r?.["pulse:diag"])) diagLog.unshift(...r["pulse:diag"].slice(-150));
}).catch(() => {});

// ───────────────────────── helpers ─────────────────────────
let queue = Promise.resolve();
/** Serialise read-modify-write work on storage. */
function serial(fn) {
  const p = queue.then(fn);
  queue = p.catch((e) => console.warn("[pulse]", e));
  return p;
}

async function get(key, fallback) {
  const r = await chrome.storage.local.get(key);
  return r[key] ?? fallback;
}

async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await get(K.settings, {})) };
}

// ───────────────────────── ingest ─────────────────────────
async function ingest(msg) {
  const now = Date.now();
  const prev = await get(K.state, null);

  diag("reading", msg.ok ? { source: msg.source, keys: Object.keys(msg.raw || {}).slice(0, 20) } : { source: msg.source, code: msg.code, message: msg.message });
  const orgMeta = msg.orgMeta || prev?.org || null;
  if (!msg.ok) {
    let code = msg.code || "error";
    if (code === "unavailable" && orgMeta?.plan === "Free") code = "free-plan";
    let next;
    if (SOFT_ERRORS.has(code) && prev?.windows?.length) {
      // Keep showing the last good numbers; just note the hiccup.
      next = { ...prev, warning: WARNINGS[code] || "Couldn't reach claude.ai. Showing your last reading.", checkedAt: now };
    } else {
      next = { ...(prev || {}), status: code, message: msg.message || "", org: orgMeta, checkedAt: now, windows: code === "signed-out" ? [] : prev?.windows || [] };
    }
    await chrome.storage.local.set({ [K.state]: next });
    updateBadge(next);
    return next;
  }

  const norm = U.normalizeUsage(msg.raw);
  if (!norm.windows.length && !norm.extra) {
    const next = { ...(prev || {}), status: orgMeta?.plan === "Free" ? "free-plan" : "unavailable", org: orgMeta, windows: [], checkedAt: now };
    await chrome.storage.local.set({ [K.state]: next });
    updateBadge(next);
    return next;
  }

  const byGrant = U.clearedByGrants(prev?.grants, norm.grants, now);
  const cleared = byGrant || (now - resetUsedAt < RESET_TRUST_MS ? "all" : null);
  if (byGrant) {
    diag("reset-used", { cleared });
    followUpAfterReset();
  }
  const windows = U.mergeMonotonic(prev?.status === "ok" ? prev.windows : [], norm.windows, now, undefined, { cleared });
  const oldHistory = await get(K.history, []);
  const history = H.append(oldHistory, windows, now);
  const historyChanged = history.length !== oldHistory.length || history[history.length - 1] !== oldHistory[oldHistory.length - 1];
  for (const w of windows) {
    const from = w.resetsAt && w.lenMs ? w.resetsAt - w.lenMs : now - 12 * 3600e3;
    w.forecast = Fc.forecast(w, H.series(history, w.id, from), now);
  }

  const next = {
    status: "ok",
    windows,
    extra: norm.extra,
    // null = this reading didn't include reset grants: keep the last known ones until they expire
    grants: norm.grants ?? (prev?.grants || []).filter((g) => g.endsAt == null || g.endsAt > now),
    org: orgMeta && msg.org?.uuid && orgMeta.uuid !== msg.org.uuid ? { ...msg.org } : orgMeta || msg.org || null,
    source: msg.source || null,
    updatedAt: now,
    checkedAt: now,
    lastReply: prev?.lastReply || null,
    warning: null,
  };
  await chrome.storage.local.set(historyChanged ? { [K.state]: next, [K.history]: history } : { [K.state]: next });
  updateBadge(next);
  scheduleResetAlarms(next);
  await maybeNotify(prev, next);
  return next;
}

async function recordCost(msg) {
  if (!msg.convId || !Number.isFinite(msg.delta)) return;
  const costs = await get(K.costs, {});
  const c = costs[msg.convId] || { total: 0, totalW: 0, replies: [], title: null };
  c.total = Math.round((c.total + msg.delta) * 10) / 10;
  if (Number.isFinite(msg.deltaW)) c.totalW = Math.round(((c.totalW || 0) + msg.deltaW) * 10) / 10;
  const reply = { d: msg.delta, t: msg.at || Date.now() };
  if (typeof msg.model === "string" && msg.model) reply.m = msg.model.slice(0, 40);
  c.replies = [...c.replies, reply].slice(-30);
  if (msg.title) c.title = msg.title;
  c.updatedAt = Date.now();
  costs[msg.convId] = c;

  const ids = Object.keys(costs);
  if (ids.length > MAX_COST_CHATS) {
    ids.sort((a, b) => (costs[a].updatedAt || 0) - (costs[b].updatedAt || 0));
    for (const id of ids.slice(0, ids.length - MAX_COST_CHATS)) delete costs[id];
  }

  const state = await get(K.state, null);
  const patch = { [K.costs]: costs };
  if (state) patch[K.state] = { ...state, lastReply: { convId: msg.convId, delta: msg.delta, at: msg.at || Date.now() } };
  await chrome.storage.local.set(patch);
}

async function addToLibrary(entry) {
  if (!entry?.markdown) return;
  const lib = (await get(K.library, [])).filter((e) => e.convId !== entry.convId);
  lib.unshift({ id: entry.convId || crypto.randomUUID(), convId: entry.convId, title: entry.title || "Untitled", source: entry.source || "claude", at: entry.at || Date.now(), chars: entry.markdown.length, markdown: entry.markdown });
  await chrome.storage.local.set({ [K.library]: lib.slice(0, MAX_LIBRARY) });
}

// ───────────────────────── badge ─────────────────────────
function updateBadge(state) {
  const prim = U.primaryWindow(state?.windows);
  if (!prim || state.status !== "ok") {
    const t = state?.status === "signed-out" ? "?" : "";
    chrome.action.setBadgeText({ text: t });
    chrome.action.setBadgeBackgroundColor({ color: "#6b7280" });
    chrome.action.setTitle({ title: state?.status === "no-tab" ? "Pulse — open claude.ai to start" : "Pulse — Claude usage" });
    return;
  }
  const worst = U.worstPct(state.windows);
  const lv = Fmt.level(worst);
  const color = lv === "danger" ? "#E5484D" : lv === "warn" ? "#E79D13" : "#3D6BFF";
  chrome.action.setBadgeText({ text: prim.pct >= 100 ? "MAX" : String(Math.round(prim.pct)) });
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeTextColor?.({ color: "#FFFFFF" });
  const lines = state.windows.map((w) => `${w.label}: ${Fmt.pct(w.pct)}${w.resetsAt ? ` · resets in ${Fmt.duration(w.resetsAt - Date.now())}` : ""}`);
  chrome.action.setTitle({ title: `Pulse\n${lines.join("\n")}` });
}

// ───────────────────────── notifications ─────────────────────────
async function maybeNotify(prev, next) {
  const settings = await getSettings();
  if (!settings.notify) return;
  const notified = await get(K.notified, {});
  const thresholds = [settings.warnAt, settings.dangerAt].filter((t) => Number.isFinite(t) && t > 0 && t <= 100).sort((a, b) => a - b);
  let changed = false;

  for (const w of next.windows) {
    const windowKey = `${w.id}:${w.resetsAt ? Math.round(w.resetsAt / 60e3) : "x"}`;
    // Highest crossed threshold only — no double ping when jumping 60→95.
    const crossed = thresholds.filter((t) => w.pct >= t).pop();
    if (crossed == null) continue;
    const key = `${windowKey}:${crossed}`;
    if (notified[key]) continue;
    notified[key] = Date.now();
    for (const t of thresholds) if (t < crossed) notified[`${windowKey}:${t}`] = Date.now();
    changed = true;
    const f = w.forecast;
    const tail = w.pct >= 100
      ? `Back ${Fmt.clock(w.resetsAt)}.`
      : f?.status === "will-hit"
        ? `At this pace you'll hit the limit around ${Fmt.clock(f.hitAt)}.`
        : w.resetsAt ? `Resets ${Fmt.clock(w.resetsAt)}.` : "";
    notify(`pulse:${key}`, `${w.label}: ${Fmt.pct(w.pct)} used`, tail);
  }

  if (changed) {
    const entries = Object.entries(notified).sort((a, b) => b[1] - a[1]).slice(0, 200);
    await chrome.storage.local.set({ [K.notified]: Object.fromEntries(entries) });
  }
}

function notify(id, title, message) {
  chrome.notifications.create(id, { type: "basic", iconUrl: "/icons/icon128.png", title, message: message || "", priority: 1 }, () => void chrome.runtime.lastError);
}

function scheduleResetAlarms(state) {
  for (const w of state.windows) {
    if (!w.resetsAt || w.resetsAt <= Date.now() || w.pct < 1) continue;
    chrome.alarms.create(`pulse:reset:${w.id}`, { when: w.resetsAt + 20000 });
  }
}

async function onResetAlarm(id) {
  const before = (await get(K.state, null))?.windows?.find((w) => w.id === id);
  await refresh("reset");
  const settings = await getSettings();
  if (settings.notify && settings.resetPing && before && before.pct >= 50) {
    notify(`pulse:reset:${id}:${Date.now()}`, `${before.label} has reset`, "You're back to full capacity.");
  }
}

// ───────────────────────── refresh orchestration ─────────────────────────
let refreshing = null;
let followUps = [];
let resetUsedAt = 0;
const RESET_TRUST_MS = 90e3;

function followUpAfterReset() {
  followUps.forEach(clearTimeout);
  followUps = [5000, 20000].map((ms) => setTimeout(() => refresh("reset-used"), ms));
}

function refresh(reason) {
  if (refreshing) return refreshing;
  refreshing = doRefresh(reason).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function doRefresh(reason) {
  diag("refresh", { reason });
  const tabs = await chrome.tabs.query({ url: `${CLAUDE}/*` });
  const ordered = tabs
    .filter((t) => !t.discarded)
    .sort((a, b) => Number(b.active) - Number(a.active) || (b.lastAccessed || 0) - (a.lastAccessed || 0));

  for (const tab of ordered) {
    try {
      const r = await chrome.tabs.sendMessage(tab.id, { type: "pulse:fetch", reason });
      if (r?.handled) return r.ok;
    } catch {
      // no live content script in this tab (e.g. opened before install) — try the next one
    }
  }

  // No responsive tab: fetch directly with the extension's host permission.
  try {
    const res = await Api.fetchUsage(CLAUDE, { cachedOrg: await get(K.org, null) });
    if (res.org?.uuid) await chrome.storage.local.set({ [K.org]: res.org.uuid });
    await serial(() => ingest({ ok: true, raw: res.raw, org: res.org, source: `background:${reason}` }));
    return true;
  } catch (e) {
    let code = e.code || "error";
    if (!tabs.length && code !== "rate-limited") code = "no-tab";
    else if (tabs.length && !SOFT_ERRORS.has(code) && code !== "signed-out" && code !== "unavailable") code = "stale-tab";
    await serial(() => ingest({ ok: false, code, message: e.message }));
    return false;
  }
}

async function injectIntoOpenTabs() {
  const manifest = chrome.runtime.getManifest();
  const [hook, main] = manifest.content_scripts;
  const tabs = await chrome.tabs.query({ url: `${CLAUDE}/*` });
  for (const t of tabs) {
    if (t.discarded) continue;
    try {
      await chrome.scripting.executeScript({ target: { tabId: t.id }, world: "MAIN", files: hook.js });
      await chrome.scripting.executeScript({ target: { tabId: t.id }, files: main.js });
    } catch (e) {
      console.debug("[pulse] inject skipped", t.id, e?.message);
    }
  }
  // "Continue elsewhere" on the other AI sites
  const hop = manifest.content_scripts.find((c) => c.js.includes("content/hop.js"));
  for (const t of hop ? await chrome.tabs.query({ url: AI_SITES }) : []) {
    if (t.discarded) continue;
    try {
      await chrome.scripting.executeScript({ target: { tabId: t.id }, files: hop.js });
    } catch (e) {
      console.debug("[pulse] inject skipped", t.id, e?.message);
    }
  }
  const skillsToast = manifest.content_scripts.find((c) => c.js.includes("content/skills-toast.js"));
  for (const t of skillsToast ? await chrome.tabs.query({ url: AI_SITES }) : []) {
    if (t.discarded) continue;
    try {
      await chrome.scripting.executeScript({ target: { tabId: t.id }, files: skillsToast.js });
    } catch (e) {
      console.debug("[pulse] inject skipped", t.id, e?.message);
    }
  }
  // Auto-correct in every AI prompt box
  const spell = manifest.content_scripts.find((c) => c.js.includes("content/autocorrect.js"));
  for (const t of spell ? await chrome.tabs.query({ url: [`${CLAUDE}/*`, ...AI_SITES] }) : []) {
    if (t.discarded) continue;
    try {
      await chrome.scripting.executeScript({ target: { tabId: t.id }, files: spell.js });
    } catch (e) {
      console.debug("[pulse] inject skipped", t.id, e?.message);
    }
  }
}

function ensureAlarm() {
  chrome.alarms.get(POLL_ALARM, (a) => {
    if (!a) chrome.alarms.create(POLL_ALARM, { periodInMinutes: 1, delayInMinutes: 0.1 });
  });
}

const WK = {
  meta: "pulse:wotd-meta",
  history: "pulse:wotd-history",
  today: "pulse:wotd-today",
  imported: "pulse:wotd-imported",
  sync: "pulse:wotd-sync",
};
const WOTD_DAY_ALARM = "pulse:wotd-day";
const WOTD_RETRY_ALARM = "pulse:wotd-retry";

let bundledWords = null;
let candidateWords = null;

async function loadPackaged(file) {
  const res = await fetch(chrome.runtime.getURL(file));
  return res.json();
}

async function wordBank() {
  bundledWords ||= await loadPackaged("lib/words/bank.json");
  return W.combineBank(bundledWords, await get(WK.imported, []));
}

async function wotdMeta() {
  const meta = await get(WK.meta, null);
  if (meta?.seed && meta?.installDate) return meta;
  const fresh = { seed: W.newSeed(), installDate: W.localDate() };
  await chrome.storage.local.set({ [WK.meta]: fresh });
  return fresh;
}

function scheduleWordAlarm() {
  chrome.alarms.create(WOTD_DAY_ALARM, { when: W.nextMidnight() + 5000 });
}

function wordOfTheDay() {
  return serial(async () => {
    const date = W.localDate();
    const cached = await get(WK.today, null);
    if (cached?.date === date && cached.word) return cached;
    const [meta, history, bank] = [await wotdMeta(), await get(WK.history, []), await wordBank()];
    const pick = W.pickWord({ date, seed: meta.seed, installDate: meta.installDate, history, bank });
    if (!pick) return null;
    const next = W.recordPick(history, date, pick);
    const entry = next.find((h) => h.date === date);
    const today = { date, word: bank.find((w) => w.id === entry.wordId), theme: entry.theme, repeat: !!entry.repeat, status: entry.status };
    await chrome.storage.local.set({ [WK.history]: next, [WK.today]: today });
    diag("wotd-pick", { date, word: today.word.id, theme: today.theme });
    scheduleWordAlarm();
    return today;
  });
}

function markWordOfTheDay(status) {
  return serial(async () => {
    const today = await get(WK.today, null);
    if (!today?.word || today.date !== W.localDate() || !["known", "review"].includes(status)) return today;
    const nextStatus = today.status === status ? "new" : status;
    const history = W.markWord(await get(WK.history, []), today.date, today.word.id, nextStatus);
    const next = { ...today, status: nextStatus };
    await chrome.storage.local.set({ [WK.history]: history, [WK.today]: next });
    return next;
  });
}

let wordSync = null;
function syncWordBank(trigger) {
  wordSync ||= (async () => {
    try {
      bundledWords ||= await loadPackaged("lib/words/bank.json");
      const sync = await get(WK.sync, {});
      const [bank, history] = [await wordBank(), await get(WK.history, [])];
      const needsCandidates = sync.checkedOn !== W.localDate() && navigator.onLine && W.bankIsLow(history, bank);
      if (needsCandidates) candidateWords ||= await loadPackaged("lib/words/candidates.json");
      const res = await WP.syncWords({ sync, bank, history, candidates: candidateWords || [], online: navigator.onLine, trigger, fetchJson: WP.fetchJson });
      await serial(async () => {
        if (res.words.length) {
          const imported = await get(WK.imported, []);
          const added = W.mergeWords([...bundledWords, ...imported], res.words).added;
          await chrome.storage.local.set({ [WK.imported]: [...imported, ...added] });
        }
        await chrome.storage.local.set({ [WK.sync]: res.sync });
      });
      if (res.sync.retryAt) chrome.alarms.create(WOTD_RETRY_ALARM, { when: res.sync.retryAt });
      if (res.ran) diag("wotd-import", { trigger, reason: res.reason, added: res.words.length });
      return res;
    } finally {
      wordSync = null;
    }
  })();
  return wordSync;
}

async function refreshWordOfTheDay(trigger) {
  const today = await wordOfTheDay().catch((e) => console.warn("[pulse] word of the day", e));
  syncWordBank(trigger).catch((e) => console.warn("[pulse] word import", e));
  return today;
}

// ───────────────────────── events ─────────────────────────
const SKK = {
  catalog: "pulse:skills-catalog",
  state: "pulse:skills-state",
  feed: "pulse:skills-feed",
  titles: "pulse:skills-titles",
  marks: "pulse:skills-marks",
};
const MAX_SKILL_TITLES = 100;
const MAX_SKILL_MARKS = 500;

async function ghFetch(url, { etag } = {}) {
  const headers = { Accept: url.startsWith("https://api.github.com/") ? "application/vnd.github+json" : "*/*" };
  if (etag) headers["If-None-Match"] = etag;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url, { headers, cache: "no-store", credentials: "omit", signal: ctrl.signal });
    const reset = Number(r.headers.get("x-ratelimit-reset"));
    const out = { status: r.status, etag: r.headers.get("etag"), rateReset: reset ? reset * 1000 : null };
    if (r.status === 200) out.text = await r.text();
    return out;
  } finally {
    clearTimeout(timer);
  }
}

let skillsSyncing = null;

function syncSkills(trigger, force = false) {
  if (skillsSyncing) return skillsSyncing;
  skillsSyncing = (async () => {
    const r = await chrome.storage.local.get([SKK.catalog, SKK.state]);
    const res = await SK.syncCatalog({ catalog: r[SKK.catalog] || [], state: r[SKK.state] || {}, fetcher: ghFetch, now: Date.now(), force });
    diag("skills-sync", { trigger, ran: res.ran, reason: res.reason || null, items: res.catalog.length, added: res.added });
    if (res.ran) await chrome.storage.local.set({ [SKK.catalog]: res.catalog, [SKK.state]: res.state });
    return res;
  })().finally(() => {
    skillsSyncing = null;
  });
  return skillsSyncing;
}

async function skillMarks() {
  return { have: [], dismissed: [], detected: [], ...(await get(SKK.marks, {})) };
}

async function skillTitles() {
  const r = await chrome.storage.local.get([K.costs, K.library, SKK.titles]);
  const out = [];
  for (const c of Object.values(r[K.costs] || {})) if (c?.title) out.push({ text: c.title, at: c.updatedAt || Date.now() });
  for (const e of r[K.library] || []) if (e?.title) out.push({ text: e.title, at: e.at || Date.now() });
  for (const t of r[SKK.titles] || []) if (t?.text) out.push(t);
  return out;
}

async function buildSkillsFeed() {
  const catalog = await get(SKK.catalog, []);
  const marks = await skillMarks();
  const byId = new Map(catalog.map((i) => [i.id, i]));
  const pick = (ids) => ids.map((id) => byId.get(id)).filter(Boolean);
  const now = Date.now();
  const profile = SK.buildProfile({ titles: await skillTitles(), have: pick(marks.have), dismissed: pick(marks.dismissed), now });
  const items = SK.pickFeed({ catalog, have: [...marks.have, ...marks.detected], dismissed: marks.dismissed, profile, now });
  const feed = { items, ready: catalog.length > 0, date: W.localDate(new Date(now)) };
  const prev = await get(SKK.feed, null);
  if (!prev || prev.date !== feed.date || prev.ready !== feed.ready || JSON.stringify(prev.items) !== JSON.stringify(items)) await chrome.storage.local.set({ [SKK.feed]: feed });
  return feed;
}

async function skillsFeed(trigger) {
  if ((await getSettings()).skills === false) return null;
  const feed = await serial(buildSkillsFeed);
  if (navigator.onLine !== false) {
    syncSkills(trigger)
      .then((res) => res.ran && serial(buildSkillsFeed))
      .catch((e) => diag("skills-error", { trigger, message: String(e?.message || e).slice(0, 200) }));
  }
  return feed;
}

function markSkill(id, act) {
  return serial(async () => {
    if (typeof id !== "string" || !id.includes(":")) return buildSkillsFeed();
    const marks = await skillMarks();
    marks.have = marks.have.filter((x) => x !== id);
    marks.dismissed = marks.dismissed.filter((x) => x !== id);
    if (act === "have") marks.have = [id, ...marks.have].slice(0, MAX_SKILL_MARKS);
    if (act === "dismiss") marks.dismissed = [id, ...marks.dismissed].slice(0, MAX_SKILL_MARKS);
    await chrome.storage.local.set({ [SKK.marks]: marks });
    return buildSkillsFeed();
  });
}

function noteInstalledSkills(names) {
  return serial(async () => {
    const clean = (Array.isArray(names) ? names : []).filter((n) => typeof n === "string").map(SK.norm).filter((n) => n.length >= 2);
    if (!clean.length) return null;
    const marks = await skillMarks();
    const detected = [...new Set([...clean, ...marks.detected])].slice(0, MAX_SKILL_MARKS);
    if (detected.length === marks.detected.length) return null;
    await chrome.storage.local.set({ [SKK.marks]: { ...marks, detected } });
    return buildSkillsFeed();
  });
}

function noteSkillTitle(title) {
  return serial(async () => {
    const text = typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    if (text.length < 3) return;
    const titles = (await get(SKK.titles, [])).filter((t) => t.text !== text);
    await chrome.storage.local.set({ [SKK.titles]: [{ text, at: Date.now() }, ...titles].slice(0, MAX_SKILL_TITLES) });
  });
}

function resetSkillChoices() {
  return serial(async () => {
    const marks = await skillMarks();
    await chrome.storage.local.set({ [SKK.marks]: { ...marks, have: [], dismissed: [] } });
    return buildSkillsFeed();
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "install") {
    await chrome.storage.local.set({ [K.settings]: DEFAULT_SETTINGS });
    chrome.tabs.create({ url: chrome.runtime.getURL("onboarding/welcome.html") });
  } else {
    // keep user choices, add any new defaults
    await chrome.storage.local.set({ [K.settings]: await getSettings() });
    // Auto-correct v2 (trained model): clear the cache of "kept" words once. Words undone under the old
    // engine (often while it made a bad fix) would otherwise block the new, better fixes forever.
    const SPELL_RESET = "pulse:spell-reset";
    if ((await get(SPELL_RESET, null)) !== "v2") {
      await chrome.storage.local.remove("pulse:spell-learned");
      await chrome.storage.local.set({ [SPELL_RESET]: "v2" });
    }
  }
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: 1, delayInMinutes: 0.1 });
  await wotdMeta();
  scheduleWordAlarm();
  await injectIntoOpenTabs();
  setTimeout(() => refresh("install"), 1500);
  skillsFeed("install");
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  skillsFeed("startup");
  scheduleWordAlarm();
  get(K.state, null).then(updateBadge);
});

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === POLL_ALARM) {
    const s = await get(K.state, null);
    if (s?.checkedAt && Date.now() - s.checkedAt < FRESH_MS) return; // a tab just refreshed
    refresh("poll");
  } else if (a.name.startsWith("pulse:reset:")) {
    onResetAlarm(a.name.slice("pulse:reset:".length));
  } else if (a.name === WOTD_DAY_ALARM) {
    refreshWordOfTheDay("midnight");
  } else if (a.name === WOTD_RETRY_ALARM) {
    syncWordBank("retry").catch((e) => console.warn("[pulse] word import", e));
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only accept messages from our own pages and our content scripts on claude.ai.
  if (sender.id !== chrome.runtime.id) return;
  const fromPage = sender.url?.startsWith(CLAUDE) || sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`);
  // Other AI sites may only save to the library and open a destination tab — never touch usage state.
  const fromAiSite = AI_ORIGIN.test(sender.url || "") && AI_SITE_MESSAGES.has(msg?.type);
  if (!fromPage && !fromAiSite) return;

  switch (msg?.type) {
    case "pulse:reading":
      serial(() => ingest(msg)).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
      return true;
    case "pulse:cost":
      serial(() => recordCost(msg)).then(() => sendResponse({ ok: true }));
      return true;
    case "pulse:library-add":
      serial(() => addToLibrary(msg.entry)).then(() => sendResponse({ ok: true }));
      return true;
    case "pulse:skills-get":
      skillsFeed(msg.reason || "open").then((feed) => sendResponse({ ok: !!feed, feed }), () => sendResponse({ ok: false }));
      return true;
    case "pulse:skills-mark":
      markSkill(msg.id, msg.act).then((feed) => sendResponse({ ok: true, feed }), () => sendResponse({ ok: false }));
      return true;
    case "pulse:skills-installed":
      noteInstalledSkills(msg.names).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
      return true;
    case "pulse:skills-title":
      noteSkillTitle(msg.title).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
      return true;
    case "pulse:skills-reset":
      resetSkillChoices().then((feed) => sendResponse({ ok: true, feed }), () => sendResponse({ ok: false }));
      return true;
    case "pulse:reset-used":
      resetUsedAt = Date.now();
      sendResponse({ ok: true });
      return;
    case "pulse:limit-hit":
      refresh("limit-hit");
      sendResponse({ ok: true });
      return;
    case "pulse:refresh":
      refresh(msg.reason || "popup").then((ok) => sendResponse({ ok }));
      return true;
    case "pulse:open-url":
      if (typeof msg.url === "string" && OPENABLE.some((re) => re.test(msg.url))) {
        chrome.tabs.create({ url: msg.url, index: sender.tab ? sender.tab.index + 1 : undefined }).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
        return true;
      }
      sendResponse({ ok: false, error: "blocked-url" });
      return;
    case "pulse:open-popup":
      openPopup().then(() => sendResponse({ ok: true }));
      return true;
    case "pulse:diagnostics":
      buildDiagnostics().then(sendResponse);
      return true;
    case "pulse:wotd-get":
      refreshWordOfTheDay("open").then((today) => sendResponse({ ok: !!today, today }), () => sendResponse({ ok: false }));
      return true;
    case "pulse:wotd-mark":
      markWordOfTheDay(msg.status).then((today) => sendResponse({ ok: !!today, today }), () => sendResponse({ ok: false }));
      return true;
    case "pulse:wotd-online":
      syncWordBank("online").then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
      return true;
    case "pulse:clear-history":
      serial(() => chrome.storage.local.remove([K.history, K.costs, K.notified])).then(() => sendResponse({ ok: true }));
      return true;
  }
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd === "toggle-overlay") {
    const s = await getSettings();
    await chrome.storage.local.set({ [K.settings]: { ...s, overlay: !s.overlay } });
  } else if (cmd === "export-chat" || cmd === "fork-chat") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true, url: [`${CLAUDE}/*`, ...AI_SITES] });
    if (tab) chrome.tabs.sendMessage(tab.id, { type: cmd === "export-chat" ? "pulse:export" : "pulse:fork" }).catch(() => {});
  } else if (cmd === "refresh-now") {
    refresh("shortcut");
  }
});

chrome.notifications.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id);
  const [tab] = await chrome.tabs.query({ url: `${CLAUDE}/*` });
  if (tab) {
    chrome.tabs.update(tab.id, { active: true });
    chrome.windows.update(tab.windowId, { focused: true });
  } else chrome.tabs.create({ url: `${CLAUDE}/new` });
});

/** Technical report for bug reports: versions, settings, window ids and %, the event log. No chat text or titles. */
async function buildDiagnostics() {
  const all = await chrome.storage.local.get([K.state, K.settings, K.history, K.costs, K.library]);
  const st = all[K.state] || {};
  return {
    pulse: chrome.runtime.getManifest().version,
    browser: navigator.userAgent,
    at: new Date().toISOString(),
    settings: all[K.settings],
    state: {
      status: st.status, warning: st.warning, message: st.message, source: st.source, plan: st.org?.plan || null,
      updatedAt: st.updatedAt && new Date(st.updatedAt).toISOString(),
      windows: (st.windows || []).map((w) => ({ id: w.id, pct: w.pct, resetsAt: w.resetsAt && new Date(w.resetsAt).toISOString(), held: w.held, forecast: w.forecast?.status })),
      extra: st.extra ? { pct: st.extra.pct } : null,
      grants: (st.grants || []).map((g) => ({ left: g.left, endsAt: g.endsAt ? new Date(g.endsAt).toISOString() : null, clears: g.clears })),
    },
    counts: { history: (all[K.history] || []).length, chats: Object.keys(all[K.costs] || {}).length, library: (all[K.library] || []).length },
    log: diagLog.slice(-80),
  };
}

async function openPopup() {
  try {
    await chrome.action.openPopup();
  } catch {
    await chrome.tabs.create({ url: chrome.runtime.getURL("popup/popup.html#settings") });
  }
}

// Keep the badge right when the worker wakes up.
ensureAlarm();
get(K.state, null).then((s) => s && updateBadge(s));
