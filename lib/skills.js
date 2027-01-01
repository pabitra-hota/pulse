/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
(function (root) {
  "use strict";

  const API = "https://api.github.com/repos/";
  const RAW = "https://raw.githubusercontent.com/";
  const DAY = 864e5;
  const SYNC_EVERY_MS = 3 * 60e3;
  const NEW_SPAN_MS = DAY;
  const FEED_SIZE = 3;
  const MAX_DETAILS = 2;
  const COMMITS_PAGE = 40;
  const NEW_MAX_AGE_MS = 14 * DAY;
  const LATEST_MAX_AGE_MS = 120 * DAY;
  const ADD_RE = /^(add|added|adds|adding|new|introduce|introducing)\b/i;
  const HALF_LIFE_MS = 14 * DAY;

  const SOURCES = [
    { id: "skills", repo: "anthropics/skills", branch: "main", official: true, kind: "skills", path: ".claude-plugin/marketplace.json", watch: "skills", label: "Anthropic skill" },
    { id: "plugins", repo: "anthropics/claude-plugins-official", branch: "main", official: true, kind: "marketplace", path: ".claude-plugin/marketplace.json", watch: ".claude-plugin/marketplace.json", label: "Official plugin" },
    { id: "composio", repo: "ComposioHQ/awesome-claude-skills", branch: "master", official: false, kind: "awesome", path: "README.md", watch: "README.md", label: "Community" },
    { id: "awesome", repo: "travisvn/awesome-claude-skills", branch: "main", official: false, kind: "awesome", path: "README.md", watch: "README.md", label: "Community" },
  ];
  const SOURCE_BY_ID = Object.fromEntries(SOURCES.map((s) => [s.id, s]));

  const SKIP_SECTIONS = /^(contents|table of contents|getting started|quick ?start|resources|tutorials?|articles?|blogs?|guides?|faq|license|contributing|related|further reading|community resources|official resources|issues|support|acknowledg)/i;

  const STOP = new Set(("a an and are as at be by can for from get how i in into is it its me my of on or our so that the this to use used uses using via was what when with you your " +
    "new claude skill skills plugin plugins help helps make makes create creates build builds anything everything any all more most just like also only one two " +
    "should would could do does did not no yes will need want please about after before then than them they their there here these those which who why " +
    "chat chats conversation question questions issue problem idea ideas thing things untitled hello hi thanks").split(" "));

  const TOPICS = {
    spreadsheet: ["excel", "xlsx", "spreadsheet", "sheet", "csv", "formula"],
    slides: ["pptx", "powerpoint", "slide", "deck", "presentation", "keynote"],
    document: ["docx", "word", "document", "doc", "report", "resume", "letter", "proposal"],
    pdf: ["pdf"],
    design: ["design", "ui", "ux", "figma", "css", "layout", "frontend", "landing", "theme", "brand", "icon"],
    coding: ["code", "coding", "debug", "bug", "refactor", "javascript", "typescript", "python", "react", "api", "git", "github", "extension", "chrome", "browser", "html"],
    testing: ["test", "testing", "playwright", "e2e", "qa"],
    data: ["data", "analysis", "analytics", "chart", "sql", "database", "dashboard", "visualization"],
    writing: ["write", "writing", "essay", "blog", "email", "copy", "post", "article", "grammar", "humanize", "rewrite"],
    trading: ["trading", "trade", "trader", "stock", "market", "finance", "invest", "crypto", "portfolio", "earnings"],
    security: ["security", "vulnerability", "pentest", "audit", "owasp", "secret"],
    media: ["image", "art", "gif", "video", "canvas", "illustration", "photo", "animation"],
    automation: ["automate", "automation", "workflow", "integration", "slack", "notion", "jira", "trello"],
    learning: ["learn", "study", "exam", "course", "tutorial", "english", "vocabulary", "language", "interview"],
    agents: ["mcp", "agent", "llm", "prompt", "model", "sdk"],
  };

  function stem(w) {
    if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
    if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
    if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
    return w;
  }

  const WORD_TOPIC = {};
  for (const [topic, words] of Object.entries(TOPICS)) for (const w of words) WORD_TOPIC[stem(w)] = topic;

  function words(text) {
    return String(text || "").toLowerCase().match(/[a-z][a-z0-9+#]*/g) || [];
  }

  function tokens(text) {
    const out = [];
    for (const w of words(text)) {
      if (w.length < 2 || STOP.has(w)) continue;
      const t = stem(w);
      out.push(t);
      if (WORD_TOPIC[t]) out.push("#" + WORD_TOPIC[t]);
    }
    return out;
  }

  function slug(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  function norm(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  }

  function clean(text, max = 220) {
    const t = String(text || "")
      .replace(/\*?\s*By \[@[^\]]*\]\([^)]*\)\s*\*?\s*$/i, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[*_`]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return t.length > max ? t.slice(0, max - 3).replace(/\s+\S*$/, "") + "..." : t;
  }

  function item(source, key, fields) {
    return {
      id: `${source.id}:${slug(key)}`,
      key: norm(key),
      name: clean(fields.name || key, 60),
      desc: clean(fields.desc, 220),
      url: fields.url,
      source: source.id,
      official: source.official,
      type: fields.type || "skill",
      category: clean(fields.category || "", 40),
      install: fields.install || "",
    };
  }

  function repoUrl(source, path = "") {
    return `https://github.com/${source.repo}${path ? `/tree/${source.branch}/${path.replace(/^\.\//, "").replace(/\/+$/, "")}` : ""}`;
  }

  function parseSkillMd(text) {
    const m = /^\uFEFF?---\s*\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ""));
    if (!m) return null;
    const out = {};
    const lines = m[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const f = /^(name|description):\s*(.*)$/.exec(lines[i]);
      if (!f) continue;
      let value = f[2].trim();
      if (value === ">" || value === "|" || value === ">-" || value === "|-" || value === "") {
        const more = [];
        while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) more.push(lines[++i].trim());
        value = more.join(" ");
      }
      out[f[1]] = value.replace(/^(["'])([\s\S]*)\1$/, "$2");
    }
    return out.name && out.description ? out : null;
  }

  function skillPaths(json) {
    const out = [];
    for (const p of Array.isArray(json?.plugins) ? json.plugins : []) {
      for (const s of Array.isArray(p?.skills) ? p.skills : []) {
        if (typeof s !== "string") continue;
        const path = s.replace(/^\.\//, "").replace(/\/+$/, "");
        if (!/^skills\/[\w.-]+$/.test(path)) continue;
        out.push({ path, plugin: p.name, marketplace: json.name || "" });
      }
    }
    return out;
  }

  function pluginUrl(p, source) {
    if (typeof p.homepage === "string" && /^https:\/\//.test(p.homepage)) return p.homepage;
    const src = p.source;
    if (typeof src === "string" && src.startsWith("./")) return repoUrl(source, src);
    if (src && typeof src.url === "string" && /^https:\/\/github\.com\//.test(src.url)) {
      const base = src.url.replace(/\.git$/, "");
      return src.path ? `${base}/tree/${src.ref || "main"}/${src.path}` : base;
    }
    if (src && typeof src.repo === "string") return `https://github.com/${src.repo}`;
    return repoUrl(source);
  }

  function parseMarketplace(json, source) {
    const list = Array.isArray(json?.plugins) ? json.plugins : [];
    const market = json?.name || "claude-plugins-official";
    return list
      .filter((p) => p && typeof p.name === "string" && typeof p.description === "string")
      .map((p) => item(source, p.name, {
        name: p.displayName || p.name,
        desc: p.description,
        category: p.category,
        type: "plugin",
        url: pluginUrl(p, source),
        install: `/plugin install ${p.name}@${market}`,
      }));
  }

  function entryOf(line) {
    const m = /^\s*[-*]\s+\*{0,2}\[([^\]]+)\]\(([^)\s]+)\)\*{0,2}\s*(?:[-:]|&mdash;)\s+(.+)$/.exec(line)
      || /^\|\s*\*{0,2}\[([^\]]+)\]\(([^)\s]+)\)\*{0,2}\s*\|\s*([^|]+?)\s*\|/.exec(line);
    if (!m) return null;
    return { name: m[1], href: m[2], desc: m[3] };
  }

  function resolveHref(href, source) {
    if (href.startsWith("#")) return null;
    if (/^https:\/\/github\.com\/[^/]+\/[^/]+/.test(href)) return href.replace(/\/+$/, "");
    if (href.startsWith("./") || /^[\w-]+\/?$/.test(href)) return repoUrl(source, href);
    return null;
  }

  function parseAwesome(md, source) {
    const out = [];
    const seen = new Set();
    let section = "";
    for (const line of String(md || "").split(/\r?\n/)) {
      const h = /^#{2,4}\s+(.+?)\s*#*\s*$/.exec(line);
      if (h) {
        section = clean(h[1], 60);
        continue;
      }
      if (SKIP_SECTIONS.test(section)) continue;
      const e = entryOf(line);
      if (!e) continue;
      const url = resolveHref(e.href, source);
      if (!url || /\/(issues|pull|discussions)\//.test(url)) continue;
      const desc = clean(e.desc);
      if (desc.length < 12 || /^(official|community)[\w\s-]*(repo|repository|collection)/i.test(desc)) continue;
      const it = item(source, e.name, { name: e.name, desc, category: section, url });
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      out.push(it);
    }
    return out;
  }

  function addedIds(detail, source, known) {
    const out = new Set();
    for (const f of Array.isArray(detail?.files) ? detail.files : []) {
      if (source.kind === "skills") {
        const m = /^skills\/([^/]+)\/SKILL\.md$/.exec(f.filename || "");
        if (m && f.status === "added") out.add(`${source.id}:${slug(m[1])}`);
        continue;
      }
      if (f.filename !== source.path || typeof f.patch !== "string") continue;
      for (const line of f.patch.split("\n")) {
        if (!line.startsWith("+") || line.startsWith("+++")) continue;
        let id = null;
        if (source.kind === "marketplace") {
          const n = /^\+\s*"name"\s*:\s*"([^"]+)"/.exec(line);
          if (n) id = `${source.id}:${slug(n[1])}`;
        } else {
          const e = entryOf(line.slice(1));
          if (e) id = `${source.id}:${slug(e.name)}`;
        }
        if (id && known.has(id)) out.add(id);
      }
    }
    return [...out];
  }

  function commitDate(c) {
    const t = Date.parse(c?.commit?.committer?.date || c?.commit?.author?.date || "");
    return Number.isFinite(t) ? t : null;
  }

  function dedupe(catalog) {
    const official = new Set(catalog.filter((i) => i.official).map((i) => i.key));
    const seen = new Set();
    return catalog.filter((i) => {
      if (!i.official && official.has(i.key)) return false;
      const k = `${i.official ? "o" : "c"}:${i.key}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  function parseJson(text) {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  async function syncCatalog({ catalog = [], state = {}, fetcher, now = Date.now(), force = false }) {
    const st = { ...state, sources: { ...(state.sources || {}) }, etags: { ...(state.etags || {}) } };
    if (!force && st.checkedAt && now - st.checkedAt < SYNC_EVERY_MS) return { ran: false, reason: "fresh", catalog, state: st, added: 0 };

    let apiOpen = !(st.retryAt && now < st.retryAt);
    const call = async (url, etagKey) => {
      const isApi = url.startsWith(API);
      if (isApi && !apiOpen) return { status: 0 };
      let r;
      try {
        r = await fetcher(url, { etag: etagKey ? st.etags[etagKey] : null });
      } catch {
        return { status: 0 };
      }
      if (isApi && (r.status === 403 || r.status === 429)) {
        apiOpen = false;
        st.retryAt = r.rateReset && r.rateReset > now ? r.rateReset : now + 3600e3;
      }
      if (r.status === 200 && etagKey && r.etag) st.etags[etagKey] = r.etag;
      return r;
    };

    const byId = new Map(catalog.map((i) => [i.id, i]));
    const next = [];
    let added = 0;

    for (const source of SOURCES) {
      const s = { ...(st.sources[source.id] || {}) };
      const old = catalog.filter((i) => i.source === source.id);
      const etagKey = `${source.id}:list`;
      const res = await call(`${RAW}${source.repo}/${source.branch}/${source.path}`, old.length ? etagKey : null);
      let items = null;
      if (res.status === 304) items = old.map(({ firstSeen, releasedAt, ...rest }) => rest);
      else if (res.status === 200 && typeof res.text === "string") {
        if (source.kind === "awesome") items = parseAwesome(res.text, source);
        else if (source.kind === "marketplace") items = parseMarketplace(parseJson(res.text), source);
        else items = await listSkills(parseJson(res.text), source, byId, call);
      }
      if (!items || !items.length) {
        next.push(...old);
        continue;
      }

      const firstRun = !s.listedAt;
      const fresh = items.filter((i) => !byId.has(i.id));
      let dates = {};
      if ((fresh.length || firstRun) && apiOpen) dates = await releaseDates(source, s, items, firstRun, call, now);
      for (const i of items) {
        const prev = byId.get(i.id);
        const releasedAt = prev?.releasedAt ?? dates[i.id] ?? (prev || firstRun ? null : now);
        next.push({ ...i, firstSeen: prev?.firstSeen ?? now, releasedAt });
      }
      if (!firstRun) added += fresh.length;
      s.listedAt = now;
      st.sources[source.id] = s;
    }

    st.checkedAt = now;
    return { ran: true, catalog: next, state: st, added };
  }

  async function listSkills(json, source, byId, call) {
    const out = [];
    for (const { path, plugin, marketplace } of skillPaths(json)) {
      const name = path.split("/").pop();
      const id = `${source.id}:${slug(name)}`;
      const prev = byId.get(id);
      const install = plugin && marketplace ? `/plugin install ${plugin}@${marketplace}` : "";
      if (prev) {
        const { firstSeen, releasedAt, ...rest } = prev;
        out.push({ ...rest, install });
        continue;
      }
      const r = await call(`${RAW}${source.repo}/${source.branch}/${path}/SKILL.md`);
      const md = r.status === 200 ? parseSkillMd(r.text) : null;
      if (!md) continue;
      out.push(item(source, name, { name: md.name, desc: md.description, url: repoUrl(source, path), install }));
    }
    return out;
  }

  function idsInMessage(message, items) {
    if (!ADD_RE.test(message)) return [];
    const text = `-${slug(message)}-`;
    const hits = items
      .map((i) => ({ id: i.id, s: i.id.slice(i.id.indexOf(":") + 1) }))
      .filter((h) => h.s.length >= 3 && text.includes(`-${h.s}-`));
    return hits.filter((h) => !hits.some((o) => o !== h && o.s.length > h.s.length && o.s.includes(h.s))).map((h) => h.id);
  }

  async function releaseDates(source, s, items, firstRun, call, now) {
    const known = new Set(items.map((i) => i.id));
    const since = !firstRun && s.datedAt ? `&since=${new Date(s.datedAt - DAY).toISOString()}` : "";
    const res = await call(`${API}${source.repo}/commits?path=${encodeURIComponent(source.watch)}&sha=${source.branch}&per_page=${COMMITS_PAGE}${since}`);
    const commits = res.status === 200 ? parseJson(res.text) : null;
    if (!Array.isArray(commits)) return {};
    const dates = {};
    const mark = (id, at) => (dates[id] = Math.min(dates[id] ?? Infinity, at));
    const unclear = [];
    for (const c of commits) {
      const at = commitDate(c);
      const message = String(c?.commit?.message || "").split("\n")[0];
      if (at == null || !ADD_RE.test(message)) continue;
      const ids = idsInMessage(message, items);
      if (ids.length) ids.forEach((id) => mark(id, at));
      else if (c.sha) unclear.push({ sha: c.sha, at });
    }
    for (const c of unclear.slice(0, MAX_DETAILS)) {
      const d = await call(`${API}${source.repo}/commits/${c.sha}`);
      if (d.status !== 200) break;
      for (const id of addedIds(parseJson(d.text), source, known)) mark(id, c.at);
    }
    s.datedAt = now;
    return dates;
  }

  function buildProfile({ titles = [], have = [], dismissed = [], now = Date.now() }) {
    const weights = {};
    const labels = {};
    const add = (t, w) => (weights[t] = (weights[t] || 0) + w);
    for (const entry of titles) {
      const text = typeof entry === "string" ? entry : entry?.text;
      if (!text) continue;
      const at = typeof entry === "object" && entry.at ? entry.at : now;
      const decay = Math.pow(0.5, Math.max(0, now - at) / HALF_LIFE_MS);
      for (const w of words(text)) {
        const t = stem(w);
        if (!labels[t] && w.length > 2 && !STOP.has(w)) labels[t] = w;
      }
      for (const t of new Set(tokens(text))) add(t, decay * (t.startsWith("#") ? 0.6 : 1));
    }
    for (const it of have) for (const t of new Set(tokens(`${it.name} ${it.desc}`))) if (t.startsWith("#")) add(t, 0.5);
    for (const it of dismissed) for (const t of new Set(tokens(`${it.name} ${it.desc} ${it.category || ""}`))) add(t, t.startsWith("#") ? -0.8 : -0.4);
    return { weights, labels, size: titles.length };
  }

  function termsOf(it) {
    return [...new Set(tokens(`${it.name} ${it.desc} ${it.category || ""}`))];
  }

  function rarity(catalog) {
    const df = new Map();
    for (const it of catalog) for (const t of termsOf(it)) df.set(t, (df.get(t) || 0) + 1);
    const top = Math.log(catalog.length + 1);
    const out = new Map();
    for (const [t, n] of df) out.set(t, top > 0 ? Math.max(0.15, Math.log((catalog.length + 1) / n) / top) : 1);
    return out;
  }

  function score(it, profile, now = Date.now(), rare = null) {
    const terms = termsOf(it);
    let s = 0;
    const hits = [];
    for (const t of terms) {
      const w = profile?.weights?.[t];
      if (!w) continue;
      const v = w * (rare?.get(t) ?? 1);
      s += v;
      if (v > 0) hits.push([t, v]);
    }
    s /= Math.sqrt(Math.max(6, terms.length));
    if (it.official) s += 0.05;
    if (it.releasedAt && now - it.releasedAt < HALF_LIFE_MS) s += 0.1 * (1 - (now - it.releasedAt) / HALF_LIFE_MS);
    const seen = new Set();
    const reasons = [];
    for (const [t] of hits.sort((a, b) => b[1] - a[1])) {
      const label = t.startsWith("#") ? t.slice(1) : profile.labels?.[t] || t;
      if (seen.has(label)) continue;
      seen.add(label);
      reasons.push(label);
      if (reasons.length === 2) break;
    }
    return { score: Math.round(s * 1000) / 1000, reasons };
  }

  function owned(it, marks) {
    return marks.has(it.id) || marks.has(it.key) || marks.has(norm(it.name));
  }

  function dayIndex(now) {
    const d = new Date(now);
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
  }

  function rotate(list, count, now) {
    if (list.length <= count) return list;
    const head = list.slice(0, 1);
    const pool = list.slice(1, 8);
    const start = dayIndex(now) % pool.length;
    const picked = [];
    for (let i = 0; i < pool.length && head.length + picked.length < count; i++) picked.push(pool[(start + i) % pool.length]);
    return [...head, ...picked];
  }

  function pickFeed({ catalog = [], have = [], dismissed = [], profile = null, now = Date.now(), size = FEED_SIZE }) {
    const marks = new Set([...have, ...dismissed].map((x) => (String(x).includes(":") ? x : norm(x))));
    const all = dedupe(catalog);
    const rare = rarity(all);
    const open = all.filter((it) => !owned(it, marks)).map((it) => ({ ...it, ...score(it, profile || { weights: {} }, now, rare) }));
    const dated = open.filter((it) => it.releasedAt && it.releasedAt <= now);
    const newest = dated.reduce((m, it) => Math.max(m, it.releasedAt), 0);
    const isNew = now - newest <= NEW_MAX_AGE_MS;
    const fresh = (isNew || now - newest <= LATEST_MAX_AGE_MS ? dated : [])
      .filter((it) => it.releasedAt >= newest - NEW_SPAN_MS)
      .sort((a, b) => b.releasedAt - a.releasedAt || b.score - a.score)
      .slice(0, isNew ? Math.min(2, size) : 1)
      .map((it) => ({ ...it, tag: isNew ? "new" : "latest" }));
    const taken = new Set(fresh.map((it) => it.id));
    const ranked = open
      .filter((it) => !taken.has(it.id) && it.reasons.length)
      .sort((a, b) => b.score - a.score || Number(b.official) - Number(a.official));
    const fits = rotate(ranked, size - fresh.length, now).map((it) => ({ ...it, tag: "fit" }));
    const feed = [...fresh, ...fits];
    if (feed.length < size) {
      const used = new Set(feed.map((it) => it.id));
      const official = open
        .filter((it) => it.official && !used.has(it.id))
        .sort((a, b) => (b.releasedAt || 0) - (a.releasedAt || 0) || b.score - a.score || a.id.localeCompare(b.id));
      feed.push(...rotate(official, size - feed.length, now).map((it) => ({ ...it, tag: "pick" })));
    }
    return feed.map(({ id, name, desc, url, source, official, type, install, releasedAt, tag, reasons, score: s }) => ({
      id, name, desc, url, source, official, type, install, releasedAt, tag, reasons, score: s, label: SOURCE_BY_ID[source]?.label || "Community",
    }));
  }

  function ageLabel(at, now = Date.now()) {
    if (!at) return "";
    const days = Math.floor((startOfDay(now) - startOfDay(at)) / DAY);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 14) return `${days}d ago`;
    if (days < 60) return `${Math.round(days / 7)}w ago`;
    return `${Math.round(days / 30)}mo ago`;
  }

  function startOfDay(t) {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function namesFromJson(data) {
    const out = new Set();
    const walk = (v, depth) => {
      if (depth > 5 || v == null) return;
      if (Array.isArray(v)) return v.slice(0, 500).forEach((x) => walk(x, depth + 1));
      if (typeof v !== "object") return;
      if (v.enabled === false || v.is_enabled === false) return;
      for (const k of ["name", "display_title", "display_name", "slug", "title"]) {
        if (typeof v[k] === "string" && v[k].length <= 80) out.add(norm(v[k]));
      }
      for (const x of Object.values(v)) if (x && typeof x === "object") walk(x, depth + 1);
    };
    walk(data, 0);
    out.delete("");
    return [...out].slice(0, 300);
  }

  const api = {
    SOURCES, SYNC_EVERY_MS, NEW_SPAN_MS, FEED_SIZE,
    tokens, slug, norm, clean, idsInMessage, parseSkillMd, skillPaths, parseMarketplace, parseAwesome, addedIds, commitDate, dedupe,
    syncCatalog, buildProfile, score, pickFeed, ageLabel, namesFromJson,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseSkills = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
