/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — read the open chat on another AI site into a normalized chat:
 *   { source, title, url, created, model, turns:[{role, at, blocks}], outputs:[…] }
 * which lib/transcript.js turns into an export or a handoff briefing.
 *
 * ChatGPT is read through its own conversation API (same as the page uses), with the page
 * as a fallback. Gemini, Grok, DeepSeek and Qwen are read from the page itself; their markup
 * changes from time to time, so each has several selector strategies.
 * Only runs when the user asks to export or continue a chat — nothing is read otherwise.
 */
(function (root) {
  "use strict";

  // ───────────────────────── ChatGPT API → chat (pure; unit-tested) ─────────────────────────
  const PRIVATE_USE = /[-]/g;
  /** Strip ChatGPT's inline citation markers (private-use characters wrapping "cite…turn0search3"). */
  const cleanGptText = (s) => String(s || "").replace(/[^]*/g, "").replace(PRIVATE_USE, "").replace(/[ \t]+\n/g, "\n");

  function gptSources(meta) {
    const items = [];
    for (const c of meta?.citations || []) items.push(c?.metadata || c);
    for (const r of meta?.content_references || []) {
      for (const it of r?.items || []) items.push(it);
      if (r?.url) items.push(r);
      for (const it of r?.sources || []) items.push(it);
    }
    for (const g of meta?.search_result_groups || []) for (const e of g?.entries || []) items.push(e);
    return items;
  }

  /**
   * Convert GET /backend-api/conversation/{id} into a normalized chat.
   * Walks from current_node to the root (the branch you're looking at), skips hidden/system
   * messages and reasoning, folds tool calls/results into the assistant turn.
   */
  function fromChatGPT(json, T) {
    const mapping = json?.mapping || {};
    let node = mapping[json?.current_node] ? json.current_node : null;
    if (!node) {
      // newest leaf
      let best = null;
      for (const [id, n] of Object.entries(mapping)) if (!n.children?.length && (!best || (n.message?.create_time || 0) > (mapping[best].message?.create_time || 0))) best = id;
      node = best;
    }
    const chain = [];
    const seen = new Set();
    for (let id = node; id && mapping[id] && !seen.has(id); id = mapping[id].parent) {
      seen.add(id);
      if (mapping[id].message) chain.push(mapping[id].message);
    }
    chain.reverse();

    const turns = [];
    const outputs = new Map();
    let model = null;
    const cur = (role, at) => {
      const last = turns[turns.length - 1];
      if (last && last.role === role && role === "assistant") return last;
      const t = { role, at, blocks: [], sources: [] };
      turns.push(t);
      return t;
    };

    for (const m of chain) {
      const role = m.author?.role;
      const meta = m.metadata || {};
      if (meta.is_visually_hidden_from_conversation || role === "system") continue;
      const c = m.content || {};
      const ct = c.content_type;
      const at = m.create_time ? m.create_time * 1000 : null;
      if (ct === "thoughts" || ct === "reasoning_recap" || ct === "model_editable_context" || ct === "user_editable_context") continue;
      if (meta.model_slug && !model) model = meta.model_slug;

      if (role === "user") {
        const t = cur("user", at);
        const parts = (c.parts || []).map((p) => (typeof p === "string" ? cleanGptText(p) : p?.content_type === "image_asset_pointer" ? null : p?.text || "")).filter((x) => x && x.trim());
        if (parts.length) t.blocks.push({ kind: "text", text: parts.join("\n\n") });
        for (const a of meta.attachments || []) t.blocks.push({ kind: "attachment", name: a.name || "file", body: "" });
        const images = (c.parts || []).filter((p) => p?.content_type === "image_asset_pointer").length;
        if (images) t.blocks.push({ kind: "note", text: `[${images === 1 ? "image" : `${images} images`} — not exported, not included below]` });
        continue;
      }

      const t = cur("assistant", at);
      const name = m.author?.name || m.recipient || "";
      if (role === "assistant" && ct === "code") {
        // a tool call: python, canvas (canmore.*), web search queries, …
        if (/^canmore\./.test(m.recipient || "")) {
          try {
            const arg = JSON.parse(c.text || "{}");
            if (/create_textdoc/.test(m.recipient) && typeof arg.content === "string") {
              const key = `canvas:${arg.name || "document"}`;
              const o = { kind: "artifact", key, title: arg.name || "Canvas", lang: /code/.test(arg.type || "") ? (arg.type.split("/")[1] || "") : "markdown", type: arg.type || "document", body: arg.content };
              const prev = [...outputs.values()].pop();
              outputs.set(key, o);
              t.blocks.push({ kind: "output", key, verb: prev && prev.key === key ? "rewrote" : "created", body: o.body, title: o.title, lang: o.lang });
            } else if (/update_textdoc/.test(m.recipient)) {
              const target = [...outputs.values()].filter((o) => o.key.startsWith("canvas:")).pop();
              if (target) {
                for (const u of arg.updates || []) {
                  try {
                    target.body = target.body.replace(new RegExp(u.pattern, u.multiple ? "g" : ""), () => u.replacement ?? "");
                    target.edited = true;
                  } catch {}
                }
                t.blocks.push({ kind: "note", text: `[updated canvas: ${target.title}]` });
              }
            }
          } catch {}
          continue;
        }
        if (/^(web|browser|search)/.test(m.recipient || "")) {
          const q = (() => { try { const j = JSON.parse(c.text || "{}"); return j.search_query?.[0]?.q || j.query || j.q || ""; } catch { return String(c.text || "").replace(/^search\(["']?|["']?\)$/g, ""); } })();
          if (q) t.blocks.push({ kind: "note", text: `[searched the web: "${String(q).slice(0, 200)}"]` });
          continue;
        }
        if (/python|code/.test(m.recipient || "") && c.text) {
          t.blocks.push({ kind: "code", lang: c.language && c.language !== "unknown" ? c.language : "python", code: c.text, output: "" });
          continue;
        }
        continue; // other tool calls (memory, image gen, …) aren't useful in a handoff
      }
      if (role === "tool") {
        if (ct === "execution_output" && c.text) {
          const code = [...t.blocks].reverse().find((b) => b.kind === "code" && !b.output);
          const out = T.toolOutput(c.text, 4000);
          if (code) code.output = out;
        }
        T.addSources(t.sources, gptSources(meta));
        if (ct === "tether_quote" && c.url) T.addSources(t.sources, [{ url: c.url, title: c.title || c.domain }]);
        void name;
        continue;
      }
      if (role === "assistant") {
        const parts = ct === "text" || ct === "multimodal_text" ? (c.parts || []).filter((p) => typeof p === "string") : [];
        const text = cleanGptText(parts.join("\n\n")).trim();
        if (text) t.blocks.push({ kind: "text", text });
        T.addSources(t.sources, gptSources(meta));
      }
    }

    for (const t of turns) {
      if (t.sources.length) t.blocks.push({ kind: "sources", items: t.sources });
      delete t.sources;
    }
    return {
      source: "chatgpt",
      title: json?.title || "",
      created: json?.create_time ? json.create_time * 1000 : null,
      model,
      turns: turns.filter((t) => t.blocks.length),
      outputs: [...outputs.values()],
    };
  }

  // ───────────────────────── HTML → Markdown (browser) ─────────────────────────
  const SKIP_SEL = [
    "button", "svg", "style", "script", "noscript", "template", "[aria-hidden='true']", "[hidden]",
    ".sr-only", ".visually-hidden", "[class*='copy']", "[class*='toolbar']", "[class*='action-bar']",
    // reasoning panels (not part of the answer)
    "[class*='think']", "[class*='reasoning']", "model-thoughts", ".thoughts-container",
  ].join(",");

  function htmlToMd(el) {
    const out = [];
    const inline = (node) => {
      let s = "";
      for (const n of node.childNodes) s += walkInline(n);
      return s;
    };
    function walkInline(n) {
      if (n.nodeType === 3) return n.nodeValue.replace(/\s+/g, " ");
      if (n.nodeType !== 1 || n.matches(SKIP_SEL)) return "";
      const tag = n.tagName;
      if (tag === "BR") return "\n";
      if (tag === "CODE") return "`" + n.textContent + "`";
      if (tag === "STRONG" || tag === "B") { const t = inline(n).trim(); return t ? `**${t}**` : ""; }
      if (tag === "EM" || tag === "I") { const t = inline(n).trim(); return t ? `*${t}*` : ""; }
      if (tag === "A") {
        const t = inline(n).trim();
        const href = n.getAttribute("href") || "";
        return /^https?:/i.test(href) && t ? `[${t}](${href})` : t;
      }
      if (tag === "IMG") return n.alt ? `[image: ${n.alt} — not exported]` : "[image — not exported]";
      if (isBlock(n)) { flush(); block(n); return ""; }
      return inline(n);
    }
    const BLOCKS = /^(P|DIV|SECTION|ARTICLE|H[1-6]|UL|OL|LI|PRE|BLOCKQUOTE|TABLE|HR|FIGURE|DETAILS)$/;
    const isBlock = (n) => BLOCKS.test(n.tagName) || /^(CODE-BLOCK|RESPONSE-ELEMENT|MESSAGE-CONTENT)$/.test(n.tagName);
    let buf = "";
    const flush = () => {
      const t = buf.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      if (t) out.push(t);
      buf = "";
    };
    function codeBlock(pre) {
      const code = pre.querySelector("code") || pre;
      const cls = (code.className || "") + " " + (pre.className || "");
      let lang = (cls.match(/(?:language|lang)-([\w+#-]+)/) || [])[1] || "";
      if (!lang) {
        // many sites put the language in a header label above the code
        const hdr = pre.closest("code-block, [class*='code-block'], [class*='codeblock']")?.querySelector("[class*='lang'], [class*='header'] span, .code-block-decoration span");
        lang = (hdr?.textContent || "").trim().toLowerCase().replace(/[^\w+#-]/g, "").slice(0, 20);
      }
      return { lang, text: code.textContent.replace(/\n$/, "") };
    }
    function block(n) {
      const tag = n.tagName;
      if (n.matches(SKIP_SEL)) return;
      if (tag === "PRE" || (tag === "CODE-BLOCK" && n.querySelector("pre, code"))) {
        flush();
        const { lang, text } = codeBlock(tag === "PRE" ? n : n.querySelector("pre") || n);
        out.push(root.PulseTranscript ? root.PulseTranscript.fence(text, lang) : "```" + lang + "\n" + text + "\n```");
        return;
      }
      if (/^H[1-6]$/.test(tag)) { flush(); out.push("#".repeat(+tag[1]) + " " + inline(n).trim()); return; }
      if (tag === "HR") { flush(); out.push("---"); return; }
      if (tag === "UL" || tag === "OL") {
        flush();
        const items = [...n.children].filter((li) => li.tagName === "LI");
        out.push(items.map((li, i) => `${tag === "OL" ? `${i + 1}.` : "-"} ${liText(li)}`).join("\n"));
        return;
      }
      if (tag === "BLOCKQUOTE") { flush(); out.push(htmlToMd(n).split("\n").map((l) => "> " + l).join("\n")); return; }
      if (tag === "TABLE") { flush(); out.push(table(n)); return; }
      for (const c of n.childNodes) addInline(c);
      flush();
    }
    // Not `buf += walkInline(c)`: a nested block flushes buf while walkInline runs.
    function addInline(c) {
      const x = walkInline(c);
      buf += x;
    }
    function liText(li) {
      const parts = [];
      let s = "";
      for (const c of li.childNodes) {
        if (c.nodeType === 1 && (c.tagName === "UL" || c.tagName === "OL" || c.tagName === "PRE")) {
          if (s.trim()) parts.push(s.trim());
          s = "";
          parts.push(htmlToMd(c).split("\n").map((l) => "  " + l).join("\n"));
        } else s += c.nodeType === 1 && /^(P|DIV)$/.test(c.tagName) ? inline(c) + " " : walkInline(c);
      }
      if (s.trim()) parts.push(s.trim());
      return parts.join("\n");
    }
    function table(t) {
      const rows = [...t.querySelectorAll("tr")].map((r) => [...r.children].map((c) => inline(c).trim().replace(/\|/g, "\\|").replace(/\n/g, " ")));
      if (!rows.length) return "";
      const w = Math.max(...rows.map((r) => r.length));
      const line = (r) => "| " + Array.from({ length: w }, (_, i) => r[i] || "").join(" | ") + " |";
      return [line(rows[0]), "| " + Array(w).fill("---").join(" | ") + " |", ...rows.slice(1).map(line)].join("\n");
    }
    if (isBlock(el) || el.children.length) {
      for (const c of el.childNodes) {
        if (c.nodeType === 1 && isBlock(c)) { flush(); block(c); } else addInline(c);
      }
      flush();
    } else out.push(inline(el).trim());
    return out.filter(Boolean).join("\n\n").trim();
  }

  // ───────────────────────── page readers (browser) ─────────────────────────
  /**
   * Per-site strategies. Each returns [{role, el}] in page order, or [] if it doesn't match.
   * `content` (optional) narrows an element to the part holding the message text.
   */
  const DOM = {
    chatgpt: [
      () => [...document.querySelectorAll("[data-message-author-role]")].map((el) => ({ role: el.getAttribute("data-message-author-role") === "user" ? "user" : "assistant", el: el.querySelector(".markdown, .whitespace-pre-wrap") || el })),
    ],
    gemini: [
      () => [...document.querySelectorAll("user-query, model-response")].map((el) => ({
        role: el.tagName === "USER-QUERY" ? "user" : "assistant",
        el: el.tagName === "USER-QUERY" ? el.querySelector(".query-text, .query-content") || el : el.querySelector("message-content .markdown, .markdown, message-content") || el,
      })),
      () => [...document.querySelectorAll(".user-query-container, .response-container")].map((el) => ({ role: /user-query/.test(el.className) ? "user" : "assistant", el })),
    ],
    grok: [
      () => [...document.querySelectorAll("[data-testid='user-message'], [data-testid='assistant-message']")].map((el) => ({ role: /user/.test(el.dataset.testid) ? "user" : "assistant", el })),
      () => [...document.querySelectorAll("div.message-bubble, [class*='message-bubble']")]
        .filter((el) => !el.parentElement?.closest("[class*='message-bubble']"))
        .map((el) => ({ role: el.closest(".items-end, [class*='items-end']") ? "user" : "assistant", el: el.querySelector(".response-content-markdown, [class*='markdown']") || el })),
    ],
    deepseek: [
      () => [...document.querySelectorAll(".ds-message")].map((el) => {
        const md = [...el.querySelectorAll(".ds-markdown")].filter((m) => !m.closest("[class*='think']")).pop();
        return { role: md ? "assistant" : "user", el: md || el };
      }),
      () => [...document.querySelectorAll("[class*='message']")].filter((el) => el.querySelector(".ds-markdown") || el.matches("[class*='user']")).map((el) => ({ role: el.querySelector(".ds-markdown") ? "assistant" : "user", el: el.querySelector(".ds-markdown") || el })),
    ],
    qwen: [
      () => [...document.querySelectorAll(".chat-user-message, .chat-response-message, .user-message, .response-message")]
        .filter((el) => !el.parentElement?.closest(".chat-user-message, .chat-response-message, .user-message, .response-message"))
        .map((el) => ({ role: /user/.test(el.className) ? "user" : "assistant", el: el.querySelector(".markdown-content, .markdown-prose, .response-message-content, .user-message-content") || el })),
      () => [...document.querySelectorAll("[id^='message-']")].map((el) => ({ role: el.querySelector("[class*='user']") || /user/.test(el.className) ? "user" : "assistant", el: el.querySelector("[class*='markdown'], [class*='content']") || el })),
    ],
  };

  function domMessages(site) {
    for (const strat of DOM[site] || []) {
      let found = [];
      try {
        found = strat().filter((x) => x.el && (x.el.innerText || x.el.textContent || "").trim());
      } catch {}
      if (found.length) return found;
    }
    return [];
  }

  /** Long chats are virtualized: scroll to the top until no new messages load (bounded). */
  async function loadWholeChat(site, maxRounds = 12) {
    const first = () => domMessages(site)[0]?.el;
    const scroller = (el) => {
      for (let p = el?.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 10) return p;
      }
      return document.scrollingElement;
    };
    const sc = scroller(first());
    if (!sc) return;
    const keep = sc.scrollTop;
    let count = domMessages(site).length;
    for (let i = 0; i < maxRounds; i++) {
      sc.scrollTop = 0;
      await new Promise((r) => setTimeout(r, 700));
      const n = domMessages(site).length;
      if (n <= count && sc.scrollTop === 0) break;
      count = n;
    }
    sc.scrollTop = keep || sc.scrollHeight;
  }

  function pageTitle(site) {
    const t = (document.title || "").replace(/\s*[-|–—]\s*(ChatGPT|Gemini|Google Gemini|Grok|DeepSeek|Qwen.*|Qwen Chat)\s*$/i, "").trim();
    return /^(ChatGPT|Gemini|Grok|DeepSeek|Qwen|Qwen Chat|Google Gemini)$/i.test(t) ? "" : t;
  }

  async function readFromPage(site) {
    await loadWholeChat(site);
    const msgs = domMessages(site);
    const turns = [];
    for (const { role, el } of msgs) {
      const text = htmlToMd(el);
      if (!text) continue;
      const last = turns[turns.length - 1];
      if (last && last.role === role) last.blocks.push({ kind: "text", text });
      else turns.push({ role, at: null, blocks: [{ kind: "text", text }] });
    }
    return { source: site, title: pageTitle(site), url: location.href, turns, outputs: [] };
  }

  async function readChatGPT(convId) {
    try {
      const s = await fetch("/api/auth/session", { credentials: "include" }).then((r) => (r.ok ? r.json() : null));
      const token = s?.accessToken;
      const r = await fetch(`/backend-api/conversation/${encodeURIComponent(convId)}`, {
        credentials: "include",
        headers: token ? { Authorization: `Bearer ${token}`, Accept: "application/json" } : { Accept: "application/json" },
      });
      if (r.ok) {
        const chat = fromChatGPT(await r.json(), root.PulseTranscript);
        if (chat.turns.length) return { ...chat, url: location.href };
      }
    } catch {}
    return readFromPage("chatgpt");
  }

  /** Conversation id from the URL, per site (null on a blank/new chat). */
  const CHAT_ID = {
    claude: (p) => (p.match(/^\/chat\/([0-9a-f-]{36})/i) || [])[1],
    chatgpt: (p) => (p.match(/\/c\/([0-9a-f-]{20,})/i) || [])[1],
    gemini: (p) => (p.match(/\/app\/([0-9a-z_-]{8,})/i) || [])[1],
    grok: (p) => (p.match(/\/(?:c|chat)\/([0-9a-z_-]{8,})/i) || [])[1],
    deepseek: (p) => (p.match(/\/a\/chat\/s\/([0-9a-z_-]{8,})/i) || [])[1],
    qwen: (p) => (p.match(/\/c\/([0-9a-z_-]{8,})/i) || [])[1],
  };
  const chatIdOf = (site, path) => (CHAT_ID[site] ? CHAT_ID[site](path || "") || null : null);

  /** Read the open chat on `site`. Throws a friendly Error when nothing could be read. */
  async function readChat(site) {
    const id = chatIdOf(site, location.pathname);
    const chat = site === "chatgpt" && id ? await readChatGPT(id) : await readFromPage(site);
    if (!chat.turns.length) throw new Error("Pulse couldn't read this chat. Open a conversation with at least one message and try again.");
    return chat;
  }

  const api = { fromChatGPT, cleanGptText, htmlToMd, readChat, domMessages, chatIdOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseReaders = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
