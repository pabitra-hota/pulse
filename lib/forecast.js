/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — burn-rate forecasting.
 * Pure functions: given a window and its recent readings, estimate how fast it
 * is filling, when it would hit 100%, and where an even pace would put it now.
 */
(function (root) {
  "use strict";

  const HOUR = 3600e3;

  /** Least-squares slope of points [{t, v}] in percent per hour; null if too little data. */
  function linearRate(points, minSpanMs = 2 * 60e3) {
    if (!points || points.length < 2) return null;
    const span = points[points.length - 1].t - points[0].t;
    if (span < minSpanMs) return null;
    const t0 = points[0].t;
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of points) {
      const x = (p.t - t0) / HOUR;
      n++; sx += x; sy += p.v; sxx += x * x; sxy += x * p.v;
    }
    const den = n * sxx - sx * sx;
    if (den === 0) return null;
    return (n * sxy - sx * sy) / den;
  }

  /**
   * @param win     normalised window { pct, resetsAt, lenMs, kind }
   * @param series  readings [{t, v}] for this window id, ascending
   * @param now     ms timestamp
   */
  function forecast(win, series, now) {
    const pct = win.pct ?? 0;
    const start = win.resetsAt && win.lenMs ? win.resetsAt - win.lenMs : -Infinity;
    const lookback = win.kind === "session" ? 60 * 60e3 : 12 * HOUR;
    const from = Math.max(start, now - lookback);

    const pts = (series || []).filter((p) => p.t >= from && p.t <= now && Number.isFinite(p.v));
    if (!pts.length || pts[pts.length - 1].t !== now) pts.push({ t: now, v: pct });

    let rate = linearRate(pts);
    if (rate != null && rate < 0.05) rate = 0;

    let pace = null;
    let remainingMs = null;
    if (win.resetsAt && win.lenMs) {
      remainingMs = Math.max(0, win.resetsAt - now);
      const elapsed = Math.min(1, Math.max(0, 1 - remainingMs / win.lenMs));
      pace = elapsed * 100;
    }

    // How fast you can go and still last until the reset.
    const sustainable = remainingMs && remainingMs > 60e3 ? Math.max(0, 100 - pct) / (remainingMs / HOUR) : null;

    let status, hitAt = null;
    if (pct >= 100) status = "maxed";
    else if (rate == null) status = "learning";
    else if (rate === 0) status = "idle";
    else {
      hitAt = now + ((100 - pct) / rate) * HOUR;
      status = win.resetsAt && hitAt >= win.resetsAt ? "safe" : "will-hit";
    }

    return { rate, pace, sustainable, status, hitAt };
  }

  /**
   * How many more replies fit in the window, from recent per-reply costs.
   * Recent replies weigh more (long chats get pricier as context grows).
   * @param replies [{d}] oldest → newest   @returns { next, left } | null
   */
  function replyBudget(pct, replies) {
    const r = (replies || []).filter((x) => Number.isFinite(x?.d)).slice(-6);
    if (!r.length || pct == null) return null;
    let wSum = 0, sum = 0;
    r.forEach((x, i) => {
      const w = i + 1;
      wSum += w;
      sum += w * x.d;
    });
    const next = Math.max(0.3, sum / wSum); // a reply never costs "nothing" — usage is reported in whole %
    const left = Math.max(0, Math.floor((100 - pct) / next));
    return { next, left };
  }

  const api = { linearRate, forecast, replyBudget };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseForecast = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
