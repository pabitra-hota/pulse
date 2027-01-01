/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — network hook (runs in the page's MAIN world at document_start).
 *
 * Watches claude.ai's own completion requests so Pulse knows the exact moment a
 * reply starts and finishes streaming. It never changes requests or responses:
 * it reads a clone of the stream and posts small events to the isolated-world
 * bridge via window.postMessage.
 */
(() => {
  "use strict";
  if (window.__pulseHooked) return;
  window.__pulseHooked = true;

  const USAGE_RE = /\/api\/organizations\/([0-9a-f-]{36})\/usage\?[^#]*cedar_ember/i;
  const COMPLETION_RE = /\/api\/organizations\/([0-9a-f-]{36})\/chat_conversations\/([0-9a-f-]{36})\/(completion|retry_completion)(?:[/?#]|$)/i;
  const SKILLS_RE = /\/api\/organizations\/[0-9a-f-]{36}\/[^?#]*skill/i;
  const RESET_RE = /\/api\/organizations\/([0-9a-f-]{36})\/[^?#]*(cedar_ember|reset)/i;
  const nativeFetch = window.fetch;
  let seq = 0;

  const post = (msg) => {
    try {
      window.postMessage({ __pulse: 1, ...msg }, window.location.origin);
    } catch {}
  };

  function urlOf(input) {
    try {
      if (typeof input === "string") return input;
      if (input instanceof URL) return input.href;
      if (input && typeof input.url === "string") return input.url;
    } catch {}
    return "";
  }

  function methodOf(input, init) {
    return String(init?.method || (input && typeof input === "object" && input.method) || "GET").toUpperCase();
  }

  /** The model id from the request body, when it's a JSON string (claude.ai sends one). */
  function modelOf(init) {
    try {
      const b = init?.body;
      if (typeof b !== "string" || b.length > 2e6 || !b.includes('"model"')) return null;
      const m = JSON.parse(b).model;
      return typeof m === "string" ? m.slice(0, 80) : null;
    } catch {
      return null;
    }
  }

  /** Read the cloned SSE stream; surface message_limit events; report the end. */
  async function watch(id, res, meta) {
    let ok = res.ok;
    try {
      if (!res.body) return;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith("data:") || !line.includes("message_limit")) continue;
          try {
            const data = JSON.parse(line.slice(5).trim());
            const limit = data?.message_limit ?? (data?.type === "message_limit" ? data : null);
            if (limit) post({ kind: "limit", id, ...meta, limit });
          } catch {}
        }
      }
    } catch {
      ok = false; // aborted by the user ("stop") or network drop — still counts as an end.
    } finally {
      post({ kind: "end", id, ok, ...meta });
    }
  }

  window.fetch = function pulseFetch(input, init) {
    const p = nativeFetch.apply(this, arguments);
    try {
      const url = urlOf(input);
      // claude.ai's own Settings → Usage request (with reset grants): pass the numbers along.
      const u = USAGE_RE.exec(url);
      if (u && methodOf(input, init) === "GET") {
        p.then((res) => {
          if (!res.ok) return;
          res.clone().json().then((raw) => post({ kind: "usage", org: u[1], raw }), () => {});
        }, () => {});
        return p;
      }
      if (SKILLS_RE.test(url) && methodOf(input, init) === "GET") {
        p.then((res) => {
          if (!res.ok || !String(res.headers.get("content-type") || "").includes("json")) return;
          res.clone().json().then((data) => post({ kind: "skills", data }), () => {});
        }, () => {});
        return p;
      }
      const r = RESET_RE.exec(url);
      if (r && methodOf(input, init) === "POST") {
        p.then((res) => res.ok && post({ kind: "reset-used", org: r[1] }), () => {});
        return p;
      }
      const m = COMPLETION_RE.exec(url);
      if (!m || methodOf(input, init) !== "POST") return p;

      const id = `${Date.now().toString(36)}-${++seq}`;
      const meta = { org: m[1], convId: m[2], retry: m[3] === "retry_completion", model: modelOf(init) };
      post({ kind: "start", id, ...meta });

      p.then(
        (res) => {
          let clone = null;
          try {
            clone = res.clone();
          } catch {}
          if (clone) watch(id, clone, meta);
          else post({ kind: "end", id, ok: res.ok, ...meta });
        },
        () => post({ kind: "end", id, ok: false, ...meta })
      );
    } catch {}
    return p;
  };
})();
