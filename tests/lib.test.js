/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
const test = require("node:test");
const assert = require("node:assert/strict");
const U = require("../lib/usage.js");
const Fc = require("../lib/forecast.js");
const H = require("../lib/history.js");
const T = require("../lib/transcript.js");
const Fmt = require("../lib/format.js");

const HOUR = 3600e3;
const NOW = Date.parse("2026-12-07T12:00:00Z");

// ── normalizeUsage ──
test("parses the top-level window shape", () => {
  const raw = {
    five_hour: { utilization: 43, resets_at: "2026-12-07T14:00:00Z" },
    seven_day: { utilization: 21.5, resets_at: "2026-12-10T00:00:00Z" },
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 3, resets_at: null },
    extra_usage: { is_enabled: true, monthly_limit: 50, used_credits: 12.5, utilization: 25 },
  };
  const n = U.normalizeUsage(raw);
  assert.deepEqual(n.windows.map((w) => w.id), ["five_hour", "seven_day", "seven_day_sonnet"]);
  assert.equal(n.windows[0].pct, 43);
  assert.equal(n.windows[0].kind, "session");
  assert.equal(n.windows[0].resetsAt, Date.parse("2026-12-07T14:00:00Z"));
  assert.equal(n.windows[2].resetsAt, null);
  assert.deepEqual(n.extra, { used: 12.5, limit: 50, pct: 25, currency: null, resetsAt: null });
});

test("parses the limits[] array shape and aliases", () => {
  const n = U.normalizeUsage({
    limits: [
      { id: "5h", utilization: "61.2", resets_at: 1765123200 },
      { name: "weekly", used: 30, limit: 120, reset_at: "2026-12-10T00:00:00Z" },
      { type: "seven_day_research", utilization: 5 },
      { nothing: true },
    ],
  });
  assert.deepEqual(n.windows.map((w) => w.id), ["five_hour", "seven_day", "seven_day_research"]);
  assert.equal(n.windows[0].pct, 61.2);
  assert.equal(n.windows[0].resetsAt, 1765123200 * 1000);
  assert.equal(n.windows[1].pct, 25);
  assert.equal(n.windows[2].label, "Weekly · Research");
});

test("parses the limits[] kind/percent shape and the spend money node", () => {
  const n = U.normalizeUsage({
    five_hour: null, seven_day: null,
    limits: [
      { kind: "session", percent: 12, resets_at: "2026-12-07T14:00:00Z" },
      { kind: "weekly_all", percent: 30 },
      { group: "weekly_code", percent: 7 },
      { kind: "weekly_cowork", percent: 1 },
    ],
    spend: { used: { amount_minor: 1234, exponent: 2, currency: "USD" }, limit: { amount_minor: 5000, exponent: 2 }, percent: 24.68 },
  });
  assert.deepEqual(n.windows.map((w) => [w.id, w.pct]), [["five_hour", 12], ["seven_day", 30], ["seven_day_omelette", 7], ["seven_day_cowork", 1]]);
  assert.equal(n.windows[2].label, "Weekly · Claude Code");
  assert.deepEqual(n.extra, { used: 12.34, limit: 50, pct: 24.68, currency: "USD", resetsAt: null });
  assert.equal(U.normalizeUsage({ overage: { used_cents: 250, limit_cents: 1000 } }).extra.pct, 25);
  assert.equal(U.normalizeUsage({ extra_usage: { enabled: false, used: 1, limit: 2 } }).extra, null);
  assert.equal(U.bindingWindow(n.windows).id, "seven_day");
});

test("survives junk input", () => {
  for (const raw of [null, undefined, 42, "x", [], { five_hour: "nope" }, { limits: "nope" }]) {
    assert.deepEqual(U.normalizeUsage(raw).windows, []);
  }
  assert.equal(U.normalizeUsage({ five_hour: { utilization: 140 } }).windows[0].pct, 100);
});

