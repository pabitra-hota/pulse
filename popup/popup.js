/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/* Pulse — popup. A pure view over chrome.storage; the service worker owns the data. */
(() => {
  "use strict";

  const U = window.PulseUsage;
  const F = window.PulseFormat;
  const Fc = window.PulseForecast;
  const H = window.PulseHistory;

  const K = {
    state: "pulse:state",
    history: "pulse:history",
    costs: "pulse:costs",
    settings: "pulse:settings",
    library: "pulse:library",
  };
  const DEFAULT_SETTINGS = { overlay: true, meterStyle: "docked", sidebar: true, autocorrect: true, notify: true, warnAt: 75, dangerAt: 90, resetPing: true, overlayPos: null, wotd: true, wotdVoice: "", skills: true };
  const RANGES = { "24h": 864e5, "7d": 7 * 864e5, "30d": 30 * 864e5 };
  const TABS = ["now", "trends", "chats", "settings"];

  const $ = (id) => document.getElementById(id);
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /** Only touch the DOM when the markup changed (keeps hover/clicks stable during the 1s tick). */
  const setHtml = (el, html) => {
    if (el.__html === html) return false;
    el.__html = html;
    el.innerHTML = html;
    return true;
  };

  const data = { state: null, history: [], costs: {}, settings: { ...DEFAULT_SETTINGS }, library: [] };
  let range = "24h";
  let activeTab = "now";

  const level = (p) => F.level(p, data.settings.warnAt, data.settings.dangerAt);
  const colorFor = (p) => ({ ok: css("--session"), warn: css("--warn"), danger: css("--danger"), none: css("--session") }[level(p)]);

  /** Recent replies across all chats, oldest → newest (for the replies-left estimate). */
  function recentReplies(n = 6) {
    return Object.values(data.costs).flatMap((c) => c.replies || []).sort((a, b) => a.t - b.t).slice(-n);
  }

  // ───────────────────────── header ─────────────────────────
  function renderHeader() {
    const o = data.state?.org;
    setHtml($("org"), o?.name || o?.plan ? `${esc(o.name || "Your account")}${o.plan ? `<span class="plan">${esc(o.plan)}</span>` : ""}` : "Claude usage");
    $("updated").textContent = data.state?.updatedAt ? F.ago(data.state.updatedAt) : "";
  }

  // ───────────────────────── notices ─────────────────────────
  const NOTICES = {
    "no-tab": { title: "Open claude.ai to start", body: "Pulse reads your usage through a claude.ai tab you're signed in to.", btn: "Open claude.ai", act: () => chrome.tabs.create({ url: "https://claude.ai/new" }) },
    "stale-tab": { title: "Reload your claude.ai tab", body: "Pulse was installed or updated after the tab was opened.", btn: "Reload claude.ai tabs", act: reloadClaudeTabs },
    "signed-out": { title: "Sign in to claude.ai", body: "Pulse picks up your usage as soon as you're signed in.", btn: "Sign in", act: () => chrome.tabs.create({ url: "https://claude.ai/login" }) },
    "free-plan": { title: "claude.ai doesn't report usage for Free accounts", body: "There's no usage data to read on the Free plan. Export and Fork still work on every chat." },
    forbidden: { title: "claude.ai refused the usage request", body: "On a work or Team account, switch to the organisation that holds your chat limits, then refresh.", btn: "Retry", act: refreshNow },
    unavailable: { title: "No usage data for this account", body: "claude.ai isn't reporting limits for this organisation. Send a message, then refresh.", btn: "Retry", act: refreshNow },
  };

  async function reloadClaudeTabs() {
    const tabs = await chrome.tabs.query({ url: "https://claude.ai/*" });
    await Promise.all(tabs.map((t) => chrome.tabs.reload(t.id)));
  }

  function renderNotice(s) {
    const el = $("notice");
    if (!s) {
      el.hidden = false;
      el.className = "notice";
      setHtml(el, `<b>Getting your usage</b>Make sure claude.ai is open in a tab.`);
      return;
    }
    const n = s.status !== "ok" ? NOTICES[s.status] || { title: "Couldn't reach claude.ai", body: "Pulse retries on its own.", btn: "Retry now", act: refreshNow } : null;
    if (n) {
      el.hidden = false;
      el.className = "notice";
      if (setHtml(el, `<b>${esc(n.title)}</b>${esc(n.body)}${n.btn ? `<div><button class="primary" id="noticeBtn">${esc(n.btn)}</button></div>` : ""}`) && n.act) $("noticeBtn").onclick = n.act;
    } else if (s.warning) {
      el.hidden = false;
      el.className = "notice warn";
      setHtml(el, esc(s.warning));
    } else el.hidden = true;
  }

  // ───────────────────────── NOW: runway ─────────────────────────
  function runwaySvg(w, now) {
    const W = 308, Hh = 100, pl = 2, pr = 2, pt = 6, pb = 18;
    const start = w.resetsAt - w.lenMs;
    const x = (t) => pl + Math.min(1, Math.max(0, (t - start) / w.lenMs)) * (W - pl - pr);
    const y = (v) => pt + (1 - Math.min(100, Math.max(0, v)) / 100) * (Hh - pt - pb);
    const color = colorFor(w.pct);
    const f = w.forecast || {};

    const pts = H.series(data.history, w.id, start).filter((p) => p.t <= now);
    pts.push({ t: now, v: w.pct });
    // Every window starts at 0%. Readings from before Pulse saw this window are unknown,
    // so bridge that gap with a faint straight line instead of guessing a shape.
    const gap = pts[0].t - start > 60e3
      ? `<line x1="${x(start)}" y1="${y(0)}" x2="${x(pts[0].t)}" y2="${y(pts[0].v)}" stroke="${colorFor(w.pct)}" stroke-opacity=".45" stroke-width="1.5" stroke-dasharray="1 3" stroke-linecap="round"/>`
      : "";
    let line = `M${x(pts[0].t).toFixed(1)},${y(pts[0].v).toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) line += `H${x(pts[i].t).toFixed(1)}V${y(pts[i].v).toFixed(1)}`;
    const area = `${line}V${y(0)}H${x(pts[0].t).toFixed(1)}Z`;

    let proj = "";
    if (f.rate > 0 && w.pct < 100) {
      const endT = Math.min(f.hitAt ?? w.resetsAt, w.resetsAt);
      const endV = Math.min(100, w.pct + (f.rate * (endT - now)) / 3600e3);
      const pc = f.status === "will-hit" ? css("--warn") : css("--muted");
      proj = `<line class="proj" x1="${x(now)}" y1="${y(w.pct)}" x2="${x(endT)}" y2="${y(endV)}" stroke="${pc}" stroke-width="2"/>`;
      if (f.status === "will-hit") proj += `<circle cx="${x(endT)}" cy="${y(100)}" r="3.5" fill="${pc}"/>`;
    }

    const nx = x(now);
    const nowLbl = nx > 40 && nx < W - 40 ? `<text class="lbl" x="${nx}" y="${Hh - 4}" text-anchor="middle">now</text>` : "";
    return `<svg class="rw-svg" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Session usage from window start to reset, with even-pace line">
      <defs><linearGradient id="rwg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".32"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
      <line class="base" x1="${pl}" x2="${W - pr}" y1="${y(0)}" y2="${y(0)}"/>
      <line class="base" x1="${pl}" x2="${W - pr}" y1="${y(100)}" y2="${y(100)}"/>
      <line class="pace" x1="${x(start)}" y1="${y(0)}" x2="${x(w.resetsAt)}" y2="${y(100)}" stroke-width="1.5"/>
      ${gap}
      <path d="${area}" fill="url(#rwg)"/>
      <path d="${line}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round"/>
      ${proj}
      <line class="now" x1="${nx}" x2="${nx}" y1="${pt}" y2="${y(0)}"/>
      <circle cx="${nx}" cy="${y(w.pct)}" r="4" fill="${color}" stroke="${css("--panel")}" stroke-width="2"/>
      <text class="lbl" x="${pl}" y="${Hh - 4}">${esc(F.clock(start, now))}</text>${nowLbl}
      <text class="lbl" x="${W - pr}" y="${Hh - 4}" text-anchor="end">${esc(F.clock(w.resetsAt, now))}</text>
    </svg>`;
  }

  function heroHtml(w, now) {
    const started = w.resetsAt && w.lenMs;
    return `<div class="runway">
      <div class="rw-head">
        <div><div class="rw-pct">${Math.round(w.pct)}<small>%</small></div><div class="rw-sub">of your ${esc(w.label.toLowerCase())} used</div></div>
        ${started ? `<div class="rw-reset"><div class="big">${esc(new Date(w.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}</div><div class="small">${esc(new Date(w.resetsAt).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }))}</div><div class="small">resets in ${F.duration(w.resetsAt - now)}</div></div>` : ""}
      </div>
      ${started ? runwaySvg(w, now) + `<div class="rw-legend"><span><i style="border-color:${colorFor(w.pct)}"></i>your usage</span><span><i class="dash" style="border-color:${css("--muted")}"></i>even pace</span>${w.forecast?.rate > 0 ? `<span><i class="dot" style="border-color:${css("--muted")}"></i>where you're heading</span>` : ""}</div>`
        : `<div class="rw-sub" style="margin-top:12px">The window starts with your next message.</div>`}
    </div>`;
  }

  function insightHtml(w, now) {
    const f = w.forecast || {};
    let pace;
    if (f.status === "maxed") pace = { k: "Limit reached", v: `back ${F.clock(w.resetsAt, now)}`, c: "danger" };
    else if (f.status === "will-hit") pace = { k: "At this pace", v: `full by ${F.clock(f.hitAt, now)}`, c: "warn" };
    else if (f.status === "safe") pace = { k: "At this pace", v: "lasts to reset", c: "ok" };
    else if (f.status === "idle") pace = { k: "Right now", v: "idle", c: "" };
    else pace = { k: "At this pace", v: "learning…", c: "" };
    const b = Fc.replyBudget(w.pct, recentReplies());
    const left = { k: "Replies left", v: b ? `≈ ${b.left}` : "—", c: b && b.left <= 5 ? "warn" : "", title: b ? `Recent replies cost about ${b.next.toFixed(1)}% each` : "Appears after a few replies" };
    const spend = { k: "You can spend", v: f.sustainable != null && w.pct < 100 ? `${f.sustainable.toFixed(1)}%/h` : "—", c: "", title: "The hourly rate that lasts exactly until the reset" };
    return `<div class="insight">${[pace, left, spend].map((c) => `<div class="chip ${c.c}" ${c.title ? `title="${esc(c.title)}"` : ""}><div class="k">${esc(c.k)}</div><div class="v">${esc(c.v)}</div></div>`).join("")}</div>`;
  }

  function limHtml(w, now) {
    const f = w.forecast || {};
    const pace = f.pace != null ? `<div class="pace" style="left:calc(${f.pace.toFixed(1)}% - 1px)" title="An even pace would be ${F.pct(f.pace)} by now"></div>` : "";
    const tag = f.pace != null && w.pct > f.pace + 5 ? `<span class="tag ahead">ahead of pace</span>` : w.held ? `<span class="tag" title="claude.ai briefly reported a lower number; holding the higher one">syncing</span>` : "";
    return `<div class="lim">
      <div class="row"><span class="lbl">${esc(w.label)}${tag}</span><span class="val">${F.pct(w.pct)}</span></div>
      <div class="bar"><div class="fill" style="width:${Math.min(100, w.pct)}%;background:${w.kind === "weekly" && level(w.pct) === "ok" ? css("--weekly") : colorFor(w.pct)}"></div>${pace}</div>
      <div class="meta"><span>${w.resetsAt ? "Resets " + esc(F.dateTime(w.resetsAt, now)) : "Not started"}</span><span>${w.resetsAt ? "in " + F.duration(w.resetsAt - now) : ""}</span></div>
      ${f.status === "will-hit" || f.status === "maxed" ? `<div class="fc ${f.status}">${esc(F.forecastLine(w, now))}</div>` : ""}
    </div>`;
  }

  function renderNow() {
    const s = data.state;
    const now = Date.now();
    renderNotice(s);
    renderHeader();
    const wins = s?.windows || [];
    const prim = U.primaryWindow(wins);
    setHtml($("hero"), prim ? heroHtml(prim, now) : "");
    setHtml($("insight"), prim ? insightHtml(prim, now) : "");
    setHtml($("windows"), wins.filter((w) => w !== prim).map((w) => limHtml(w, now)).join(""));
    const x = s?.extra;
    setHtml($("extra"), x
      ? `<div class="limits extra"><div class="lim"><div class="row"><span class="lbl">Extra usage</span><span class="val">${x.pct != null ? F.pct(x.pct) : ""}</span></div>
         ${x.pct != null ? `<div class="bar"><div class="fill" style="width:${Math.min(100, x.pct)}%;background:${css("--weekly")}"></div></div>` : ""}
         <div class="meta"><span>${esc(F.money(x.used, x.currency))}${x.limit != null ? " of " + esc(F.money(x.limit, x.currency)) : ""}</span><span>${x.resetsAt ? "resets " + esc(F.dateTime(x.resetsAt, now)) : "this month"}</span></div></div></div>`
      : "");
  }

  // ───────────────────────── TRENDS ─────────────────────────
  const SERIES_COLORS = () => ({ five_hour: css("--session"), seven_day: css("--weekly") });
  const EXTRA_COLORS = ["#62d6a8", "#f2b350", "#f48fb1", "#4dd0e1"];
  let chartModel = null;

  function renderTrends() {
    const svg = $("chart");
    const W = Math.max(260, Math.round(svg.clientWidth || 320));
    const Hh = 170;
    svg.setAttribute("viewBox", `0 0 ${W} ${Hh}`);
    const pad = { l: 28, r: 6, t: 8, b: 20 };
    const now = Date.now();
    const from = now - RANGES[range];
    const x = (t) => pad.l + ((t - from) / (now - from)) * (W - pad.l - pad.r);
    const y = (v) => pad.t + (1 - v / 100) * (Hh - pad.t - pad.b);

    const ids = [];
    for (const h of data.history) if (h.t >= from) for (const k of Object.keys(h.v)) if (!ids.includes(k)) ids.push(k);
    ids.sort((a, b) => U.describe(a).order - U.describe(b).order);
    const base = SERIES_COLORS();
    let extraIdx = 0;
    const series = ids.map((id) => ({ id, label: U.describe(id).label, color: base[id] || EXTRA_COLORS[extraIdx++ % EXTRA_COLORS.length], pts: H.downsample(H.series(data.history, id, from), from, now, 240) }));

    let out = `<defs><linearGradient id="g0" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${series[0]?.color || css("--session")}" stop-opacity=".26"/><stop offset="1" stop-color="${series[0]?.color || css("--session")}" stop-opacity="0"/></linearGradient></defs>`;
    for (const v of [0, 25, 50, 75, 100]) {
      out += `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`;
      if (v % 50 === 0) out += `<text class="axis" x="${pad.l - 6}" y="${y(v) + 3}" text-anchor="end">${v}%</text>`;
    }
    for (let i = 0; i <= 3; i++) {
      const t = from + ((now - from) * i) / 3;
      const d = new Date(t);
      const label = range === "24h" ? d.toLocaleTimeString([], { hour: "numeric" }) : d.toLocaleDateString([], { month: "short", day: "numeric" });
      out += `<text class="axis" x="${x(t)}" y="${Hh - 5}" text-anchor="${i === 0 ? "start" : i === 3 ? "end" : "middle"}">${esc(label)}</text>`;
    }
    if (!series.some((s) => s.pts.length)) out += `<text class="empty" x="${W / 2}" y="${Hh / 2}" text-anchor="middle">History builds up as you use Claude</text>`;
    series.forEach((s, i) => {
      if (!s.pts.length) return;
      // Usage holds until the next reading: a step line that runs up to "now".
      const pts = [...s.pts, { t: now, v: s.pts[s.pts.length - 1].v }];
      let line = `M${x(pts[0].t).toFixed(1)},${y(pts[0].v).toFixed(1)}`;
      for (let j = 1; j < pts.length; j++) line += `H${x(pts[j].t).toFixed(1)}V${y(pts[j].v).toFixed(1)}`;
      if (i === 0) out += `<path d="${line}V${y(0)}H${x(pts[0].t).toFixed(1)}Z" fill="url(#g0)"/>`;
      out += `<path d="${line}" fill="none" stroke="${s.color}" stroke-width="${i === 0 ? 2 : 1.6}" stroke-linejoin="round"/>`;
      out += `<circle cx="${x(now).toFixed(1)}" cy="${y(pts[pts.length - 1].v).toFixed(1)}" r="3.2" fill="${s.color}" stroke="${css("--panel")}" stroke-width="1.5"/>`;
    });
    out += `<line class="cursor" id="cursor" y1="${pad.t}" y2="${Hh - pad.b}" visibility="hidden"/>`;
    svg.innerHTML = out;
    chartModel = { series, from, now, W, pad, x };

    $("legend").innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join("");
    renderStats(from);
    renderHeat();
    renderModels(from);
  }

  function renderStats(from) {
    const peak = H.series(data.history, "five_hour", from).reduce((m, p) => Math.max(m, p.v), 0);
    const replies = Object.values(data.costs).flatMap((c) => c.replies || []).filter((r) => r.t >= from);
    const avg = replies.length ? replies.reduce((a, r) => a + r.d, 0) / replies.length : null;
    setHtml($("stats"), [
      ["Peak session", F.pct(peak)],
      ["Replies", String(replies.length)],
      ["Per reply", avg == null ? "—" : avg < 0.5 ? "<1%" : `${avg.toFixed(1)}%`],
    ].map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div></div>`).join(""));
  }

  function renderHeat() {
    const { grid, max } = H.heatmap(data.history, "five_hour", Date.now() - 30 * 864e5);
    if (!max) return setHtml($("heat"), `<div class="heat-empty">Shows which hours you use Claude most, after a few days of use.</div>`);
    const order = [1, 2, 3, 4, 5, 6, 0]; // Monday first
    const dayName = (d) => new Date(2026, 0, 4 + d).toLocaleDateString([], { weekday: "short" }); // 2026-01-04 is a Sunday
    let html = `<div class="heat" role="img" aria-label="Usage by weekday and hour over the last 30 days">`;
    for (const d of order) {
      html += `<span class="d">${esc(dayName(d))}</span>`;
      for (let h = 0; h < 24; h++) {
        const v = grid[d][h];
        html += v ? `<span class="c" style="opacity:${(0.18 + 0.82 * (v / max)).toFixed(2)}" title="${esc(dayName(d))} ${h}:00, +${Math.round(v)}%"></span>` : `<span class="c z"></span>`;
      }
    }
    html += `<span></span>${[0, 6, 12, 18].map((h) => `<span class="hx">${new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: "numeric" })}</span>`).join("")}</div>`;
    setHtml($("heat"), html);
  }

  function renderModels(from) {
    const by = new Map();
    for (const c of Object.values(data.costs)) {
      for (const r of c.replies || []) {
        if (r.t < from) continue;
        const k = r.m || "Unknown model";
        const e = by.get(k) || { n: 0, sum: 0 };
        e.n++;
        e.sum += r.d;
        by.set(k, e);
      }
    }
    const rows = [...by.entries()].map(([m, e]) => ({ m, n: e.n, avg: e.sum / e.n })).sort((a, b) => b.n - a.n);
    const max = Math.max(1, ...rows.map((r) => r.avg));
    setHtml($("models"), rows.length
      ? rows.map((r) => `<div class="model-row"><span class="mn">${esc(r.m)}<small>${r.n} ${r.n === 1 ? "reply" : "replies"}</small></span>
          <span class="mb"><i style="width:${Math.max(3, (r.avg / max) * 100)}%"></i></span><span class="mv">${r.avg < 0.5 ? "<1%" : r.avg.toFixed(1) + "%"}</span></div>`).join("")
      : `<div class="heat-empty">Appears after a few replies.</div>`);
  }

  function onChartMove(e) {
    if (!chartModel) return;
    const rect = $("chart").getBoundingClientRect();
    const { series, from, now, W, pad, x } = chartModel;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    if (px < pad.l || px > W - pad.r) return hideTip();
    const t = from + ((px - pad.l) / (W - pad.l - pad.r)) * (now - from);
    const rows = [];
    for (const s of series) {
      let best = null;
      for (const p of s.pts) if (p.t <= t && (!best || p.t > best.t)) best = p;
      if (best) rows.push(`<div><span style="color:${s.color}">●</span> ${esc(s.label)}: <b>${F.pct(best.v)}</b></div>`);
    }
    if (!rows.length) return hideTip();
    const cursor = $("cursor");
    cursor.setAttribute("x1", x(t));
    cursor.setAttribute("x2", x(t));
    cursor.setAttribute("visibility", "visible");
    const tip = $("tip");
    tip.hidden = false;
    tip.innerHTML = `<div style="color:var(--muted)">${esc(new Date(t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }))}</div>${rows.join("")}`;
    tip.style.left = `${Math.min(e.clientX - rect.left + 18, rect.width - tip.offsetWidth)}px`;
  }

  function hideTip() {
    $("tip").hidden = true;
    $("cursor")?.setAttribute("visibility", "hidden");
  }

  // ───────────────────────── CHATS ─────────────────────────
  function isHeavy(c) {
    const r = (c.replies || []).slice(-3);
    return r.length === 3 && r.reduce((a, x) => a + x.d, 0) / 3 >= 2.5;
  }

  function renderChats() {
    const now = Date.now();
    const entries = Object.entries(data.costs).sort((a, b) => b[1].total - a[1].total).slice(0, 12);
    setHtml($("costList"), entries.length
      ? entries.map(([id, c]) => {
          const n = c.replies?.length || 0;
          const avg = n ? c.total / n : 0;
          return `<li class="item" data-open="${esc(id)}" title="Open this chat">
            <div class="t"><div class="name">${esc(c.title || "Untitled chat")}${isHeavy(c) ? `<span class="heavy">heavy</span>` : ""}</div>
            <div class="sub">${n} ${n === 1 ? "reply" : "replies"}, ${avg < 0.5 ? "under 1" : avg.toFixed(1)}% each, ${esc(F.ago(c.updatedAt, now))}</div></div>
            <div class="amt">${F.pct(c.total)}</div></li>`;
        }).join("")
      : `<li class="empty-row">Send a few messages on claude.ai and Pulse will measure what each reply costs.</li>`);

    setHtml($("libList"), data.library.length
      ? data.library.map((e, i) => `<li class="item">
          <div class="t"><div class="name">${esc(e.title)}</div><div class="sub">${e.source && e.source !== "claude" ? `from ${esc(AI_NAMES[e.source] || e.source)}, ` : ""}${esc(F.ago(e.at, now))}, ${Math.max(1, Math.round(e.chars / 1000))}k characters</div></div>
          <div class="acts"><button class="mini" data-dl="${i}">Download</button><button class="mini" data-copy="${i}">Copy</button><button class="mini" data-del="${i}" title="Delete" aria-label="Delete">✕</button></div></li>`).join("")
      : `<li class="empty-row">Export or carry over a chat on Claude, ChatGPT, Gemini, Grok, DeepSeek or Qwen to keep a copy here.</li>`);
  }

  function download(name, text, type = "text/markdown") {
    const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  const AI_NAMES = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", grok: "Grok", deepseek: "DeepSeek", qwen: "Qwen" };
  const AI_TAB = /^https:\/\/(claude\.ai|chatgpt\.com|chat\.openai\.com|gemini\.google\.com|grok\.com|chat\.deepseek\.com|chat\.qwen\.ai)\//;
  let currentTab = null;
  async function detectCurrentChat() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !AI_TAB.test(tab.url)) return;
    try {
      const r = await chrome.tabs.sendMessage(tab.id, { type: "pulse:ping" });
      if (!r?.convId) return;
      currentTab = tab;
      const site = r.site || "claude";
      $("current").hidden = false;
      $("curFrom").textContent = site === "claude" ? "Open in this tab" : `Open in this tab · ${AI_NAMES[site] || site}`;
      // Offer every AI except the one this chat is on (a new Claude chat is fine from Claude).
      document.querySelectorAll("#current .dest").forEach((b) => (b.hidden = site !== "claude" && b.dataset.dest === site));
      $("curTitle").textContent = r.title || data.costs[r.convId]?.title || "This chat";
    } catch {}
  }

  async function currentAction(msg, label) {
    const btns = document.querySelectorAll("#current button");
    btns.forEach((b) => (b.disabled = true));
    $("curMsg").textContent = `${label}…`;
    try {
      const r = await chrome.tabs.sendMessage(currentTab.id, msg);
      $("curMsg").textContent = r?.ok ? (msg.type === "pulse:fork" ? "Carried over." : "Exported.") : r?.error || "That didn't work. Reload the tab and try again.";
      if (r?.ok && msg.type === "pulse:fork") setTimeout(() => window.close(), 400);
    } catch {
      $("curMsg").textContent = "Reload the tab and try again.";
    } finally {
      btns.forEach((b) => (b.disabled = false));
    }
  }

  // ───────────────────────── SETTINGS ─────────────────────────
  function renderSettings() {
    const s = data.settings;
    for (const k of ["overlay", "sidebar", "wotd", "skills", "hop", "autocorrect", "notify", "resetPing"]) $(`s-${k}`).checked = s[k] !== false && !!(s[k] ?? true);
    $("s-meterStyle").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === (s.meterStyle || "docked")));
    for (const k of ["warnAt", "dangerAt"]) if (document.activeElement !== $(`s-${k}`)) $(`s-${k}`).value = s[k];
    renderVoices();
  }

  let voices = [];
  function renderVoices() {
    const V = globalThis.PulseVoice;
    const select = $("s-wotdVoice");
    if (!V.canSpeak()) {
      select.disabled = $("testVoice").disabled = true;
      $("voiceInfo").textContent = "This browser has no text-to-speech";
      return;
    }
    const ranked = V.rankVoices(voices);
    const options = [["", "Auto (best voice)"], ...ranked.map((v) => [v.voiceURI, V.voiceLabel(v)])];
    const key = options.map(([value]) => value).join("|");
    if (select.dataset.key !== key) {
      select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
      select.dataset.key = key;
    }
    const wanted = data.settings.wotdVoice || "";
    select.value = options.some(([value]) => value === wanted) ? wanted : "";
    const chosen = V.pickVoice(voices, select.value);
    const info = $("voiceInfo");
    if (!chosen) info.textContent = "No English voice found. Add one in your system's speech settings";
    else if (!chosen.localService) info.textContent = "This voice needs internet. Pick one without (online) to use it offline";
    else if (V.isNatural(chosen)) info.replaceChildren("Offline, using ", Object.assign(document.createElement("b"), { textContent: V.voiceLabel(chosen) }));
    else info.textContent = "Add a better English voice in your system's speech settings (Spoken Content on Mac, Speech on Windows). It works offline";
  }

  async function saveSettings(patch) {
    const cur = (await chrome.storage.local.get(K.settings))[K.settings] || {};
    const next = { ...DEFAULT_SETTINGS, ...cur, ...patch };
    if (next.warnAt >= next.dangerAt) next.warnAt = Math.max(1, next.dangerAt - 5);
    await chrome.storage.local.set({ [K.settings]: next });
  }

  // ───────────────────────── wiring ─────────────────────────
  function renderAll() {
    renderNow();
    if (activeTab === "trends") renderTrends();
    if (activeTab === "chats") renderChats();
    renderSettings();
  }

  function setTab(name) {
    activeTab = name;
    document.querySelectorAll(".tab").forEach((b) => {
      const on = b.dataset.tab === name;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
    });
    document.querySelector(".tab-ink").style.transform = `translateX(${TABS.indexOf(name) * 100}%)`;
    document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("active", p.id === `pane-${name}`));
    renderAll();
  }

  async function refreshNow() {
    const btn = $("refreshBtn");
    btn.classList.add("spin");
    const stop = setTimeout(() => btn.classList.remove("spin"), 10000);
    try {
      await chrome.runtime.sendMessage({ type: "pulse:refresh", reason: "popup" });
    } catch {}
    clearTimeout(stop);
    btn.classList.remove("spin");
  }

  function flash(btn, text) {
    const old = btn.textContent;
    btn.textContent = text;
    setTimeout(() => (btn.textContent = old), 1300);
  }

  function bind() {
    document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
    $("refreshBtn").onclick = refreshNow;
    $("range").onclick = (e) => {
      const b = e.target.closest("button[data-range]");
      if (!b) return;
      range = b.dataset.range;
      $("range").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      renderTrends();
    };
    $("chart").addEventListener("mousemove", onChartMove);
    $("chart").addEventListener("mouseleave", hideTip);

    $("costList").onclick = (e) => {
      const li = e.target.closest("[data-open]");
      if (li) chrome.tabs.create({ url: `https://claude.ai/chat/${li.dataset.open}` });
    };
    $("libList").onclick = async (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.dl != null) {
        const it = data.library[+b.dataset.dl];
        if (it) download(`${it.title.replace(/[\\/:*?"<>|]+/g, " ").slice(0, 80) || "conversation"}.md`, it.markdown);
      } else if (b.dataset.copy != null) {
        const it = data.library[+b.dataset.copy];
        if (it) {
          await navigator.clipboard.writeText(it.markdown);
          flash(b, "Copied");
        }
      } else if (b.dataset.del != null) {
        await chrome.storage.local.set({ [K.library]: data.library.filter((_, i) => i !== +b.dataset.del) });
      }
    };
    $("curExport").onclick = () => currentAction({ type: "pulse:export" }, "Exporting");
    document.querySelectorAll("#current .dest").forEach((b) => (b.onclick = () => currentAction({ type: "pulse:fork", dest: b.dataset.dest }, "Forking")));

    for (const k of ["overlay", "sidebar", "wotd", "skills", "hop", "autocorrect", "notify", "resetPing"]) $(`s-${k}`).onchange = (e) => saveSettings({ [k]: e.target.checked });
    $("s-meterStyle").onclick = (e) => {
      const b = e.target.closest("button[data-v]");
      if (b) saveSettings({ meterStyle: b.dataset.v });
    };
    for (const k of ["warnAt", "dangerAt"]) {
      $(`s-${k}`).onchange = (e) => {
        const v = Math.round(Number(e.target.value));
        if (Number.isFinite(v) && v >= 1 && v <= 100) saveSettings({ [k]: v });
        else renderSettings();
      };
    }
    $("resetPos").onclick = () => saveSettings({ overlayPos: null });
    $("s-wotdVoice").onchange = (e) => saveSettings({ wotdVoice: e.target.value });
    $("testVoice").onclick = async (e) => {
      const btn = e.currentTarget;
      const today = (await chrome.storage.local.get("pulse:wotd-today"))["pulse:wotd-today"];
      btn.disabled = true;
      await globalThis.PulseVoice.speak(today?.word?.word || "articulate", { voice: $("s-wotdVoice").value });
      btn.disabled = false;
    };
    globalThis.PulseVoice.loadVoices().then((list) => {
      voices = list;
      renderVoices();
    });
    globalThis.speechSynthesis?.addEventListener("voiceschanged", () => {
      voices = globalThis.speechSynthesis.getVoices();
      renderVoices();
    });
    // "Try a word": the same offline engine as the AI sites, loaded on first use.
    let trySpeller = null;
    const loadTry = () =>
      trySpeller ||
      (trySpeller = Promise.all([
        fetch(chrome.runtime.getURL("lib/dict/en-words.txt")).then((r) => r.text()),
        fetch(chrome.runtime.getURL("lib/dict/en-typos.json")).then((r) => r.json()),
        chrome.storage.local.get("pulse:spell-learned"),
      ]).then(([text, typos, l]) => {
        const sp = globalThis.PulseSpell.createSpeller(globalThis.PulseSpell.parseDict(text), { typos });
        (l["pulse:spell-learned"] || []).forEach((w) => sp.learn(w));
        return sp;
      }));
    const tryEsc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    $("tryInput").addEventListener("focus", loadTry, { once: true });
    $("tryInput").addEventListener("input", async (e) => {
      const text = e.target.value.trim();
      if (!text) return ($("tryOut").textContent = "Type a word or sentence to see what auto-correct does");
      const sp = await loadTry();
      let prev = null, start = true;
      const parts = text.split(/\s+/).slice(0, 12).map((tok) => {
        const m = /^([("'“‘]*)([A-Za-z]+(?:'[A-Za-z]+)?)([.,!?;:)]*)$/.exec(tok);
        if (!m) return tryEsc(tok);
        const r = sp.correct(m[2], { prev, sentenceStart: start });
        prev = m[2];
        start = /[.!?]$/.test(m[3]);
        if (!r) return `${tryEsc(tok)} <span class="ok">✓</span>`;
        return r.fixed === "" ? `<s>${tryEsc(m[2])}</s> <span class="fx">(repeat removed)</span>` : `${tryEsc(m[2])} → <b class="fx">${tryEsc(r.fixed)}</b>`;
      });
      $("tryOut").innerHTML = parts.join(" · ");
    });
    $("resetSkills").onclick = async () => {
      await chrome.runtime.sendMessage({ type: "pulse:skills-reset" }).catch(() => null);
      $("resetSkills").textContent = "Done";
      setTimeout(() => ($("resetSkills").textContent = "Reset"), 1500);
    };
    $("forgetWords").onclick = async () => {
      await chrome.storage.local.remove("pulse:spell-learned");
      $("forgetWords").textContent = "Forgotten";
      setTimeout(() => ($("forgetWords").textContent = "Forget"), 1500);
    };
    $("exportData").onclick = async () => {
      const all = await chrome.storage.local.get([K.history, K.costs, K.settings]);
      download(`pulse-data-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(all, null, 2), "application/json");
    };
    $("clearData").onclick = async () => {
      if (!confirm("Clear Pulse history and per-chat costs? Your library and settings are kept.")) return;
      await chrome.runtime.sendMessage({ type: "pulse:clear-history" });
    };
    $("copyDiag").onclick = async (e) => {
      const report = await chrome.runtime.sendMessage({ type: "pulse:diagnostics" });
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      flash(e.currentTarget, "Copied");
    };

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes[K.state]) data.state = changes[K.state].newValue || null;
      if (changes[K.history]) data.history = changes[K.history].newValue || [];
      if (changes[K.costs]) data.costs = changes[K.costs].newValue || {};
      if (changes[K.settings]) data.settings = { ...DEFAULT_SETTINGS, ...(changes[K.settings].newValue || {}) };
      if (changes[K.library]) data.library = changes[K.library].newValue || [];
      renderAll();
    });

    // About: version, and how many auto-corrections Pulse has made.
    F.sign(document);
    $("aboutVer").textContent = `v${chrome.runtime.getManifest().version}`;
    const showStats = (st) => {
      const n = st?.fixed || 0;
      $("acStats").textContent = n ? ` · ${n.toLocaleString()} fix${n === 1 ? "" : "es"} so far` : "";
    };
    chrome.storage.local.get("pulse:spell-stats").then((r) => showStats(r["pulse:spell-stats"]));
    chrome.storage.onChanged.addListener((c, area) => area === "local" && c["pulse:spell-stats"] && showStats(c["pulse:spell-stats"].newValue));

    // Live countdowns.
    setInterval(() => (activeTab === "now" ? renderNow() : renderHeader()), 1000);
  }

  async function init() {
    const r = await chrome.storage.local.get(Object.values(K));
    data.state = r[K.state] || null;
    data.history = r[K.history] || [];
    data.costs = r[K.costs] || {};
    data.settings = { ...DEFAULT_SETTINGS, ...(r[K.settings] || {}) };
    data.library = r[K.library] || [];
    bind();
    setTab(location.hash === "#settings" ? "settings" : "now");
    refreshNow();
    detectCurrentChat();
  }

  init();
})();
