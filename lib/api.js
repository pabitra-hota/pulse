/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — claude.ai API client (used by content scripts and the service worker).
 * Only talks to claude.ai, with the user's own session cookies.
 */
(function (root) {
  "use strict";

  function err(code, message, status) {
    const e = new Error(message || code);
    e.code = code;
    if (status != null) e.status = status;
    return e;
  }

  async function getJson(base, path, timeoutMs = 12000) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    let r;
    try {
      r = await fetch(base + path, {
        credentials: "include",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: ctrl?.signal,
      });
    } catch (e) {
      throw err("network", e?.name === "AbortError" ? "request timed out" : "network error");
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!r.ok) {
      const code = r.status === 429 ? "rate-limited" : r.status === 401 ? "signed-out" : r.status >= 500 ? "server" : "http";
      throw err(code, `HTTP ${r.status} for ${path.split("?")[0]}`, r.status);
    }
    const ct = r.headers.get("content-type") || "";
    if (!ct.includes("json")) throw err("http", "unexpected response (not JSON)", r.status);
    return r.json();
  }

  /**
   * Usage for one org. `cedar_ember=1` asks claude.ai to include one-time reset grants
   * (Settings → Usage → "Reset for free"); if that parameter is ever rejected, ask without it.
   */
  let grantsParam = true;
  async function getUsage(base, uuid) {
    const path = `/api/organizations/${encodeURIComponent(uuid)}/usage`;
    if (grantsParam) {
      try {
        return await getJson(base, `${path}?cedar_ember=1`);
      } catch (e) {
        if (e.status !== 400 && e.status !== 422 && e.status !== 403) throw e;
        if (e.status !== 403) grantsParam = false; // a 403 may be about the org, not the parameter: retry, don't give up on grants
      }
    }
    return getJson(base, path);
  }

  function rankOrgs(orgs) {
    const score = (o) => {
      const caps = Array.isArray(o?.capabilities) ? o.capabilities : [];
      return (caps.includes("chat") ? 2 : 0) + (caps.some((c) => /pro|max|team|enterprise/i.test(c)) ? 1 : 0);
    };
    return [...orgs].sort((a, b) => score(b) - score(a));
  }

  /**
   * Find the org that reports usage and return its raw usage JSON.
   * Tries the preferred (currently active) org, then the cached one, then every org.
   */
  async function fetchUsage(base, opts = {}) {
    const tried = new Set();
    let lastErr = null;

    for (const uuid of [opts.preferredOrg, opts.cachedOrg]) {
      if (!uuid || tried.has(uuid)) continue;
      tried.add(uuid);
      try {
        const raw = await getUsage(base, uuid);
        return { org: { uuid }, raw };
      } catch (e) {
        if (e.code === "rate-limited" || e.code === "network" || e.code === "server") throw e;
        lastErr = e;
      }
    }

    let orgs;
    try {
      orgs = await getJson(base, "/api/organizations");
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw err("signed-out", "not signed in to claude.ai", e.status);
      throw e;
    }
    if (!Array.isArray(orgs) || orgs.length === 0) throw err("signed-out", "no organizations on this account");

    for (const o of rankOrgs(orgs)) {
      if (!o?.uuid || tried.has(o.uuid)) continue;
      tried.add(o.uuid);
      try {
        const raw = await getUsage(base, o.uuid);
        return { org: { uuid: o.uuid, name: o.name || null }, raw };
      } catch (e) {
        if (e.code === "rate-limited" || e.code === "network" || e.code === "server") throw e;
        lastErr = e;
      }
    }
    if (lastErr?.status === 403) throw err("forbidden", "claude.ai refused the usage request (403)", 403);
    throw err("unavailable", lastErr ? `usage not available (${lastErr.message})` : "usage not available");
  }

  const api = { fetchUsage, getJson, err };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseApi = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