// ── mergeMonotonic ──
const win = (pct, resetsAt = NOW + 2 * HOUR, extra = {}) => ({ id: "five_hour", pct, resetsAt, ...extra });

test("holds a higher value against a lagging lower reading in the same window", () => {
  const out = U.mergeMonotonic([win(50)], [win(40)], NOW);
  assert.equal(out[0].pct, 50);
  assert.equal(out[0].held, true);
});

test("accepts higher readings immediately", () => {
  const out = U.mergeMonotonic([win(50)], [win(55)], NOW);
  assert.equal(out[0].pct, 55);
  assert.equal(out[0].held, false);
});

test("releases the hold after holdMs", () => {
  const first = U.mergeMonotonic([win(50)], [win(40)], NOW);
  const later = U.mergeMonotonic(first, [win(40)], NOW + 4 * 60e3);
  assert.equal(later[0].pct, 40);
});

test("accepts a drop when the window reset", () => {
  assert.equal(U.mergeMonotonic([win(90, NOW - 1000)], [win(2, NOW + 5 * HOUR)], NOW)[0].pct, 2);
  assert.equal(U.mergeMonotonic([win(90, NOW + HOUR)], [win(2, NOW + 5 * HOUR)], NOW)[0].pct, 2);
});

test("a big drop in the same window is a reset, not lag", () => {
  const out = U.mergeMonotonic([win(70)], [win(0)], NOW);
  assert.equal(out[0].pct, 0);
  assert.equal(out[0].held, false);
  assert.equal(U.mergeMonotonic([win(43)], [win(41)], NOW)[0].held, true);
});

test("windows cleared by a used reset are never held", () => {
  assert.equal(U.mergeMonotonic([win(50)], [win(40)], NOW, undefined, { cleared: ["five_hour"] })[0].pct, 40);
  assert.equal(U.mergeMonotonic([win(50)], [win(40)], NOW, undefined, { cleared: "all" })[0].pct, 40);
  assert.equal(U.mergeMonotonic([win(50)], [win(40)], NOW, undefined, { cleared: ["seven_day"] })[0].held, true);
});

test("clearedByGrants spots a used free reset", () => {
  const g = (left, clears = ["five_hour", "seven_day"]) => ({ id: "full-reset", left, endsAt: NOW + 3 * 864e5, clears });
  assert.deepEqual(U.clearedByGrants([g(1)], [g(0)], NOW), ["five_hour", "seven_day"]);
  assert.deepEqual(U.clearedByGrants([g(1)], [], NOW), ["five_hour", "seven_day"]);
  assert.equal(U.clearedByGrants([g(1, [])], [], NOW), "all");
  assert.equal(U.clearedByGrants([g(1)], [g(1)], NOW), null);
  assert.equal(U.clearedByGrants([g(1)], null, NOW), null);
  assert.equal(U.clearedByGrants([{ ...g(1), endsAt: NOW - 1000 }], [], NOW), null);
});

test("codename limits get a plain label and stay out of the way", () => {
  const n = U.normalizeUsage({
    five_hour: { utilization: 20 },
    seven_day: { utilization: 30 },
    maple_sundial: { utilization: 80 },
    seven_day_maple_sundial: { utilization: 85 },
  });
  const labels = n.windows.map((w) => w.label).join(" | ");
  assert.ok(!/maple|sundial/i.test(labels), labels);
  assert.equal(n.windows.find((w) => w.id === "maple_sundial").label, "Other limit");
  assert.equal(n.windows.find((w) => w.id === "seven_day_maple_sundial").label, "Weekly \u00b7 other limit");
  assert.equal(U.topWeekly(n.windows).id, "seven_day");
  const close = U.normalizeUsage({ seven_day: { utilization: 30 }, seven_day_maple_sundial: { utilization: 95 } });
  assert.equal(U.topWeekly(close.windows).id, "seven_day_maple_sundial");
});

