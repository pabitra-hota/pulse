/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — conversation extraction.
 *
 * Input is either a claude.ai conversation (chat_conversations/{id}?tree=True) or an
 * already-normalized chat read from another AI site (see lib/readers.js):
 *   { source, title, created, model, turns:[{role, at, blocks}], outputs:[…] }
 * Output:
 *   • toMarkdown()  a clean, complete export
 *   • toFork()      a handoff briefing that carries the chat into a fresh chat on any
 *                   supported AI: goal, current state, unanswered question, artifacts,
 *                   recent turns — sized for the destination, with the full transcript
 *                   as a file when it doesn't fit — or just a highlighted excerpt.
 */
(function (root) {
  "use strict";

  const LANG_BY_TYPE = {
    "text/html": "html",
    "application/vnd.ant.react": "jsx",
    "text/markdown": "markdown",
    "image/svg+xml": "svg",
    "application/vnd.ant.mermaid": "mermaid",
    "application/json": "json",
    "text/css": "css",
    "text/plain": "",
  };
  const LANG_BY_EXT = {
    js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx",
    py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin", swift: "swift",
    c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", cs: "csharp", php: "php",
    html: "html", htm: "html", css: "css", scss: "scss", json: "json", yaml: "yaml", yml: "yaml",
    toml: "toml", md: "markdown", sh: "bash", bash: "bash", zsh: "bash", sql: "sql", xml: "xml", svg: "svg",
  };
  const FILE_TOOL_RE = /create_file|str_replace|text_editor|edit_file|write_file|file_edit/i;
  const SEARCH_TOOL_RE = /web_search|search|web_fetch|fetch|browse/i;
  const CODE_TOOL_RE = /^(repl|analysis|code_execution|code_interpreter|python|bash|execute)/i;

  /** Display names of the supported AIs. */
  const AI_NAMES = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", grok: "Grok", deepseek: "DeepSeek", qwen: "Qwen" };
  const aiName = (id) => AI_NAMES[id] || "AI";

  /**
   * How much text each destination's message box takes comfortably. Bigger briefings still
   * work: the rest goes into the attached transcript. ChatGPT turns pastes over ~10k chars into
   * an attachment by itself, and Gemini's box tops out around 32k, so those stay below that.
   */
  const INLINE_BUDGET = { claude: 60000, chatgpt: 9000, gemini: 24000, grok: 30000, deepseek: 30000, qwen: 30000 };

  // ───────────────────────── tree ─────────────────────────
  /** The active branch: from current_leaf_message_uuid (or the newest leaf) back to the root. */
  function linearize(conv) {
    const msgs = Array.isArray(conv?.chat_messages) ? conv.chat_messages : [];
    if (!msgs.length) return [];
    const byId = new Map(msgs.map((m) => [m.uuid, m]));
    let leaf = conv.current_leaf_message_uuid && byId.get(conv.current_leaf_message_uuid);
    if (!leaf) {
      const parents = new Set(msgs.map((m) => m.parent_message_uuid).filter(Boolean));
      const leaves = msgs.filter((m) => !parents.has(m.uuid));
      const time = (m) => Date.parse(m.created_at || "") || 0;
      leaf = leaves.reduce((a, b) => (!a || time(b) > time(a) || (time(b) === time(a) && (b.index ?? 0) > (a.index ?? 0)) ? b : a), null);
    }
    const chain = [];
    const seen = new Set();
    for (let m = leaf; m && !seen.has(m.uuid); m = byId.get(m.parent_message_uuid)) {
      seen.add(m.uuid);
      chain.push(m);
    }
    return chain.reverse();
  }

  // ───────────────────────── helpers ─────────────────────────
  function fence(content, lang = "") {
    const runs = String(content).match(/`{3,}/g) || [];
    const n = Math.max(3, ...runs.map((r) => r.length + 1));
    const f = "`".repeat(n);
    return `${f}${lang}\n${content}\n${f}`;
  }

  const langOfArtifact = (a) => a.language || LANG_BY_TYPE[a.type] || "";
  const langOfPath = (p) => LANG_BY_EXT[String(p).split(".").pop().toLowerCase()] || "";
  const bytes = (s) => (typeof TextEncoder !== "undefined" ? new TextEncoder().encode(s).length : String(s).length);
  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }
  /** Add {title,url} sources to a list without duplicates. */
  function addSources(list, items) {
    for (const it of items || []) {
      const url = it?.url || it?.metadata?.url || it?.details?.url || it?.source?.url;
      if (!url || typeof url !== "string" || !/^https?:/i.test(url)) continue;
      if (list.some((x) => x.url === url)) continue;
      list.push({ url, title: String(it.title || it.metadata?.title || it.details?.title || it.source?.title || url).trim().slice(0, 160) });
    }
    return list;
  }
  const textOf = (content) =>
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((x) => (typeof x === "string" ? x : x?.type === "text" ? x.text || "" : "")).filter(Boolean).join("\n")
        : "";
  function when(at) {
    const t = typeof at === "number" ? at : Date.parse(at || "");
    if (!Number.isFinite(t) || t <= 0) return "";
    return new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  }
  const NOT_EXPORTED = "content not exported, not included below";
  const ORIGINAL_CUT_RE = /(\b(output|result|response|content|text)\s+(was\s+)?truncated\b|<\/?truncated|\[truncated\b|\btruncated\b[^\n]{0,40}\d[\d,]*\s+(more\s+)?(lines|characters|chars|bytes|tokens|rows)|\(?\s*\d[\d,]*\s+more\s+(lines|characters|chars|bytes|rows)\s*\)?\s*\]?\s*$)/i;
  const cutByOriginal = (text) => ORIGINAL_CUT_RE.test(String(text).slice(-400));
  function exportCut(text, max) {
    const s = String(text);
    return s.length > max ? `${s.slice(0, max)}\n[truncated by the export after ${max.toLocaleString("en-US")} characters — the rest is not included]` : s;
  }
  function toolOutput(text, max) {
    const s = exportCut(text, max);
    return cutByOriginal(text) ? `${s}\n[output truncated in the original conversation, not an export limitation]` : s;
  }
  const clip = (s, n) => (s.length > n ? s.slice(0, n).trimEnd() + " …[trimmed]" : s);
  const quote = (s) => s.split("\n").map((l) => `> ${l}`).join("\n");

  function safeFilename(name) {
    return String(name || "conversation").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "conversation";
  }

  /** Apply an edit literally (no `$&` replacement patterns). */
  const applyEdit = (text, oldStr, newStr) => (text.includes(oldStr) ? text.replace(oldStr, () => newStr ?? "") : null);

  // ───────────────────────── extraction ─────────────────────────
  /**
   * Walk the active branch once. Each turn becomes typed blocks; artifacts and
   * files are tracked so later updates resolve to their final text.
   * Returns { turns:[{role, blocks}], outputs: Map(key → {kind,title|path,lang,body}) }.
   */
  function extract(conv) {
    const outputs = new Map();
    const turns = [];

    for (const m of linearize(conv)) {
      const role = m.sender === "human" ? "user" : "assistant";
      const blocks = [];
      const sources = [];
      let lastCode = null; // code-tool call waiting for its result
      const content = Array.isArray(m.content) && m.content.length ? m.content : m.text ? [{ type: "text", text: m.text }] : [];

      for (const c of content) {
        if (!c || typeof c !== "object") continue;
        if (c.type === "text" && c.text && c.text.trim()) {
          blocks.push({ kind: "text", text: c.text });
          if (Array.isArray(c.citations)) addSources(sources, c.citations);
          continue;
        }
        if (c.type === "tool_result") {
          const items = Array.isArray(c.content) ? c.content : [];
          addSources(sources, items.filter((x) => x?.type === "knowledge" || x?.url));
          if (lastCode && !lastCode.output) {
            const out = textOf(items.filter((x) => x?.type !== "knowledge")).trim() || (typeof c.content === "string" ? c.content.trim() : "");
            if (out) lastCode.output = toolOutput(out, 4000);
          }
          continue;
        }
        if (c.type === "knowledge" && (c.text || "").trim()) {
          const ktext = c.text.trim();
          blocks.push({ kind: "knowledge", title: c.title || c.metadata?.title || c.url || "attached source", text: ktext.length > 400 ? ktext.slice(0, 400) + "…" : ktext });
          continue;
        }
        if (c.type !== "tool_use") continue; // thinking, redacted thinking, … are left out

        const name = c.name || "tool";
        const input = c.input || {};
        lastCode = null;

        if (CODE_TOOL_RE.test(name) && typeof (input.code ?? input.command) === "string" && !/artifact/i.test(name)) {
          lastCode = { kind: "code", lang: /bash/i.test(name) ? "bash" : input.language || (/repl|analysis/i.test(name) ? "javascript" : "python"), code: input.code ?? input.command, output: "" };
          blocks.push(lastCode);
          continue;
        }
        if (SEARCH_TOOL_RE.test(name) && !FILE_TOOL_RE.test(name) && (input.query || input.url)) {
          blocks.push({ kind: "note", text: input.query ? `[searched the web: "${String(input.query).slice(0, 200)}"]` : `[read: ${String(input.url).slice(0, 300)} — page content not exported]` });
          continue;
        }

        if (/artifact/i.test(name)) {
          const key = `artifact:${input.id || c.id || input.title || "untitled"}`;
          const prev = outputs.get(key);
          if ((input.command === "create" || input.command === "rewrite" || !input.command) && typeof input.content === "string") {
            const o = { kind: "artifact", key, title: input.title || prev?.title || input.id || "Untitled artifact", lang: langOfArtifact({ language: input.language || prev?.lang, type: input.type }), type: input.type || prev?.type || "text/plain", body: input.content };
            outputs.set(key, o);
            blocks.push({ kind: "output", key, verb: prev ? "rewrote" : "created", body: o.body, title: o.title, lang: o.lang });
          } else if (input.command === "update" && prev && typeof input.old_str === "string") {
            const next = applyEdit(prev.body, input.old_str, input.new_str);
            if (next != null) {
              prev.body = next;
              prev.edited = true;
            }
            blocks.push({ kind: "note", text: `[updated artifact: ${prev.title}]` });
          } else {
            blocks.push({ kind: "note", text: `[artifact: ${input.title || input.id || "untitled"}]` });
          }
          continue;
        }

        if (FILE_TOOL_RE.test(name) || (input.path && (input.file_text != null || input.new_str != null))) {
          const path = input.path || input.file_path || "file";
          const key = `file:${path}`;
          const prev = outputs.get(key);
          const cmd = input.command || (input.file_text != null ? "create" : input.old_str != null ? "str_replace" : "edit");
          if (typeof input.file_text === "string" || (cmd === "create" && typeof input.content === "string")) {
            const body = input.file_text ?? input.content;
            outputs.set(key, { kind: "file", key, title: path, path, lang: langOfPath(path), type: "file", body });
            blocks.push({ kind: "output", key, verb: prev ? "rewrote" : "created", body, title: path, lang: langOfPath(path) });
          } else if (typeof input.old_str === "string" && prev) {
            const next = applyEdit(prev.body, input.old_str, input.new_str);
            if (next != null) {
              prev.body = next;
              prev.edited = true;
            }
            blocks.push({ kind: "note", text: `[edited file: ${path}]` });
          } else {
            blocks.push({ kind: "note", text: `[${cmd} ${path}]` });
          }
          continue;
        }

        blocks.push({ kind: "note", text: `[used tool: ${name}]` });
      }

      for (const att of Array.isArray(m.attachments) ? m.attachments : []) {
        const body = typeof att.extracted_content === "string" ? att.extracted_content : "";
        blocks.push({ kind: "attachment", name: att.file_name || "file", body: body ? exportCut(body, 20000) : "" });
      }
      for (const f of [...(m.files || []), ...(m.files_v2 || [])]) {
        if (f?.file_name) blocks.push({ kind: "file", name: f.file_name });
      }

      if (sources.length) blocks.push({ kind: "sources", items: sources });
      if (blocks.length) turns.push({ role, at: m.created_at || null, blocks });
    }
    return { turns, outputs };
  }

  /**
   * One shape for every source. A claude.ai conversation is extracted here; chats read from
   * other sites arrive already normalized (turns + outputs).
   */
  function normalize(input) {
    if (input && Array.isArray(input.turns)) {
      const outputs = input.outputs instanceof Map ? input.outputs : new Map((input.outputs || []).map((o, i) => [o.key || `out:${i}`, o]));
      return { source: input.source || "chatgpt", title: input.title || "", created: input.created || null, model: input.model || null, url: input.url || null, turns: input.turns, outputs };
    }
    const { turns, outputs } = extract(input);
    return { source: "claude", title: input?.name || "", created: input?.created_at || null, model: input?.model || null, url: null, turns, outputs };
  }

  /** Render one turn. mode "full" inlines artifact bodies; "crumb" leaves a pointer. */
  function renderTurn(turn, mode, opts = {}) {
    return turn.blocks
      .map((b) => {
        switch (b.kind) {
          case "text":
            return b.text.trim();
          case "note":
            return `*${b.text}*`;
          case "knowledge":
            return mode === "full" ? `> **Source:** ${b.title}\n>\n${quote(b.text)}` : `*[reference: ${b.title}]*`;
          case "output":
            return mode === "full" ? `**${b.verb === "rewrote" ? "Rewrote" : "Created"} \`${b.title}\`**\n\n${fence(b.body, b.lang)}` : `*[${b.verb} \`${b.title}\` — final version listed above]*`;
          case "attachment":
            if (!b.body) return `*[attachment: ${b.name} — ${NOT_EXPORTED}]*`;
            if (mode === "full" || opts.attachments === "full") return `<details><summary>Attachment: ${b.name}</summary>\n\n${fence(b.body)}\n</details>`;
            return `*[attachment: ${b.name} — ${opts.attachments === "in-file" ? "content in the attached transcript file" : NOT_EXPORTED}]*`;
          case "file":
            return `*[file: ${b.name} — ${NOT_EXPORTED}]*`;
          case "code":
            return `${fence(b.code, b.lang)}${b.output ? `\n\nOutput:\n\n${fence(b.output)}` : ""}`;
          case "sources":
            return mode === "brief"
              ? `*[${b.items.length} source${b.items.length === 1 ? "" : "s"}: ${b.items.slice(0, 3).map((x) => x.title).join("; ")}${b.items.length > 3 ? "; …" : ""}]*`
              : `Sources:\n${b.items.map((x) => `- [${x.title.replace(/[[\]]/g, "")}](${x.url})`).join("\n")}`;
          default:
            return "";
        }
      })
      .filter(Boolean)
      .join("\n\n");
  }

  const hasAttachmentText = (turns) => turns.some((t) => t.blocks.some((b) => b.kind === "attachment" && b.body));
  function fileRefs(turn, opts) {
    const refs = turn.blocks.filter((b) => b.kind === "attachment" || b.kind === "file");
    return refs.length ? renderTurn({ blocks: refs }, "crumb", opts) : "";
  }
  const plainText = (turn) => turn.blocks.filter((b) => b.kind === "text").map((b) => b.text.trim()).join("\n\n");

  // ───────────────────────── export ─────────────────────────
  function toMarkdown(input, meta = {}) {
    const chat = normalize(input);
    const { turns, outputs } = chat;
    const ai = aiName(chat.source);
    const title = (chat.title || "").trim() || "Untitled conversation";
    const lines = [`# ${title}`, ""];
    const info = [];
    const started = Date.parse(chat.created || turns[0]?.at || "");
    if (Number.isFinite(started)) info.push(`started ${new Date(started).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}`);
    info.push(`exported ${new Date(meta.now || Date.now()).toLocaleString()}`, `${turns.length} messages`);
    if (chat.source !== "claude") info.push(`from ${ai}`);
    if (chat.model) info.push(`model: ${chat.model}`);
    const url = meta.url || chat.url;
    if (url) info.push(url);
    lines.push(`> ${info.join(" · ")}`, "");
    for (const t of turns) {
      const body = renderTurn(t, "full");
      if (!body) continue;
      lines.push(t.role === "user" ? "## You" : `## ${ai}`, "");
      const w = when(t.at);
      if (w) lines.push(`<sub>${w}</sub>`, "");
      lines.push(body, "");
    }
    // Artifacts/files edited after they were created: the transcript shows them as first
    // written, so end with their final text.
    const edited = [...outputs.values()].filter((o) => o.edited);
    if (edited.length) {
      lines.push("---", "", "## Final versions (after later edits)", "");
      for (const o of edited) lines.push(`### \`${o.title}\``, "", fence(o.body, o.lang), "");
    }
    return lines.join("\n");
  }


  // ───────────────────────── compaction ─────────────────────────
  // Like a model's own context compaction, but offline and deterministic: the whole conversation is
  // folded into a structured summary (goal, requirements, decisions, a one-line-per-turn timeline,
  // current state, open questions), the latest turns stay verbatim, and the full transcript goes in
  // the attached file so nothing is lost.
  const est = (s) => Math.ceil(String(s).length / 4); // ~4 characters per token
  const FILLER_START = /^(?:(?:sure|certainly|of course|absolutely|great|perfect|got it|okay|ok|alright|good (?:question|idea|catch|point)|great (?:question|idea|catch|point)|happy to help|thanks?(?: you)?(?: for [^.!?\n]{0,60})?)[,.!:\s]+)+|^i'?d be (?:happy|glad) to[^.!?\n]*[.!?]\s*|^here(?:'s| is| are) (?:the |a |an |your )?[^.!?\n:]{0,50}:\s*/i;
  const REQ_RE = /\b(must|should(?:n'?t| not)?|need(?:s)? to|have to|has to|don'?t|do not|never|always|make sure|ensure|avoid|without|instead|only|prefer|i want|i need|i'd like|please|keep|no more than|at least|at most|limit|required?|constraint|deadline|budget|format|tone|style)\b/i;
  const DEC_RE = /\b(?:i(?:'ll| will|'ve| have) (?:now )?(?:use|used|switch(?:ed)?|add(?:ed)?|chang(?:e|ed)|replac(?:e|ed)|remov(?:e|ed)|implement(?:ed)?|fix(?:ed)?|updat(?:e|ed)|refactor(?:ed)?|creat(?:e|ed)|mov(?:e|ed)|renam(?:e|ed))|(?:we|let's) (?:use|go with|switch|keep|stick with)|decided|going with|the (?:root cause|cause|issue|problem|bug|fix|solution|answer) (?:is|was)|(?:now|this) (?:uses|works|supports|returns|handles|fixes)|resolved)\b/i;
  const FILE_RE = /\b(?:[\w.-]+\/)*[\w-]+\.(?:js|mjs|cjs|ts|tsx|jsx|py|ipynb|java|go|rs|rb|php|css|scss|html|vue|svelte|json|ya?ml|md|sql|sh|c|cc|cpp|h|hpp|cs|swift|kt|toml|txt|csv|xlsx|pdf|docx|env|lock|gradle|xml)\b/g;
  const URL_RE = /https?:\/\/[^\s)>\]"'`]+/g;

  /** Text without code bodies or markdown noise: code becomes a short "[js code, 40 lines]" marker. */
  function prose(text) {
    return String(text || "")
      .replace(/(`{3,})(\w*)[^\n]*\n([\s\S]*?)\1/g, (_, f, lang, body) => ` [${lang ? `${lang} ` : ""}code, ${body.split("\n").filter(Boolean).length} lines] `)
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*|__|`/g, "")
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "• ")
      .replace(/\n{2,}/g, "\n")
      .trim();
  }
  const sentencesOf = (text) => prose(text).split(/(?<=[.!?])\s+|\n+/).map((x) => x.replace(/^•\s*/, "").trim()).filter(Boolean);
  const normKey = (x) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  /** One line for a turn: the first sentence(s), section headings, and what it produced. */
  function gistOf(turn, max) {
    const text = plainText(turn);
    let g = prose(text).replace(/\s+/g, " ").trim();
    if (turn.role === "assistant") g = g.replace(FILLER_START, "").trim();
    const heads = (text.match(/^#{1,4}\s+(.+)$/gm) || []).map((h) => h.replace(/^#+\s+/, "").replace(/[*_`]/g, "").trim()).slice(0, 4);
    const extras = [];
    for (const b of turn.blocks) {
      if (b.kind === "output") extras.push(`${b.verb === "rewrote" ? "rewrote" : "wrote"} \`${b.title}\``);
      else if (b.kind === "code") extras.push("ran code");
      else if (b.kind === "sources") extras.push(`searched ${b.items.length} source${b.items.length === 1 ? "" : "s"}`);
      else if (b.kind === "attachment" || b.kind === "file") extras.push(`attached ${b.name}`);
    }
    let first = clipPlain(g, max);
    if (heads.length > 1 && first.length + 30 < max) first = clipPlain(`${first} (sections: ${heads.join("; ")})`, max);
    const tail = [...new Set(extras)].slice(0, 4).join(", ");
    return [first, tail && `[${tail}]`].filter(Boolean).join(" ");
  }
  const clipPlain = (x, n) => (x.length > n ? x.slice(0, Math.max(0, n - 1)).replace(/\s+\S*$/, "") + "…" : x);

  /** Requirements and preferences the user stated anywhere in the chat (newest kept, in order). */
  function requirementsOf(turns, cap = 12) {
    const seen = new Set();
    const out = [];
    for (const t of turns) {
      if (t.role !== "user") continue;
      for (const sn of sentencesOf(plainText(t))) {
        if (sn.length < 12 || sn.length > 400 || !REQ_RE.test(sn) || /^\[.*code/.test(sn)) continue;
        const k = normKey(sn);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(clipPlain(sn, 220));
      }
    }
    return out.slice(-cap);
  }

  /** Decisions, fixes and conclusions the assistant stated (newest kept, in order). */
  function decisionsOf(turns, cap = 10) {
    const seen = new Set();
    const out = [];
    for (const t of turns) {
      if (t.role !== "assistant") continue;
      for (const sn of sentencesOf(plainText(t))) {
        if (sn.length < 15 || sn.length > 400 || !DEC_RE.test(sn) || sn.endsWith("?")) continue;
        const k = normKey(sn);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(clipPlain(sn, 200));
      }
    }
    return out.slice(-cap);
  }

  /** Files and links that came up, so names stay exact in the new chat. */
  function mentionsOf(turns, skip) {
    const files = new Set(), urls = new Set();
    for (const t of turns) {
      const text = plainText(t);
      for (const m of text.match(FILE_RE) || []) if (!skip.has(m) && !/^\d/.test(m)) files.add(m);
      for (const m of text.match(URL_RE) || []) urls.add(m.replace(/[.,;:]+$/, ""));
      for (const b of t.blocks) if ((b.kind === "attachment" || b.kind === "file") && b.name && !skip.has(b.name)) files.add(b.name);
    }
    return { files: [...files].slice(0, 15), urls: [...urls].slice(0, 8) };
  }

  /** The timeline of older turns at a level of detail: 2 rich, 1 short, 0 your messages only, -1 sampled. */
  function timelineOf(turns, offset, level, ai) {
    if (!turns.length || level < -1) return [];
    const lines = [];
    let prevQ = "";
    turns.forEach((t, i) => {
      const n = offset + i + 1;
      if (t.role === "assistant") {
        const qs = sentencesOf(plainText(t)).filter((x) => x.endsWith("?"));
        prevQ = qs.length ? qs[qs.length - 1] : "";
        if (level >= 1) lines.push(`${n}. ${ai}: ${gistOf(t, level === 2 ? 180 : 90)}`);
        return;
      }
      let g = gistOf(t, level === 2 ? 220 : level === 1 ? 140 : 120);
      // "yes" / "do it" mean nothing on their own: say what they answered
      if (prevQ && prose(plainText(t)).length < 30) g += ` (answering: "${clipPlain(prevQ, 90)}")`;
      lines.push(`${n}. You: ${g}`);
    });
    if (level === -1 && lines.length > 16) {
      const head = lines.slice(0, 3), rest = lines.slice(-12);
      return [...head, `… ${lines.length - 15} more of your messages in the attached transcript …`, ...rest];
    }
    return lines;
  }

  // ───────────────────────── fork ─────────────────────────
  const MIN_SELECTION = 20;
  const isMeaningfulSelection = (s) => typeof s === "string" && s.replace(/\s+/g, "").length >= MIN_SELECTION;

  /** Full transcript for the attached file: every turn, final artifacts first. */
  function fullTranscript(chat, outs, now) {
    const ai = aiName(chat.source);
    const title = chat.title || "Untitled chat";
    const full = [`# Full transcript — ${title}`, "", `${chat.turns.length} turns · from ${ai} · exported ${new Date(now || Date.now()).toLocaleString()}`, ""];
    if (outs.length) {
      full.push("## Final artifacts & files", "");
      for (const o of outs) full.push(`### \`${o.title}\``, "", fence(o.body, o.lang), "");
    }
    full.push("## Conversation", "");
    for (const t of chat.turns) {
      const w = when(t.at);
      full.push(`**${t.role === "user" ? "User" : ai}:**${w ? ` <sub>${w}</sub>` : ""}`, "", renderTurn(t, "crumb", { attachments: "full" }), "");
    }
    return full.join("\n");
  }

  /**
   * Build a handoff briefing.
   * @param input  claude.ai conversation JSON or a normalized chat
   * @param opts   { selection, draft, dest, recentTurns=10, maxInline=INLINE_BUDGET[dest]||60000, now }
   * @returns { mode, title, text, fileText|null, filename|null, turns, outputs, truncated, pending }
   */
  function toFork(input, opts = {}) {
    const chat = normalize(input);
    const ai = aiName(chat.source);
    const title = (chat.title || "").trim() || "Untitled chat";
    const maxInline = opts.maxInline ?? INLINE_BUDGET[opts.dest] ?? 60000;
    const { turns, outputs } = chat;
    const draft = (opts.draft || "").trim();
    const firstAsk = turns.find((t) => t.role === "user");
    const lastReply = [...turns].reverse().find((t) => t.role === "assistant" && plainText(t));
    // The chat ended on the user's message: usually the limit hit before the AI could answer.
    const pending = turns.length && turns[turns.length - 1].role === "user" ? turns[turns.length - 1] : null;
    const draftBlock = draft ? ["", "**Draft I was writing in that chat (not sent yet):**", quote(clip(draft, 4000))] : [];

    if (isMeaningfulSelection(opts.selection)) {
      const lines = [`I'm bringing over an excerpt from a ${ai} conversation ("${title}"). Please focus on this passage — the rest of that conversation isn't included.`];
      if (firstAsk) lines.push("", `*That conversation started with:* ${clip(plainText(firstAsk).replace(/\s+/g, " "), 240)}`);
      lines.push("", "**Excerpt:**", quote(opts.selection.trim()), ...draftBlock, "", "My question about it:", "");
      return { mode: "selection", title, text: lines.join("\n"), fileText: null, filename: null, turns: turns.length, outputs: 0, truncated: false, pending: false };
    }

    const outs = [...outputs.values()];
    const att = { attachments: hasAttachmentText(turns) ? "in-file" : "none" };
    const withRefs = (turn, text) => [text, fileRefs(turn, att)].filter(Boolean).join("\n\n");
    const hist = pending ? turns.slice(0, -1) : turns;

    // What carries over no matter how much is cut: goal, requirements, decisions, state, open questions.
    const reqs = requirementsOf(turns);
    const decs = decisionsOf(hist.filter((t) => t !== lastReply));
    const ments = mentionsOf(turns, new Set(outs.map((o) => o.title)));
    const openQs = lastReply ? sentencesOf(plainText(lastReply)).filter((x) => x.endsWith("?")).slice(-4) : [];

    const head = [
      `I'm moving a conversation I had with ${ai} ("${title}") into this chat so we can keep going. You can't see that chat, so everything you need is below: a compacted summary of the whole conversation, then the latest turns word for word. Treat it as our shared history: finished work stays finished, earlier decisions and my requirements still stand, and please don't start over or repeat what's done.`,
      "",
      `**Conversation:** ${title} · ${turns.length} turns${outs.length ? ` · ${outs.length} artifact${outs.length === 1 ? "" : "s"}/file${outs.length === 1 ? "" : "s"}` : ""}`,
    ];
    if (firstAsk && firstAsk !== pending) head.push("", "**Original goal:**", quote(withRefs(firstAsk, clip(plainText(firstAsk), 800)) || renderTurn(firstAsk, "crumb", att)));
    if (reqs.length) head.push("", "**My requirements & preferences (they still apply):**", ...reqs.map((r) => `- ${r}`));
    if (decs.length) head.push("", "**Decisions & progress so far:**", ...decs.map((d) => `- ${d}`));
    const stateBlock = (inRecent) =>
      lastReply ? ["", `**Where it got to (${ai}'s last reply, start):**`, quote(inRecent ? clipPlain(prose(plainText(lastReply)).replace(/\s+/g, " "), 160) + " (full reply below)" : clip(plainText(lastReply), 900))] : [];
    const tailInfo = [];
    if (openQs.length) tailInfo.push("", `**Open questions ${ai} asked me:**`, ...openQs.map((q) => `- ${clipPlain(q, 200)}`));
    if (ments.files.length || ments.urls.length) {
      tailInfo.push("", `**Files & links mentioned:** ${[...ments.files.map((f) => `\`${f}\``), ...ments.urls].join(", ")}`);
    }
    if (outs.length) {
      tailInfo.push("", "**Artifacts & files (final versions are included):**");
      for (const o of outs) tailInfo.push(`- \`${o.title}\` — ${o.kind === "file" ? "file" : o.type || "artifact"}, ${fmtBytes(bytes(o.body))}`);
    }

    const pendingBlock = pending ? ["", `**My last message — ${ai} never answered it (I ran out of messages there):**`, quote(withRefs(pending, clip(plainText(pending), 6000)) || renderTurn(pending, "crumb", att))] : [];
    const how = pending
      ? ["", "---", "**What to do now:** read the history, then answer my last message above, continuing exactly where the conversation left off."]
      : ["", "---", "**What to do now:** read the history and reply in one or two lines confirming where we are; then help with my next request below.", "", "My next request:", ""];
    const tail = [...draftBlock, ...how];

    const outBodies = outs.length ? ["", "### Final versions", "", ...outs.map((o) => `#### \`${o.title}\`\n\n${fence(o.body, o.lang)}\n`)] : [];
    const FULL_RECENT = 4; // the newest turns stay whole; older "recent" turns are trimmed
    const build = (recentN, withOutputs, level) => {
      const recent = recentN > 0 ? hist.slice(-recentN) : [];
      const older = hist.slice(0, hist.length - recent.length);
      let clipped = false;
      const verbatim = recent.map((t, i) => {
        let body = renderTurn(t, "crumb", att);
        if (recent.length - i > FULL_RECENT && body.length > 1500) {
          body = clip(body, 1500);
          clipped = true;
        }
        return `**${t.role === "user" ? "User" : ai}:**\n${body}\n`;
      });
      const timeline = timelineOf(older, 0, level, ai);
      const earlier = older.length
        ? ["", `### Earlier in the conversation (compacted: ${older.length} turn${older.length === 1 ? "" : "s"}, one line each — full text in the attached transcript)`, "", ...(timeline.length ? timeline : ["*(left out to fit; see the attached transcript)*"])]
        : [];
      const transcript = recent.length
        ? ["", older.length ? `### Recent conversation (last ${recent.length} of ${hist.length} turns, word for word)` : "### Conversation", "", ...verbatim]
        : [];
      const inRecent = !!lastReply && recent.includes(lastReply);
      const text = [...head, ...stateBlock(inRecent), ...tailInfo, ...(withOutputs ? outBodies : []), ...earlier, ...transcript, ...pendingBlock, ...tail].join("\n");
      return { text, omitted: older.length, clipped };
    };

    // Richest version that fits the destination: trim older detail first, then fewer verbatim turns,
    // then leave the artifact bodies to the attached transcript.
    const R = opts.recentTurns ?? 10;
    const plans = [[R, true, 2], [R, true, 1], [6, true, 2], [6, true, 1], [6, true, 0], [4, true, 1], [4, true, 0], [4, true, -1],
      [6, false, 1], [3, false, 0], [3, false, -1], [1, false, -1], [0, false, -1]];
    let fit = null;
    let truncated = false;
    for (const [n, withOut, level] of plans) {
      const b = build(n, withOut, level);
      if (b.text.length <= maxInline) {
        fit = b;
        truncated = !withOut && outs.length > 0;
        break;
      }
    }
    if (!fit) {
      truncated = true;
      const note = ["", "### Conversation", "", `*The conversation is too long to paste here (${fmtBytes(bytes(build(10, true, 2).text))}); the full transcript is attached as a file — please read it first.*`];
      let text = [...head, ...note, ...pendingBlock, ...tail].join("\n");
      if (text.length > maxInline) text = [head[0], ...note, ...pendingBlock.map((l) => clip(l, 1500)), ...tail].join("\n");
      fit = { text, omitted: hist.length, clipped: true };
    }

    const full = fullTranscript(chat, outs, opts.now);
    const needFile = fit.omitted > 0 || fit.clipped || truncated || att.attachments === "in-file";
    return {
      mode: "full",
      title,
      text: fit.text,
      fileText: needFile ? full : null,
      filename: needFile ? `${safeFilename(title).replace(/\s+/g, "-")}.transcript.md` : null,
      turns: turns.length,
      outputs: outs.length,
      truncated,
      pending: !!pending,
      compacted: fit.omitted,
      tokens: est(fit.text),
      fullTokens: est(full),
    };
  }

  const api = { linearize, extract, normalize, toolOutput, renderTurn, toMarkdown, toFork, isMeaningfulSelection, safeFilename, fence, addSources, AI_NAMES, INLINE_BUDGET };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseTranscript = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
