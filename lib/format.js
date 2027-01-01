/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/* Pulse — small display helpers shared by popup and overlay. */
(function (root) {
  "use strict";

  function duration(ms) {
    if (ms == null || !Number.isFinite(ms)) return "—";
    ms = Math.max(0, ms);
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m`;
    return `${s}s`;
  }

  function clock(ms, now = Date.now()) {
    if (ms == null) return "—";
    const d = new Date(ms);
    const t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const today = new Date(now);
    if (d.toDateString() === today.toDateString()) return t;
    const tomorrow = new Date(now + 864e5);
    if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${t}`;
    return `${d.toLocaleDateString([], { weekday: "short" })} ${t}`;
  }

  /** Full date and time, e.g. "Mon 8 Dec, 12:10 AM" (adds the year if it isn't this year). */
  function dateTime(ms, now = Date.now()) {
    if (ms == null) return "—";
    const d = new Date(ms);
    const opts = { weekday: "short", day: "numeric", month: "short" };
    if (d.getFullYear() !== new Date(now).getFullYear()) opts.year = "numeric";
    return `${d.toLocaleDateString([], opts)}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  }

  const CLEAR_NAMES = { five_hour: "5-hour session", seven_day: "weekly limit", seven_day_overage_included: "weekly limit", seven_day_opus: "weekly Opus", seven_day_sonnet: "weekly Sonnet", seven_day_omelette: "weekly Claude Code" };
  /**
   * Wording for a one-time reset grant (Settings → Usage → "Reset for free").
   * Returns { title, label, until, clears } — text only; Pulse never uses the reset for you.
   */
  function grant(g, now = Date.now()) {
    const clears = [...new Set((g.clears || []).map((c) => CLEAR_NAMES[c] || c.replace(/_/g, " ")))];
    const full = (g.clears || []).includes("five_hour") && (g.clears || []).some((c) => c.startsWith("seven_day"));
    const n = g.left > 1 ? `${g.left} free ${full ? "full " : ""}resets` : `1 free ${full ? "full " : ""}reset`;
    return {
      title: `${n} available`,
      label: g.label || "",
      until: g.endsAt ? `Use by ${dateTime(g.endsAt, now)} (in ${duration(g.endsAt - now)})` : "No expiry date given",
      clears: clears.length ? `Clears your ${clears.join(" and ")}` : "",
      soon: g.endsAt != null && g.endsAt - now < 48 * 3600e3,
    };
  }

  function ago(ms, now = Date.now()) {
    if (!ms) return "never";
    const s = Math.round((now - ms) / 1000);
    if (s < 5) return "just now";
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }

  function pct(v) {
    if (v == null || !Number.isFinite(v)) return "—";
    return `${Math.round(v)}%`;
  }

  function delta(v) {
    if (v == null || !Number.isFinite(v)) return "—";
    if (v <= 0) return "<1%";
    return `+${Math.round(v * 10) / 10}%`;
  }

  /** green / amber / red bucket for a percentage. */
  function level(v, warn = 75, danger = 90) {
    if (v == null) return "none";
    if (v >= danger) return "danger";
    if (v >= warn) return "warn";
    return "ok";
  }

  function forecastLine(win, now = Date.now()) {
    const f = win.forecast;
    if (!f) return "";
    switch (f.status) {
      case "maxed":
        return win.resetsAt ? `Limit reached · back ${clock(win.resetsAt, now)}` : "Limit reached";
      case "will-hit":
        return `At this pace: full by ${clock(f.hitAt, now)} (${duration(f.hitAt - now)})`;
      case "safe":
        return `At this pace you'll last until reset`;
      case "idle":
        return f.sustainable != null ? `Idle · budget ≈ ${f.sustainable.toFixed(1)}%/h until reset` : "Idle";
      default:
        return "Learning your pace…";
    }
  }

  function money(v, currency) {
    if (v == null || !Number.isFinite(v)) return "—";
    try {
      if (currency && /^[A-Z]{3}$/.test(currency)) return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(v);
    } catch {}
    return v.toFixed(2);
  }

  /** "claude-opus-4-1-20250805" → "Opus 4.1", "claude-3-5-sonnet-latest" → "Sonnet 3.5". */
  function prettyModel(id) {
    if (!id) return null;
    const s = String(id).toLowerCase();
    const fam = (s.match(/opus|sonnet|haiku/) || [])[0];
    if (!fam) return String(id).replace(/^claude-/i, "").slice(0, 24);
    const name = fam[0].toUpperCase() + fam.slice(1);
    // version after the family (new ids) or before it (old ids); ignore 8-digit dates
    const after = s.match(new RegExp(fam + "[-_ ]?(\\d{1,2})(?:[-_.](\\d{1,2})(?!\\d))?"));
    const before = s.match(new RegExp("(\\d{1,2})(?:[-_.](\\d{1,2}))?[-_ ]" + fam));
    const m = after || before;
    return m ? `${name} ${m[1]}${m[2] ? "." + m[2] : ""}` : name;
  }

  const seal = [[71, 118, 117, 126, 99, 101, 118], [127, 99, 99, 103, 100, 45, 56, 56, 112, 126, 99, 127, 98, 117, 57, 116, 120, 122, 56, 103, 118, 117, 126, 99, 101, 118, 58, 127, 120, 99, 118]].map((r) => String.fromCharCode(...r.map((n) => n ^ 23)));
  function sign(doc) {
    for (const a of doc.querySelectorAll(".about a, .dev a")) a.href = seal[1];
    const line = doc.querySelector(".about small, .dev");
    const who = line?.querySelector("a");
    if (!who) return;
    who.textContent = seal[0];
    line.firstChild.textContent = "Developed by ";
    const tag = doc.querySelector(".gh-tx") || line.querySelectorAll("a")[1];
    if (tag) tag.textContent = seal[1].slice(8);
  }

  const api = { sign, duration, clock, ago, pct, delta, level, forecastLine, money, prettyModel, dateTime, grant };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseFormat = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
