/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/* Pulse — compact local usage history (pure helpers). */
(function (root) {
  "use strict";

  const KEEP_MS = 30 * 864e5;
  const MAX_POINTS = 20000;
  const MIN_GAP_MS = 2 * 60e3;

  /** Append a reading {t, v:{id:pct}} if it changed or enough time passed. Returns a new array. */
  function append(hist, windows, now) {
    const v = {};
    for (const w of windows || []) if (w.pct != null) v[w.id] = Math.round(w.pct * 10) / 10;
    if (!Object.keys(v).length) return hist || [];

    const list = (hist || []).filter((h) => h && now - h.t <= KEEP_MS);
    const last = list[list.length - 1];
    const changed = !last || Object.keys(v).some((k) => last.v[k] !== v[k]);
    if (!changed && now - last.t < MIN_GAP_MS) return list;
    list.push({ t: now, v });
    return list.length > MAX_POINTS ? list.slice(list.length - MAX_POINTS) : list;
  }

  function series(hist, id, from = -Infinity) {
    const out = [];
    for (const h of hist || []) {
      if (h.t < from) continue;
      const val = h.v?.[id];
      if (typeof val === "number") out.push({ t: h.t, v: val });
    }
    return out;
  }

  /** Bucket a series into at most `buckets` points, keeping each bucket's max (peaks matter). */
  function downsample(points, from, to, buckets) {
    if (points.length <= buckets) return points;
    const size = (to - from) / buckets;
    const out = [];
    let cur = null, idx = -1;
    for (const p of points) {
      const b = Math.min(buckets - 1, Math.floor((p.t - from) / size));
      if (b !== idx) {
        if (cur) out.push(cur);
        cur = { t: p.t, v: p.v };
        idx = b;
      } else if (p.v >= cur.v) {
        cur = { t: p.t, v: p.v };
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  /**
   * Usage by weekday × hour: sums of positive increments of one window.
   * Returns { grid: number[7][24] (0 = Sunday), max }.
   */
  function heatmap(hist, id, from = -Infinity) {
    const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
    let prev = null, max = 0;
    for (const h of hist || []) {
      const v = h.v?.[id];
      if (typeof v !== "number") continue;
      if (prev != null && v > prev && h.t >= from) {
        const d = new Date(h.t);
        const cell = (grid[d.getDay()][d.getHours()] += v - prev);
        if (cell > max) max = cell;
      }
      prev = v;
    }
    return { grid, max };
  }

  const api = { append, series, downsample, heatmap, KEEP_MS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseHistory = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