// ── forecast ──
test("linearRate gives percent per hour", () => {
  const r = Fc.linearRate([{ t: 0, v: 10 }, { t: HOUR / 2, v: 15 }, { t: HOUR, v: 20 }]);
  assert.ok(Math.abs(r - 10) < 1e-9);
  assert.equal(Fc.linearRate([{ t: 0, v: 1 }, { t: 1000, v: 2 }]), null); // span too short
});

test("forecast predicts hitting the limit before reset", () => {
  const w = { pct: 60, resetsAt: NOW + 3 * HOUR, lenMs: 5 * HOUR, kind: "session" };
  const series = [{ t: NOW - 30 * 60e3, v: 40 }, { t: NOW - 15 * 60e3, v: 50 }];
  const f = Fc.forecast(w, series, NOW);
  assert.equal(f.status, "will-hit");
  assert.ok(Math.abs(f.rate - 40) < 1e-6);
  assert.ok(Math.abs(f.hitAt - (NOW + HOUR)) < 1000);
  assert.ok(Math.abs(f.pace - 40) < 1e-6);
  assert.ok(Math.abs(f.sustainable - 40 / 3) < 1e-6);
});

test("forecast says safe / idle / maxed / learning", () => {
  const base = { resetsAt: NOW + HOUR, lenMs: 5 * HOUR, kind: "session" };
  assert.equal(Fc.forecast({ ...base, pct: 10 }, [{ t: NOW - 30 * 60e3, v: 9 }], NOW).status, "safe");
  assert.equal(Fc.forecast({ ...base, pct: 10 }, [{ t: NOW - 30 * 60e3, v: 10 }], NOW).status, "idle");
  assert.equal(Fc.forecast({ ...base, pct: 100 }, [], NOW).status, "maxed");
  assert.equal(Fc.forecast({ ...base, pct: 10 }, [], NOW).status, "learning");
});

// ── history ──
test("history dedups unchanged readings and prunes old ones", () => {
  let h = H.append([], [win(10)], NOW);
  h = H.append(h, [win(10)], NOW + 30e3);
  assert.equal(h.length, 1);
  h = H.append(h, [win(11)], NOW + 40e3);
  assert.equal(h.length, 2);
  h = H.append(h, [win(11)], NOW + 40e3 + 3 * 60e3);
  assert.equal(h.length, 3);
  const old = [{ t: NOW - 31 * 864e5, v: { five_hour: 1 } }];
  assert.equal(H.append(old, [win(5)], NOW).length, 1);
  assert.deepEqual(H.series(h, "five_hour").map((p) => p.v), [10, 11, 11]);
});

test("downsample keeps peaks", () => {
  const pts = Array.from({ length: 1000 }, (_, i) => ({ t: i, v: i === 500 ? 99 : 1 }));
  const d = H.downsample(pts, 0, 1000, 50);
  assert.ok(d.length <= 50);
  assert.ok(d.some((p) => p.v === 99));
});

// ── transcript ──
const conv = {
  name: "Build a widget",
  current_leaf_message_uuid: "m4",
  chat_messages: [
    { uuid: "m1", parent_message_uuid: null, sender: "human", content: [{ type: "text", text: "Make a widget" }] },
    { uuid: "m2", parent_message_uuid: "m1", sender: "assistant", content: [
      { type: "thinking", thinking: "secret" },
      { type: "text", text: "Here you go" },
      { type: "tool_use", name: "artifacts", input: { command: "create", id: "w", title: "Widget", type: "application/vnd.ant.code", language: "js", content: "let a = 1; // $& kept" } },
    ] },
    { uuid: "m2b", parent_message_uuid: "m1", sender: "assistant", content: [{ type: "text", text: "ABANDONED BRANCH" }] },
    { uuid: "m3", parent_message_uuid: "m2", sender: "human", text: "Change a to 2", attachments: [{ file_name: "notes.txt", extracted_content: "x```y" }] },
    { uuid: "m4", parent_message_uuid: "m3", sender: "assistant", content: [{ type: "tool_use", name: "artifacts", input: { command: "update", id: "w", old_str: "a = 1", new_str: "a = $&2" } }] },
  ],
};

