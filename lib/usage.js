/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — usage normalisation.
 *
 * claude.ai's /api/organizations/{org}/usage has shipped in two shapes:
 *   1. top-level window objects:  { five_hour: { utilization, resets_at }, seven_day: {...}, ... }
 *   2. a `limits` array:          { limits: [ { id|name|type, utilization, resets_at }, ... ] }
 * normalizeUsage() accepts either (or both) and returns one stable shape.
 *
 * mergeMonotonic() is the "never go backwards" guard: inside the same window a
 * lower reading than one we've already shown is treated as server lag and held
 * for a short while, instead of making the meter jump down and back up.
 */
(function (root) {
  "use strict";

  const HOUR = 3600e3;
  const DAY = 24 * HOUR;

  const KNOWN = {
    five_hour: { label: "5-hour session", short: "5h", kind: "session", lenMs: 5 * HOUR, order: 0 },
    seven_day: { label: "Weekly · all models", short: "wk", kind: "weekly", lenMs: 7 * DAY, order: 1 },
    seven_day_opus: { label: "Weekly · Opus", short: "opus", kind: "weekly", lenMs: 7 * DAY, order: 2 },
    seven_day_sonnet: { label: "Weekly · Sonnet", short: "sonnet", kind: "weekly", lenMs: 7 * DAY, order: 3 },
    seven_day_oauth_apps: { label: "Weekly · connected apps", short: "apps", kind: "weekly", lenMs: 7 * DAY, order: 4 },
    seven_day_omelette: { label: "Weekly · Claude Code", short: "code", kind: "weekly", lenMs: 7 * DAY, order: 5 },
    seven_day_cowork: { label: "Weekly · Cowork", short: "cowork", kind: "weekly", lenMs: 7 * DAY, order: 6 },
  };

  const ALIASES = {
    "5h": "five_hour",
    "5_hour": "five_hour",
    fivehour: "five_hour",
    session: "five_hour",
    five_hour_session: "five_hour",
    "7d": "seven_day",
    "7_day": "seven_day",
    sevenday: "seven_day",
    weekly: "seven_day",
    week: "seven_day",
    weekly_all: "seven_day",
    weekly_opus: "seven_day_opus",
    weekly_sonnet: "seven_day_sonnet",
    weekly_oauth_apps: "seven_day_oauth_apps",
    weekly_code: "seven_day_omelette",
    weekly_claude_code: "seven_day_omelette",
    weekly_cowork: "seven_day_cowork",
  };

  const EXTRA_KEYS = ["extra_usage", "extra_usage_credits", "extra_credits", "usage_credits", "overage", "credits", "spend"];

  function canonId(raw) {
    const k = String(raw).trim().toLowerCase().replace(/[\s-]+/g, "_");
    return ALIASES[k] || k;
  }

  function titleCase(s) {
    return s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
  }

  function describe(id) {
    if (KNOWN[id]) return KNOWN[id];
    if (id.startsWith("weekly_")) return describe("seven_day_" + id.slice("weekly_".length));
    if (id.startsWith("seven_day_")) {
      const suffix = id.slice("seven_day_".length);
      if (suffix.includes("_")) return { label: "Weekly \u00b7 other limit", short: "other", kind: "weekly", lenMs: 7 * DAY, order: 12, extra: true };
      const rest = titleCase(suffix);
      return { label: `Weekly · ${rest}`, short: rest.toLowerCase().slice(0, 6), kind: "weekly", lenMs: 7 * DAY, order: 10, extra: true };
    }
    if (/five|5h|hour|session/.test(id)) {
      return { label: titleCase(id), short: "5h", kind: "session", lenMs: 5 * HOUR, order: 9 };
    }
    if (/seven|7d|week/.test(id)) {
      return { label: titleCase(id), short: "wk", kind: "weekly", lenMs: 7 * DAY, order: 11 };
    }
    return { label: "Other limit", short: "other", kind: "other", lenMs: null, order: 20, extra: true };
  }

  function toNum(v) {
    const n = typeof v === "string" ? parseFloat(v) : v;
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  }

  function toMs(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number") return Number.isFinite(v) ? (v < 1e12 ? v * 1000 : v) : null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function pctFrom(node) {
    let u = toNum(node.utilization ?? node.percent ?? node.percent_used ?? node.percentage ?? node.usage_percent);
    if (u == null) {
      const used = toNum(node.used ?? node.used_credits ?? node.usage);
      const lim = toNum(node.limit ?? node.monthly_limit ?? node.max);
      if (used != null && lim != null && lim > 0) u = (used / lim) * 100;
    }
    return u == null ? null : clamp(u, 0, 100);
  }

  function windowFrom(id, node) {
    if (!node || typeof node !== "object") return null;
    const pct = pctFrom(node);
    if (pct == null) return null;
    const d = describe(id);
    return {
      id,
      label: d.label,
      short: d.short,
      kind: d.kind,
      lenMs: d.lenMs,
      order: d.order,
      extra: !!d.extra,
      pct,
      resetsAt: toMs(node.resets_at ?? node.reset_at ?? node.resetsAt ?? node.window_end ?? node.ends_at ?? node.period_end),
    };
  }

  /** Money may come as a plain number or as {amount_minor, exponent}. */
  function money(v) {
    if (v && typeof v === "object" && typeof v.amount_minor === "number") return v.amount_minor / Math.pow(10, v.exponent ?? 2);
    return toNum(v);
  }

  function firstOf(node, keys) {
    for (const k of keys) {
      if (k in node) {
        const v = money(node[k]);
        if (v != null) return { v, key: k };
      }
    }
    return null;
  }

  function readExtra(raw) {
    for (const key of EXTRA_KEYS) {
      const n = raw[key];
      if (!n || typeof n !== "object" || Array.isArray(n)) continue;
      if (n.is_enabled === false || n.enabled === false) continue;
      const usedF = firstOf(n, ["used_credits", "used", "used_cents", "spent", "spent_cents", "consumed"]);
      const limF = firstOf(n, ["monthly_limit", "limit", "limit_cents", "cap", "cap_cents", "budget"]);
      const cents = (f) => (f && /_cents$/.test(f.key) ? f.v / 100 : f ? f.v : null);
      const used = cents(usedF);
      const limit = cents(limF);
      let pct = toNum(n.utilization ?? n.percent);
      if (pct == null && used != null && limit) pct = (used / limit) * 100;
      if (pct != null) pct = clamp(pct, 0, 100);
      if (used == null && limit == null && pct == null) continue;
      const cur = typeof n.currency === "string" ? n.currency : typeof n.used?.currency === "string" ? n.used.currency : null;
      return { used, limit, pct, currency: cur, resetsAt: toMs(n.resets_at ?? n.period_end) };
    }
    return null;
  }

  /**
   * One-time limit resets Claude sometimes gives out ("Reset for free" in Settings → Usage).
   * They arrive in the usage response's `cedar_ember` block when the request asks for it.
   * Returns null when the block is absent (unknown), else the grants you can still use:
   *   [{ id, label, left, total, startsAt, endsAt, clears:[window ids], usableNow }]
   */
  function readGrants(raw, now = Date.now()) {
    const ce = raw?.cedar_ember;
    if (ce == null || typeof ce !== "object") return null;
    if (ce.eligible === false && !(Array.isArray(ce.grants) && ce.grants.length)) return [];
    const out = [];
    for (const g of Array.isArray(ce.grants) ? ce.grants.slice(0, 200) : []) {
      if (!g || typeof g !== "object" || g.paused === true) continue;
      const left = Number(g.resets_left ?? g.remaining ?? 0);
      const endsAt = toMs(g.ends_at ?? g.expires_at);
      const startsAt = toMs(g.starts_at);
      if (!(left > 0) || (endsAt != null && endsAt <= now) || (startsAt != null && startsAt > now)) continue;
      out.push({
        id: String(g.id || g.label || out.length),
        label: typeof g.label === "string" ? g.label.slice(0, 160) : "",
        left,
        total: Number(g.resets_total) || left,
        startsAt,
        endsAt,
        clears: Array.isArray(g.clears) ? g.clears.filter((x) => typeof x === "string") : [],
        usableNow: g.usable_now !== false,
      });
    }
    return out.sort((x, y) => (x.endsAt ?? Infinity) - (y.endsAt ?? Infinity));
  }


  function normalizeUsage(raw) {
    const out = new Map();
    if (!raw || typeof raw !== "object") return { windows: [], extra: null, grants: null };

    if (Array.isArray(raw.limits)) {
      for (const item of raw.limits) {
        if (!item || typeof item !== "object") continue;
        const idRaw = item.kind ?? item.group ?? item.id ?? item.key ?? item.window ?? item.name ?? item.type ?? item.limit_type;
        if (idRaw == null) continue;
        const w = windowFrom(canonId(idRaw), item);
        if (w && !out.has(w.id)) out.set(w.id, w);
      }
    }

    for (const [k, v] of Object.entries(raw)) {
      if (k === "limits" || EXTRA_KEYS.includes(k)) continue;
      if (!v || typeof v !== "object" || Array.isArray(v) || !("utilization" in v)) continue;
      const id = canonId(k);
      if (out.has(id)) continue;
      const w = windowFrom(id, v);
      if (w) out.set(id, w);
    }

    const windows = [...out.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    return { windows, extra: readExtra(raw), grants: readGrants(raw) };
  }

  const SAME_WINDOW_TOLERANCE = 10 * 60e3;

  function sameWindow(a, b) {
    if (a.resetsAt == null && b.resetsAt == null) return true;
    if (a.resetsAt == null || b.resetsAt == null) return false;
    return Math.abs(a.resetsAt - b.resetsAt) <= SAME_WINDOW_TOLERANCE;
  }

  /**
   * @param prev  windows previously shown
   * @param next  freshly normalised windows
   * @param now   ms timestamp
   * @param holdMs  how long a higher value may be held against lower server readings
   */
  const RESET_DROP = 15;

  function mergeMonotonic(prev, next, now, holdMs = 3 * 60e3, opts = {}) {
    const byId = new Map((prev || []).map((w) => [w.id, w]));
    const cleared = opts.cleared || null;
    return next.map((n) => {
      const p = byId.get(n.id);
      const fresh = { ...n, held: false, heldSince: null };
      if (!p || p.pct == null || n.pct == null) return fresh;
      if (n.pct >= p.pct) return fresh;
      if (p.pct - n.pct > RESET_DROP) return fresh;
      if (cleared === "all" || cleared?.includes(n.id)) return fresh;
      if (!sameWindow(p, n)) return fresh;
      if (p.resetsAt != null && now >= p.resetsAt) return fresh;
      const since = p.heldSince ?? now;
      if (now - since >= holdMs) return fresh;
      return { ...n, pct: p.pct, held: true, heldSince: since };
    });
  }

  function clearedByGrants(prevGrants, nextGrants, now = Date.now()) {
    if (!Array.isArray(prevGrants) || !Array.isArray(nextGrants)) return null;
    const after = new Map(nextGrants.map((g) => [g.id, g]));
    const cleared = new Set();
    for (const g of prevGrants) {
      const n = after.get(g.id);
      const used = n ? n.left < g.left : g.endsAt == null || g.endsAt > now + 60e3;
      if (!used) continue;
      if (!g.clears?.length) return "all";
      g.clears.forEach((id) => cleared.add(canonId(id)));
    }
    return cleared.size ? [...cleared] : null;
  }

  /** The window the badge/overlay should lead with. */
  function primaryWindow(windows) {
    if (!windows || !windows.length) return null;
    return windows.find((w) => w.kind === "session") || windows[0];
  }

  /** The window closest to cutting you off. */
  function bindingWindow(windows) {
    return (windows || []).reduce((m, w) => (!m || (w.pct ?? 0) > (m.pct ?? 0) ? w : m), null);
  }

  /** The weekly window to show next to the session: whichever weekly limit is highest. */
  const EXTRA_WARN_AT = 90;

  function isShown(w) {
    return !w.extra || w.pct >= EXTRA_WARN_AT;
  }

  function topWeekly(windows) {
    return (windows || []).filter((w) => w.kind === "weekly" && isShown(w)).reduce((m, w) => (!m || w.pct > m.pct ? w : m), null);
  }

  /** Plan name from an organisation's capabilities list. */
  function planOf(org) {
    const caps = (Array.isArray(org?.capabilities) ? org.capabilities : []).join(" ").toLowerCase();
    if (/enterprise/.test(caps)) return "Enterprise";
    if (/raven|team/.test(caps)) return "Team";
    if (/claude_max|\bmax\b/.test(caps)) return "Max";
    if (/claude_pro|\bpro\b/.test(caps)) return "Pro";
    if (caps.includes("chat")) return "Free";
    return null;
  }

  function worstPct(windows) {
    return (windows || []).reduce((m, w) => Math.max(m, w.pct ?? 0), 0);
  }

  const api = { normalizeUsage, mergeMonotonic, clearedByGrants, isShown, primaryWindow, bindingWindow, topWeekly, planOf, worstPct, canonId, describe, toMs, readGrants };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseUsage = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