test("linearize follows the active branch", () => {
  assert.deepEqual(T.linearize(conv).map((m) => m.uuid), ["m1", "m2", "m3", "m4"]);
});

test("markdown export includes text and artifacts, not thinking or other branches", () => {
  const md = T.toMarkdown(conv, { now: NOW });
  assert.match(md, /^# Build a widget/);
  assert.match(md, /## You\n\nMake a widget/);
  assert.match(md, /\*\*Created `Widget`\*\*/);
  assert.match(md, /```js\nlet a = 1;/);
  assert.match(md, /````\nx```y\n````/); // fence grows past inner backticks
  assert.doesNotMatch(md, /secret|ABANDONED/);
  assert.match(md, /## Final versions \(after later edits\)[\s\S]*let a = \$&2; \/\/ \$& kept/);
});

test("format helpers", () => {
  assert.equal(Fmt.duration(2 * HOUR + 14 * 60e3), "2h 14m");
  assert.equal(Fmt.duration(3 * 864e5 + 5 * HOUR), "3d 5h");
  assert.equal(Fmt.delta(0), "<1%");
  assert.equal(Fmt.delta(2), "+2%");
  assert.equal(Fmt.level(80), "warn");
  assert.equal(T.safeFilename('a/b:c*"d'), "a b c d");
  assert.equal(Fmt.prettyModel("claude-opus-4-1-20250805"), "Opus 4.1");
  assert.equal(Fmt.prettyModel("claude-sonnet-4-5-20250929"), "Sonnet 4.5");
  assert.equal(Fmt.prettyModel("claude-3-5-sonnet-latest"), "Sonnet 3.5");
  assert.equal(Fmt.prettyModel("claude-haiku-4-20250101"), "Haiku 4");
  assert.equal(Fmt.prettyModel("Opus 4.5"), "Opus 4.5");
});

test("fork: briefing, final artifact, recent turns, draft", () => {
  const f = T.toFork(conv, { draft: "also add tests" });
  assert.equal(f.mode, "full");
  assert.match(f.text, /Original goal:\*\*\n> Make a widget/);
  assert.match(f.text, /Where it got to \(Claude.s last reply, start\):\*\*\n> Here you go/);
  assert.ok(f.text.includes("let a = $&2; // $& kept"), "final artifact applied literally");
  assert.match(f.text, /Draft I was writing/);
  assert.match(f.text, /\[attachment: notes\.txt — content in the attached transcript file\]/);
  assert.match(f.fileText, /Attachment: notes\.txt[\s\S]*x```y/);
  assert.doesNotMatch(f.text, /secret|ABANDONED/);
});

test("fork: long chats attach the full transcript; oversized inline text is replaced by a note", () => {
  const msgs = [];
  for (let i = 0; i < 30; i++) {
    msgs.push({ uuid: `u${i}`, parent_message_uuid: i ? `u${i - 1}` : null, sender: i % 2 ? "assistant" : "human", content: [{ type: "text", text: `turn${i} ` + "z".repeat(3000) }] });
  }
  const c = { name: "long/chat", current_leaf_message_uuid: "u29", chat_messages: msgs };
  const f = T.toFork(c);
  assert.ok(f.fileText.includes("turn0") && f.fileText.includes("turn29"));
  assert.ok(!f.text.includes("turn5 ") && f.text.includes("turn29"));
  assert.match(f.text, /last 10 of 30 turns/);
  assert.equal(f.filename, "long-chat.transcript.md");
  // older turns are compacted to one line each instead of disappearing
  assert.match(f.text, /Earlier in the conversation \(compacted: 20 turns/);
  assert.match(f.text, /\n1\. You: turn0/);
  assert.ok(f.tokens < f.fullTokens / 2, `compacted ${f.tokens} vs full ${f.fullTokens} tokens`);
  // even a tight box still gets a summary of every part of the chat, not just a pointer to the file
  const tight = T.toFork(c, { maxInline: 5000 });
  assert.ok(tight.text.length <= 5000 && /compacted/.test(tight.text) && /You: turn0/.test(tight.text) && tight.fileText);
  const tiny = T.toFork(c, { maxInline: 1200 });
  assert.ok(tiny.truncated && /attached as a file/.test(tiny.text));
});

test("fork: selection mode carries only the excerpt", () => {
  const f = T.toFork(conv, { selection: "This exact highlighted passage matters a lot" });
  assert.equal(f.mode, "selection");
  assert.match(f.text, /> This exact highlighted passage/);
  assert.doesNotMatch(f.text, /let a/);
  assert.equal(T.toFork(conv, { selection: "tiny" }).mode, "full");
});

test("extract handles file-edit tools, knowledge and newest-leaf fallback", () => {
  const c = { name: "files", chat_messages: [
    { uuid: "a", parent_message_uuid: null, sender: "human", created_at: "2026-01-01T00:00:00Z", content: [{ type: "text", text: "write code" }] },
    { uuid: "b", parent_message_uuid: "a", sender: "assistant", created_at: "2026-01-01T00:01:00Z", content: [
      { type: "tool_use", name: "create_file", input: { path: "/app/main.py", file_text: "print(1)" } },
      { type: "tool_use", name: "str_replace", input: { path: "/app/main.py", old_str: "1", new_str: "2" } },
      { type: "knowledge", title: "Docs page", text: "content" },
      { type: "tool_use", name: "web_search", input: { query: "x" } } ] },
    { uuid: "old", parent_message_uuid: "a", sender: "assistant", created_at: "2025-12-01T00:00:00Z", content: [{ type: "text", text: "OLD" }] },
  ] };
  const { turns, outputs } = T.extract(c);
  assert.equal(turns.length, 2);
  assert.equal(outputs.get("file:/app/main.py").body, "print(2)");
  assert.equal(outputs.get("file:/app/main.py").lang, "python");
  const md = T.toMarkdown(c);
  assert.match(md, /\*\*Source:\*\* Docs page\n>\n> content/);
  assert.match(md, /searched the web: "x"/);
  assert.doesNotMatch(md, /OLD/);
});

test("reply budget weighs recent replies and counts what's left", () => {
  assert.equal(Fc.replyBudget(50, []), null);
  const b = Fc.replyBudget(40, [{ d: 1 }, { d: 1 }, { d: 4 }]);
  assert.ok(Math.abs(b.next - (1 + 2 + 12) / 6) < 1e-9);
  assert.equal(b.left, Math.floor(60 / b.next));
  assert.equal(Fc.replyBudget(10, [{ d: 0 }]).next, 0.3);
});

test("heatmap buckets positive increments by weekday and hour", () => {
  const t0 = new Date(2026, 11, 7, 10, 0).getTime(); // a Monday, 10:00 local
  const hist = [{ t: t0, v: { five_hour: 10 } }, { t: t0 + 60e3, v: { five_hour: 14 } }, { t: t0 + 120e3, v: { five_hour: 2 } }, { t: t0 + 3600e3, v: { five_hour: 5 } }];
  const { grid, max } = H.heatmap(hist, "five_hour");
  assert.equal(grid[1][10], 4);
  assert.equal(grid[1][11], 3);
  assert.equal(max, 4);
});

test("plan detection and top weekly", () => {
  assert.equal(U.planOf({ capabilities: ["chat", "claude_max"] }), "Max");
  assert.equal(U.planOf({ capabilities: ["chat", "claude_pro"] }), "Pro");
  assert.equal(U.planOf({ capabilities: ["chat", "raven"] }), "Team");
  assert.equal(U.planOf({ capabilities: ["chat"] }), "Free");
  const w = U.normalizeUsage({ seven_day: { utilization: 20 }, seven_day_opus: { utilization: 55 }, five_hour: { utilization: 90 } }).windows;
  assert.equal(U.topWeekly(w).id, "seven_day_opus");
});

// ───────────── cross-AI handoff (v1.3) ─────────────
const Rd = require("../lib/readers.js");

function gptConv() {
  const t0 = 1765100000;
  const nodes = [
    ["root", null, null],
    ["sys", "root", { author: { role: "system" }, content: { content_type: "text", parts: [""] }, metadata: { is_visually_hidden_from_conversation: true } }],
    ["u1", "sys", { author: { role: "user" }, create_time: t0, content: { content_type: "text", parts: ["Plot revenue growth"] } }],
    ["th", "u1", { author: { role: "assistant" }, content: { content_type: "thoughts", thoughts: [{ content: "SECRET" }] } }],
    ["py", "th", { author: { role: "assistant" }, recipient: "python", content: { content_type: "code", language: "unknown", text: "print(140/100)" } }],
    ["out", "py", { author: { role: "tool", name: "python" }, content: { content_type: "execution_output", text: "1.4" } }],
    ["a1", "out", { author: { role: "assistant" }, create_time: t0 + 5, metadata: { model_slug: "gpt-5", content_references: [{ items: [{ url: "https://ex.com/a", title: "Bench" }] }] },
      content: { content_type: "text", parts: ["Growth is 40%citeturn0search0."] } }],
    ["cv", "a1", { author: { role: "assistant" }, recipient: "canmore.create_textdoc", content: { content_type: "code", text: JSON.stringify({ name: "Report", type: "document", content: "Growth: 40%" }) } }],
    ["cu", "cv", { author: { role: "assistant" }, recipient: "canmore.update_textdoc", content: { content_type: "code", text: JSON.stringify({ updates: [{ pattern: "40%", replacement: "40% ($&)" }] }) } }],
    ["u2", "cu", { author: { role: "user" }, create_time: t0 + 60, content: { content_type: "text", parts: ["Now forecast next year"] } }],
    ["alt", "u1", { author: { role: "assistant" }, content: { content_type: "text", parts: ["ABANDONED"] } }],
  ];
  const mapping = {};
  for (const [id, parent, message] of nodes) mapping[id] = { id, parent, message, children: [] };
  for (const [id, parent] of nodes) if (parent) mapping[parent].children.push(id);
  return { title: "Revenue", create_time: t0, current_node: "u2", mapping };
}

test("ChatGPT conversation → normalized chat (branch, code+output, sources, canvas edits)", () => {
  const chat = Rd.fromChatGPT(gptConv(), T);
  assert.equal(chat.source, "chatgpt");
  assert.equal(chat.model, "gpt-5");
  assert.deepEqual(chat.turns.map((t) => t.role), ["user", "assistant", "user"]);
  const md = T.toMarkdown(chat);
  assert.match(md, /## ChatGPT/);
  assert.match(md, /print\(140\/100\)[\s\S]*Output:[\s\S]*1\.4/);
  assert.match(md, /Growth is 40%\./); // citation marker stripped
  assert.doesNotMatch(md, /[-]|SECRET|ABANDONED/);
  assert.match(md, /\[Bench\]\(https:\/\/ex\.com\/a\)/);
  assert.match(md, /Final versions[\s\S]*Growth: 40% \(\$&\)/); // literal replacement, applied once
});

test("handoff: unanswered last message is called out and answered first", () => {
  const f = T.toFork(Rd.fromChatGPT(gptConv(), T), { dest: "gemini" });
  assert.match(f.text, /moving a conversation I had with ChatGPT/);
  assert.match(f.text, /ChatGPT never answered it[\s\S]*> Now forecast next year/);
  assert.match(f.text, /answer my last message above/);
  assert.equal(f.pending, true);
});

test("handoff: briefing fits each destination's box; overflow goes to the attached transcript", () => {
  const msgs = [];
  for (let i = 0; i < 30; i++) msgs.push({ uuid: `m${i}`, parent_message_uuid: i ? `m${i - 1}` : null, sender: i % 2 ? "assistant" : "human", content: [{ type: "text", text: `turn ${i} ` + "lorem ipsum ".repeat(250) }] });
  const conv = { name: "Long", current_leaf_message_uuid: "m29", chat_messages: msgs };
  for (const dest of ["chatgpt", "gemini", "deepseek", "claude"]) {
    const f = T.toFork(conv, { dest });
    assert.ok(f.text.length <= T.INLINE_BUDGET[dest], `${dest}: ${f.text.length} > ${T.INLINE_BUDGET[dest]}`);
    assert.ok(f.fileText && f.fileText.includes("turn 0 ") && f.fileText.includes("turn 29 "), `${dest}: full transcript attached`);
  }
});

test("Claude export keeps web sources, citations and code output", () => {
  const conv = { name: "R", current_leaf_message_uuid: "b", chat_messages: [
    { uuid: "a", sender: "human", content: [{ type: "text", text: "research" }] },
    { uuid: "b", parent_message_uuid: "a", sender: "assistant", content: [
      { type: "tool_use", name: "web_search", input: { query: "q1" } },
      { type: "tool_result", name: "web_search", content: [{ type: "knowledge", title: "Src", url: "https://s.com/x", text: "..." }] },
      { type: "text", text: "Answer", citations: [{ url: "https://c.com/y", title: "Cite" }] },
      { type: "tool_use", name: "repl", input: { code: "1+1" } },
      { type: "tool_result", name: "repl", content: [{ type: "text", text: "2" }] },
    ] },
  ] };
  const md = T.toMarkdown(conv);
  assert.match(md, /searched the web: "q1"/);
  assert.match(md, /\[Src\]\(https:\/\/s\.com\/x\)/);
  assert.match(md, /\[Cite\]\(https:\/\/c\.com\/y\)/);
  assert.match(md, /1\+1[\s\S]*Output:[\s\S]*\n2\n/);
});

test("chat ids are read from each site's URL", () => {
  assert.equal(Rd.chatIdOf("chatgpt", "/c/6751a2b3-0000-8000-aaaa-123456789abc"), "6751a2b3-0000-8000-aaaa-123456789abc");
  assert.equal(Rd.chatIdOf("gemini", "/app/9f3c2a1b7d4e"), "9f3c2a1b7d4e");
  assert.equal(Rd.chatIdOf("deepseek", "/a/chat/s/abc123def456"), "abc123def456");
  assert.equal(Rd.chatIdOf("qwen", "/c/1234abcd-ef"), "1234abcd-ef");
  assert.equal(Rd.chatIdOf("chatgpt", "/"), null);
});

// ───────────── one-time reset grants (cedar_ember) ─────────────
test("reset grants: usable ones kept, expired/unstarted/paused/used dropped, soonest first", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const g = (o) => ({ id: "x", label: "", type: "full", resets_total: 1, resets_left: 1, starts_at: "2026-11-10T21:30:00+00:00", ends_at: "2026-12-10T22:00:00+00:00", clears: ["five_hour", "seven_day", "seven_day_overage_included"], paused: false, usable_now: true, ...o });
  const raw = { five_hour: { utilization: 10, resets_at: "2026-12-07T14:00:00Z" }, cedar_ember: { eligible: true, grants: [
    g({ id: "full-reset-2611", label: "One free full reset" }),
    g({ id: "later", ends_at: "2027-03-09T07:59:00+00:00", clears: ["seven_day_overage_included"] }),
    g({ id: "expired", ends_at: "2026-12-01T00:00:00Z" }),
    g({ id: "future", starts_at: "2026-12-20T00:00:00Z" }),
    g({ id: "paused", paused: true }),
    g({ id: "used", resets_left: 0 }),
  ] } };
  const grants = U.readGrants(raw, now);
  assert.deepEqual(grants.map((x) => x.id), ["full-reset-2611", "later"]);
  assert.equal(grants[0].endsAt, Date.parse("2026-12-10T22:00:00Z"));
  const t = Fmt.grant(grants[0], now);
  assert.equal(t.title, "1 free full reset available");
  assert.match(t.until, /^Use by .*Dec.*\(in 3d 10h\)$/);
  assert.equal(t.clears, "Clears your 5-hour session and weekly limit");
  assert.equal(Fmt.grant(grants[1], now).title, "1 free reset available");
  assert.equal(U.readGrants({ five_hour: {} }), null, "no block → unknown");
  assert.deepEqual(U.readGrants({ cedar_ember: { eligible: false, ineligible_reason: "tier", grants: [] } }), []);
  assert.ok(Array.isArray(U.normalizeUsage(raw).grants), "normalizeUsage carries grants");
});

test("dateTime shows weekday, date and time", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  assert.match(Fmt.dateTime(Date.parse("2026-12-10T22:00:00Z"), now), /Dec/);
  assert.match(Fmt.dateTime(Date.parse("2027-01-02T10:00:00Z"), now), /2027/);
});

test("export marks content that is mentioned but not included", () => {
  const conv = { name: "M", current_leaf_message_uuid: "b", chat_messages: [
    { uuid: "a", sender: "human", content: [{ type: "text", text: "review" }],
      attachments: [{ file_name: "big.txt", extracted_content: "x".repeat(20005) }],
      files_v2: [{ file_kind: "blob", file_name: "project.zip" }] },
    { uuid: "b", parent_message_uuid: "a", sender: "assistant", content: [
      { type: "tool_use", name: "web_fetch", input: { url: "https://github.com/a/b" } },
      { type: "tool_use", name: "repl", input: { code: "ls()" } },
      { type: "tool_result", name: "repl", content: [{ type: "text", text: "a.js\n... [Output truncated: 10 more lines]" }] },
      { type: "tool_use", name: "repl", input: { code: "log()" } },
      { type: "tool_result", name: "repl", content: [{ type: "text", text: "y".repeat(4100) }] },
    ] },
  ] };
  const md = T.toMarkdown(conv);
  assert.match(md, /\[file: project\.zip — content not exported, not included below\]/);
  assert.match(md, /\[read: https:\/\/github\.com\/a\/b — page content not exported\]/);
  assert.match(md, /more lines\]\n\[output truncated in the original conversation, not an export limitation\]/);
  assert.match(md, /\[truncated by the export after 4,000 characters — the rest is not included\]/);
  assert.match(md, /\[truncated by the export after 20,000 characters — the rest is not included\]/);
  assert.doesNotMatch(md, /y{4000}\n\[output truncated in the original/);
  const f = T.toFork(conv, { dest: "chatgpt" });
  assert.match(f.text, /\[file: project\.zip — content not exported, not included below\]/);
  assert.match(f.text, /\[attachment: big\.txt — content in the attached transcript file\]/);
  assert.match(f.fileText, /\[file: project\.zip — content not exported/);
  assert.match(f.fileText, /Attachment: big\.txt/);
  const g = T.toMarkdown(Rd.fromChatGPT({ title: "G", current_node: "u", mapping: { u: { id: "u", parent: null, children: [], message: { author: { role: "user" },
    metadata: { attachments: [{ name: "data.xlsx" }] }, content: { content_type: "multimodal_text", parts: [{ content_type: "image_asset_pointer" }, "see"] } } } } }, T));
  assert.match(g, /\[attachment: data\.xlsx — content not exported, not included below\]/);
  assert.match(g, /\[image — not exported, not included below\]/);
});
