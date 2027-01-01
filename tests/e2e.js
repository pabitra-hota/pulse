/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
// End-to-end test: mock claude.ai (+ chatgpt.com) over HTTPS and headless Chromium with Pulse loaded, driven via CDP.
//   node tests/e2e.js            (uses Brave or Chromium; branded Chrome 137+ ignores --load-extension)
//   BROWSER=/path/to/chromium node tests/e2e.js
const https = require("https");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execSync } = require("child_process");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-e2e-"));
const EXT = path.resolve(__dirname, "..");
execSync(`openssl req -x509 -newkey rsa:2048 -nodes -subj /CN=claude.ai -addext "subjectAltName=DNS:claude.ai,DNS:chatgpt.com,DNS:gemini.google.com,DNS:chat.deepseek.com,DNS:raw.githubusercontent.com,DNS:api.dictionaryapi.dev,DNS:api.github.com" -keyout "${DIR}/key.pem" -out "${DIR}/cert.pem" -days 2`, { stdio: "ignore" });
const BROWSER = process.env.BROWSER || [
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/chromium", "/usr/bin/chromium-browser",
].find((p) => fs.existsSync(p));
if (!BROWSER) { console.error("No Chromium-based browser found; set BROWSER=..."); process.exit(2); }

const ORG = "11111111-2222-3333-4444-555555555555";
const CONV = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const SERVER_LAG_MS = 1500; // claude.ai updates usage a bit after the reply ends

let five = 40, week = 20, limitsShape = false, exceedNext = false, resetsLeft = 1, codenameLimit = false;
const resets5 = new Date(Date.now() + 2 * 3600e3).toISOString();
const resets7 = new Date(Date.now() + 3 * 864e5).toISOString();
const grantEnds = new Date(Date.now() + 2.5 * 864e5).toISOString();
let streamEndAt = 0, usageBumpedAt = 0, usageCalls = 0;
let wordPack = null, packCalls = 0, dictCalls = 0, skillRawCalls = 0, githubCalls = 0;
const SKILL_FILES = {
  "/anthropics/skills/main/.claude-plugin/marketplace.json": { name: "anthropic-agent-skills", plugins: [{ name: "document-skills", skills: ["./skills/pdf"] }] },
  "/anthropics/skills/main/skills/pdf/SKILL.md": "---\nname: pdf\ndescription: Read, merge and split PDF files.\n---\n",
  "/anthropics/claude-plugins-official/main/.claude-plugin/marketplace.json": { name: "claude-plugins-official", plugins: [
    { name: "e2e-fresh", description: "A plugin released today for testing.", source: "./plugins/e2e-fresh", category: "development" },
    { name: "widget-studio", description: "Design widgets and dashboards for any chat.", source: "./plugins/widget-studio", category: "design" },
    { name: "gif-maker", description: "Make animated GIF images.", source: "./plugins/gif-maker" },
  ] },
  "/ComposioHQ/awesome-claude-skills/master/README.md": "## Skills\n- [Widget Helper](https://github.com/e2e/widget-helper) - Community widget helper for chats\n",
  "/travisvn/awesome-claude-skills/main/README.md": "## Skills\n- [pdf](https://github.com/anthropics/skills/tree/main/skills/pdf) - Official PDF skill copy\n",
};
const packWord = (id, category = "workplace") => ({ id, word: id, pos: "noun", pronunciation: "test-word", meaning: "A word used only by the end-to-end test.",
  synonyms: ["one", "two", "three"], antonyms: ["None common"], examples: { conversation: "We said it in class.", presentation: "We said it in the demo." },
  task: "Use it once today.", category, level: 1 });

const CLAUDE_CODE_PAGE = `<!doctype html><html><head><title>Claude Code - Claude</title></head>
<body style="background:#1a1a1a;margin:0">
<nav aria-label="Conversations" style="position:fixed;left:0;top:0;bottom:0;width:240px;background:#1f1e1d"></nav>
<main style="margin-left:260px;padding:20px;color:#eee">
<div style="position:fixed;bottom:40px;left:280px;right:20px;display:flex;flex-direction:column;gap:8px">
  <div id="code-card" style="position:relative;border:1px solid #444;border-radius:18px;background:#2a2a2a;padding:10px 12px">
    <div id="code-ph" style="position:absolute;left:52px;top:12px;color:#888;pointer-events:none">Describe a task or ask a question</div>
    <div style="display:flex;align-items:center;gap:10px;padding-top:30px">
      <button>+</button>
      <div style="flex:1"><div contenteditable="true" class="ProseMirror" id="code-input" style="min-height:24px"></div></div>
      <button>mic</button>
    </div>
  </div>
  <div style="display:flex;gap:12px"><button>Default</button><button>Repo</button></div>
</div></main></body></html>`;

const CLAUDE_PAGE = `<!doctype html><html><head><title>Widget chat - Claude</title></head>
<body style="background:#262624;margin:0">
<nav aria-label="Conversations" style="position:fixed;left:0;top:0;bottom:0;width:240px;background:#1f1e1d"></nav>
<main style="margin-left:260px;padding:20px;color:#eee"><p id="msg">The quick brown fox jumps over the lazy dog, then naps.</p>
<div style="position:fixed;bottom:20px;left:280px;right:20px">
  <fieldset style="border:1px solid #555;border-radius:12px">
    <div contenteditable="true" class="ProseMirror" id="composer" style="min-height:40px"></div>
    <button data-testid="model-selector-dropdown">Opus 4.5</button>
    <input type="file" id="file" style="display:none" />
  </fieldset>
</div></main>
<script>
window.__file = null;
document.getElementById('composer').addEventListener('paste', e => { e.preventDefault(); e.target.textContent = e.clipboardData.getData('text/plain'); });
document.getElementById('file').addEventListener('change', e => { const f = e.target.files[0]; f.text().then(t => window.__file = { name: f.name, size: t.length, head: t.slice(0, 60) }); });
window.send = () => fetch('/api/organizations/${ORG}/chat_conversations/${CONV}/completion', {method:'POST', body: JSON.stringify({prompt:'hi', model:'claude-opus-4-5-20251101'})}).then(r => r.text());
</script></body></html>`;

const CHATGPT_PAGE = `<!doctype html><html><head><title>ChatGPT</title></head><body><textarea id="prompt-textarea" style="width:600px;height:80px"></textarea></body></html>`;

// ── other AI sites ──
const GPT_ID = "6751a2b3-0000-8000-aaaa-123456789abc";
const t0 = Math.floor(Date.now() / 1000) - 600;
const gptMap = {};
[["root", null, null],
 ["u1", "root", { author: { role: "user" }, create_time: t0, content: { content_type: "text", parts: ["Plan a 3-day Kyoto trip"] } }],
 ["a1", "u1", { author: { role: "assistant" }, create_time: t0 + 5, metadata: { model_slug: "gpt-5" }, content: { content_type: "text", parts: ["Day 1: Fushimi Inari\uE200cite\uE202turn0\uE201. Day 2: Arashiyama."] } }],
 ["u2", "a1", { author: { role: "user" }, create_time: t0 + 60, content: { content_type: "text", parts: ["Add food spots for each day"] } }],
].forEach(([id, parent, message]) => (gptMap[id] = { id, parent, message, children: [] }));
const GPT_CONV = { title: "Kyoto trip", create_time: t0, current_node: "u2", mapping: gptMap };
const GPT_CHAT_PAGE = `<!doctype html><html><head><title>Kyoto trip - ChatGPT</title></head><body style="background:#212121;color:#eee">
<div data-message-author-role="user"><div class="whitespace-pre-wrap">Plan a 3-day Kyoto trip</div></div>
<div data-message-author-role="assistant"><div class="markdown"><p>Day 1: Fushimi Inari.</p></div></div>
<div data-message-author-role="user"><div class="whitespace-pre-wrap">Add food spots for each day</div></div>
<div id="status"></div><textarea id="prompt-textarea"></textarea></body></html>`;
const GEMINI_CHAT = `<!doctype html><html><head><title>Sorting help - Gemini</title></head><body style="background:#131314;color:#eee">
<user-query><div class="query-text">How do I sort a list in Python?</div></user-query>
<model-response><message-content><div class="markdown"><p>Use <code>sorted()</code>:</p>
<pre><code class="language-python">nums = [3, 1, 2]
print(sorted(nums))</code></pre><ul><li>returns a <b>new</b> list</li><li>keeps the original</li></ul>
<div class="thoughts-container">HIDDEN THINKING</div></div></message-content></model-response>
<rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea></body></html>`;
const GEMINI_BLANK = `<!doctype html><html><head><title>Gemini</title></head><body><rich-textarea><div class="ql-editor" contenteditable="true" style="min-height:40px"></div></rich-textarea></body></html>`;
const DEEPSEEK_BLANK = `<!doctype html><html><head><title>DeepSeek</title></head><body><textarea id="chat-input" style="width:600px;height:80px"></textarea></body></html>`;

const msgs = [];
for (let i = 0; i < 14; i++) {
  msgs.push({ uuid: `m${i}`, parent_message_uuid: i ? `m${i - 1}` : null, sender: i % 2 ? "assistant" : "human",
    content: i === 1
      ? [{ type: "text", text: "Here is the widget." }, { type: "tool_use", name: "artifacts", input: { command: "create", id: "w", title: "widget.js", type: "application/vnd.ant.code", language: "javascript", content: "export const w = 1;" } }]
      : [{ type: "text", text: i === 0 ? "Build me a widget" : `turn ${i} text` }] });
}
const conv = { name: "Widget chat", current_leaf_message_uuid: "m13", chat_messages: msgs };

const server = https.createServer({ key: fs.readFileSync(path.join(DIR, "key.pem")), cert: fs.readFileSync(path.join(DIR, "cert.pem")) }, (req, res) => {
  const u = new URL(req.url, "https://x");
  const host = (req.headers.host || "").split(":")[0];
  const json = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  const html = (h) => { res.writeHead(200, { "content-type": "text/html" }); res.end(h); };
  if (host === "chatgpt.com") {
    if (u.pathname === "/api/auth/session") return json({ accessToken: "test-token" });
    if (u.pathname === `/backend-api/conversation/${GPT_ID}`) {
      if (req.headers.authorization !== "Bearer test-token") { res.writeHead(401); return res.end(); }
      return json(GPT_CONV);
    }
    return html(u.pathname.startsWith("/c/") ? GPT_CHAT_PAGE : CHATGPT_PAGE);
  }
  if (host === "gemini.google.com") return html(u.pathname === "/app" ? GEMINI_BLANK : GEMINI_CHAT);
  if (host === "chat.deepseek.com") return html(DEEPSEEK_BLANK);
  if (host === "raw.githubusercontent.com" && SKILL_FILES[u.pathname] !== undefined) {
    skillRawCalls++;
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end(typeof SKILL_FILES[u.pathname] === "string" ? SKILL_FILES[u.pathname] : JSON.stringify(SKILL_FILES[u.pathname]));
  }
  if (host === "api.github.com") {
    githubCalls++;
    res.writeHead(200, { "content-type": "application/json" });
    if (u.pathname === "/repos/anthropics/claude-plugins-official/commits") return res.end(JSON.stringify([{ sha: "c1", commit: { message: "Add e2e-fresh plugin (#1)", committer: { date: new Date(Date.now() - 2 * 3600e3).toISOString() } } }]));
    return res.end(JSON.stringify(u.pathname.includes("/commits/") ? { files: [] } : []));
  }
  if (host === "raw.githubusercontent.com") {
    if (u.pathname === "/pabitra-hota/pulse-words/main/word-pack.json") packCalls++;
    if (u.pathname === "/pabitra-hota/pulse-words/main/word-pack.json" && wordPack !== null) {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(typeof wordPack === "string" ? wordPack : JSON.stringify(wordPack));
    }
    res.writeHead(404); return res.end();
  }
  if (host === "api.dictionaryapi.dev") { dictCalls++; res.writeHead(404); return res.end(JSON.stringify({ title: "No Definitions Found" })); }
  if (u.pathname === "/api/organizations") return json([{ uuid: ORG, name: "Test", capabilities: ["chat", "claude_pro"] }]);
  if (u.pathname === `/api/organizations/${ORG}/usage`) {
    usageCalls++;
    if (limitsShape) return json({ five_hour: null, seven_day: null, limits: [{ kind: "session", percent: five, resets_at: resets5 }, { kind: "weekly_all", percent: week, resets_at: resets7 }, { kind: "weekly_code", percent: 9, resets_at: resets7 }] });
    const ce = u.searchParams.get("cedar_ember") === "1"
      ? { eligible: true, grants: [{ id: "full-reset-2611", label: "", type: "full", resets_total: 1, resets_left: resetsLeft, starts_at: new Date(Date.now() - 864e5).toISOString(), ends_at: grantEnds, clears: ["five_hour", "seven_day", "seven_day_overage_included"], paused: false, usable_now: true }] }
      : null;
    return json({ five_hour: { utilization: five, resets_at: resets5 }, seven_day: { utilization: week, resets_at: resets7 }, seven_day_opus: null, ...(codenameLimit ? { maple_sundial: { utilization: 35, resets_at: resets7 }, seven_day_maple_sundial: { utilization: 60, resets_at: resets7 } } : {}), cedar_ember: ce });
  }
  if (u.pathname === `/api/organizations/${ORG}/cedar_ember/use` && req.method === "POST") {
    if (resetsLeft > 0) { resetsLeft--; five = 0; week = 0; }
    return json({ ok: true });
  }
  if (u.pathname.endsWith("/completion") && req.method === "POST") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    let i = 0;
    const iv = setInterval(() => {
      res.write(`event: completion\ndata: ${JSON.stringify({ type: "completion", completion: "tok" + i })}\n\n`);
      if (++i === 5) {
        clearInterval(iv);
        res.write(`event: message_limit\ndata: ${JSON.stringify({ type: "message_limit", message_limit: { type: exceedNext ? "exceeded_limit" : "within_limit", resetsAt: Math.floor(Date.now() / 1000) + 3600 } })}\n\n`);
        res.end();
        streamEndAt = Date.now();
        setTimeout(() => { five += 3; week += 1; usageBumpedAt = Date.now(); }, SERVER_LAG_MS);
      }
    }, 150);
    return;
  }
  if (u.pathname === `/api/organizations/${ORG}/chat_conversations/${CONV}`) return json(conv);
  if (u.pathname === "/code") {
    res.writeHead(200, { "content-type": "text/html", "set-cookie": `lastActiveOrg=${ORG}; Path=/; Secure` });
    return res.end(CLAUDE_CODE_PAGE);
  }
  if (u.pathname.startsWith("/chat/") || u.pathname === "/new") {
    res.writeHead(200, { "content-type": "text/html", "set-cookie": `lastActiveOrg=${ORG}; Path=/; Secure` });
    return res.end(CLAUDE_PAGE);
  }
  res.writeHead(404); res.end();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.pending = new Map();
    this.events = [];
    this.ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === undefined) this.events.push(d); const p = this.pending.get(d.id); if (p) { this.pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } }; }
  open() { return new Promise((r, j) => { this.ws.onopen = r; this.ws.onerror = j; }); }
  send(method, params = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => this.pending.set(id, { res, rej })); }
  async eval(expr) { const r = await this.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; }
  close() { this.ws.close(); }
}

const targets = async () => (await fetch("http://127.0.0.1:9333/json/list")).json();
async function until(fn, ms = 8000, every = 100) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(every); }
  return null;
}

(async () => {
  await new Promise((r) => server.listen(8443, "127.0.0.1", r));
  const profile = path.join(DIR, "profile");
  const chrome = spawn(BROWSER, [
    "--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=9333", "--window-size=1200,800",
    `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    "--host-resolver-rules=MAP claude.ai:443 127.0.0.1:8443, MAP chatgpt.com:443 127.0.0.1:8443, MAP gemini.google.com:443 127.0.0.1:8443, MAP chat.deepseek.com:443 127.0.0.1:8443, MAP raw.githubusercontent.com:443 127.0.0.1:8443, MAP api.dictionaryapi.dev:443 127.0.0.1:8443, MAP api.github.com:443 127.0.0.1:8443", "--ignore-certificate-errors",
    "--no-first-run", "--no-default-browser-check", `https://claude.ai/chat/${CONV}`,
  ], { stdio: "ignore" });

  const results = [];
  const check = (name, ok, info = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  — " + info : ""}`); };

  try {
    const sw = await until(async () => (await targets()).find((x) => x.type === "service_worker" && x.url.endsWith("/background/sw.js")), 15000, 250);
    const page = await until(async () => (await targets()).find((x) => x.type === "page" && x.url.includes("/chat/")), 15000, 250);
    check("extension service worker loaded", !!sw);
    check("mock claude.ai page opened", !!page);
    if (!sw || !page) throw new Error("targets missing");

    const S = new Cdp(sw.webSocketDebuggerUrl); await S.open();
    const P = new Cdp(page.webSocketDebuggerUrl); await P.open();
    await P.send("Page.enable");
    const get = (k) => S.eval(`chrome.storage.local.get(${JSON.stringify(k)}).then(r => r[${JSON.stringify(k)}] ?? null)`);
    const toTab = (msg) => S.eval(`(async () => { const [t] = await chrome.tabs.query({url:'https://claude.ai/*'}); return chrome.tabs.sendMessage(t.id, ${JSON.stringify(msg)}); })()`);
    const shadowNode = async (hostId, selector, cdp = P) => {
      const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
      const find = (n) => { const a = n.attributes || []; const i = a.indexOf("id"); if (i >= 0 && a[i + 1] === hostId) return n; for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) { const r = find(c); if (r) return r; } return null; };
      const sr = find(root)?.shadowRoots?.[0];
      if (!sr) return null;
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: sr.nodeId, selector });
      return nodeId || null;
    };
    const onNode = async (nodeId, fn, cdp = P) => { const { object } = await cdp.send("DOM.resolveNode", { nodeId }); const r = await cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: fn, returnByValue: true }); return r.result.value; };

    // 1. initial load + UI mounting
    let st = await until(async () => { const s = await get("pulse:state"); return s?.status === "ok" && s; }, 10000);
    check("initial usage loaded on page load", st?.windows?.[0]?.pct === 40, JSON.stringify(st?.windows?.map((w) => [w.id, w.pct])));
    check("badge shows session %", (await S.eval(`chrome.action.getBadgeText({})`)) === "40");
    const welcome = await until(async () => (await targets()).find((x) => x.url.endsWith("/onboarding/welcome.html")), 3000);
    check("welcome page opened on install", !!welcome);
    check("meter docked directly above the composer", await until(() => P.eval(`document.getElementById('pulse-overlay-host')?.nextElementSibling?.tagName === 'FIELDSET'`), 5000));
    check("sidebar card mounted in the conversation list", await until(() => P.eval(`!!document.querySelector('nav[aria-label=Conversations] > #pulse-sidebar-host')`), 5000));
    await P.eval(`(() => { const d=document.createElement('div');d.id='fake-modal';d.setAttribute('role','dialog');d.setAttribute('aria-modal','true');d.style.cssText='position:fixed;inset:40px;z-index:50;background:#222';document.body.appendChild(d) })()`);
    check("claude.ai dialog covers the docked bar", await until(() => P.eval(`(() => { const r = document.getElementById('pulse-overlay-host').getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.id === 'fake-modal'; })()`), 3000));
    await P.eval(`document.getElementById('fake-modal').remove()`);

    // 2. send a message → measure catch-up latency after the server bumps usage
    await P.eval(`window.send()`);
    const caught = await until(async () => (await get("pulse:state"))?.windows?.[0]?.pct === 43 && Date.now(), 12000, 50);
    const lagAfterBump = caught - usageBumpedAt;
    check("meter catches the server update quickly", caught && lagAfterBump < 1500, `server bump → Pulse ${lagAfterBump}ms (stream end → server bump ${usageBumpedAt - streamEndAt}ms)`);
    check("badge updated", (await S.eval(`chrome.action.getBadgeText({})`)) === "43");

    // 3. per-chat + per-model cost attribution
    const costs = await until(async () => (await get("pulse:costs"))?.[CONV] && (await get("pulse:costs")), 5000);
    const c = costs?.[CONV];
    check("reply cost attributed to the chat", c?.total === 3 && c.title === "Widget chat", JSON.stringify(c));
    check("reply cost tagged with the model", c?.replies?.[0]?.m === "Opus 4.5", c?.replies?.[0]?.m);

    // 4. never-backwards
    five = 41;
    await toTab({ type: "pulse:fetch", reason: "test" });
    st = await get("pulse:state");
    check("lagging lower reading is held (no jump backwards)", st.windows[0].pct === 43 && st.windows[0].held === true, `server=41 shown=${st.windows[0].pct}`);

    week = 62; five = 43; codenameLimit = true;
    await toTab({ type: "pulse:fetch", reason: "test" });
    const weekly = (s) => s?.windows?.find((w) => w.id === "seven_day");
    check("weekly reading before the free reset", weekly(await get("pulse:state"))?.pct === 62);
    const sideText = async () => { const id = await shadowNode("pulse-sidebar-host", ".card"); return id ? onNode(id, `function () { return this.textContent; }`) : ""; };
    const side = await until(async () => { const t = await sideText(); return t.includes("62") && t; }, 4000);
    check("codename limits never show their internal name", side && /Weekly/.test(side) && !/maple|sundial/i.test(side) && !/maple|sundial/i.test(JSON.stringify((await get("pulse:state")).windows.map((w) => w.label))), side);
    const usedAt = Date.now();
    await P.eval(`fetch('/api/organizations/${ORG}/cedar_ember/use', { method: 'POST' }).then((r) => r.ok)`);
    const afterReset = await until(async () => { const w = weekly(await get("pulse:state")); return w && w.pct === 0 && !w.held && Date.now(); }, 8000, 50);
    check("free reset shows the new weekly number within seconds", afterReset && afterReset - usedAt < 4000, afterReset ? `${afterReset - usedAt}ms` : JSON.stringify(weekly(await get("pulse:state"))));
    const stAfter = await get("pulse:state");
    check("no 'syncing' hold after a free reset", stAfter.windows.filter((w) => w.id === "five_hour" || w.id === "seven_day").every((w) => w.pct === 0 && !w.held), stAfter.windows.map((w) => `${w.id}=${w.pct}${w.held ? " held" : ""}`).join(", "));
    resetsLeft = 1; codenameLimit = false; week = 21;
    five = 44;
    await toTab({ type: "pulse:fetch", reason: "test" });

    // 5. newer `limits` response shape
    limitsShape = true;
    await toTab({ type: "pulse:fetch", reason: "test" });
    st = await get("pulse:state");
    check("newer limits[] shape (kind/percent) parsed", st.windows.map((w) => w.id).join() === "five_hour,seven_day,seven_day_omelette" && st.windows[0].pct === 44,
      st.windows.map((w) => `${w.label}=${w.pct}`).join(", "));

    // 6. export → library
    await toTab({ type: "pulse:export" });
    const lib = await until(async () => (await get("pulse:library"))?.length && (await get("pulse:library")), 4000);
    check("export saved to library as markdown", lib?.[0]?.markdown?.includes("## You\n\nBuild me a widget"), lib?.[0]?.title);

    // 7. fork → new Claude chat (long chat: inline briefing + transcript file attached)
    await toTab({ type: "pulse:fork", dest: "claude" }).catch(() => {});
    await until(() => P.eval(`location.pathname === '/new'`), 5000);
    const pasted = await until(() => P.eval(`document.getElementById('composer')?.textContent || ''`), 8000);
    check("fork pasted a briefing into the new Claude chat", /Original goal/.test(pasted) && /widget\.js/.test(pasted) && /last 10 of 14 turns/.test(pasted), pasted.slice(0, 90).replace(/\n/g, " "));
    const file = await until(() => P.eval(`window.__file`), 5000);
    check("full transcript attached as a file", file?.name === "Widget-chat.transcript.md" && file.head.startsWith("# Full transcript"), JSON.stringify(file));

    // 8. fork → ChatGPT (new tab, pasted into its textarea)
    await P.send("Page.navigate", { url: `https://claude.ai/chat/${CONV}` });
    await until(() => P.eval(`!!document.getElementById('pulse-overlay-host')`), 6000);
    await toTab({ type: "pulse:fork", dest: "chatgpt" });
    const gpt = await until(async () => (await targets()).find((x) => x.type === "page" && x.url.startsWith("https://chatgpt.com/")), 8000);
    let gptText = "";
    if (gpt) {
      const G = new Cdp(gpt.webSocketDebuggerUrl); await G.open();
      gptText = await until(() => G.eval(`document.getElementById('prompt-textarea')?.value || ''`), 8000);
      G.close();
    }
    check("fork delivered into ChatGPT", /moving a conversation I had with Claude/.test(gptText || ""), (gptText || "").slice(0, 70));
    check("pending fork consumed exactly once", (await get("pulse:handoff")) === null);

    // 9. popup
    const popupUrl = sw.url.replace("background/sw.js", "popup/popup.html");
    await S.eval(`chrome.tabs.create({url: ${JSON.stringify(popupUrl)}})`);
    const pop = await until(async () => (await targets()).find((x) => x.url === popupUrl), 5000);
    const PP = new Cdp(pop.webSocketDebuggerUrl); await PP.open();
    await sleep(600);
    const popText = await PP.eval(`document.getElementById('pane-now').innerText`);
    const stG = await get("pulse:state");
    check("free reset read from claude.ai (with expiry)", stG?.grants?.length === 1 && stG.grants[0].endsAt > Date.now(), JSON.stringify(stG?.grants));
    check("free reset message is not in the popup (sidebar only)", !/free (full )?reset/i.test(popText));
    check("limit rows show the reset date and time", /Resets \w{3},? (\d+ \w{3}|\w{3} \d+), \d+:\d\d/.test(popText), popText.match(/Resets[^\n]*/)?.[0]);
    check("popup shows meters + forecast", /5-hour session/i.test(popText) && /Claude Code/i.test(popText), popText.replace(/\s+/g, " ").slice(0, 140));
    await PP.eval(`document.querySelector('[data-tab=trends]').click()`);
    await sleep(250);
    check("trends chart drawn", await PP.eval(`document.querySelectorAll('#chart path').length >= 2`));
    check("cost by model listed", /Opus 4\.5/.test(await PP.eval(`document.getElementById('models').innerText`)));
    await PP.eval(`document.querySelector('[data-tab=chats]').click()`);
    await sleep(250);
    const chats = await PP.eval(`document.getElementById('pane-chats').innerText`);
    const about = await PP.eval(`(() => { const a = document.querySelector('.about a[href="https://github.com/pabitra-hota"]'); return a ? document.querySelector('.about').innerText.replace(/\\s+/g, ' ') : ''; })()`);
    check("settings credit the developer with a GitHub link", /Developed by Pabitra/.test(about) && /github\.com\/pabitra-hota/.test(about), about);
    check("chats tab lists cost + library", /Widget chat/.test(chats) && /\b3%/.test(chats), chats.replace(/\s+/g, " ").slice(0, 120));
    await PP.eval(`document.querySelector('[data-tab=settings]').click(); document.querySelector('#s-meterStyle [data-v=floating]').click()`);
    await sleep(500);
    check("switching to floating meter re-mounts it on <body>", await until(() => P.eval(`document.getElementById('pulse-overlay-host')?.parentElement === document.body`), 4000));
    check("floating pill visible on the page", await until(() => P.eval(`(() => { for (let x = innerWidth - 10; x > innerWidth - 300; x -= 8) for (let y = innerHeight - 70; y > innerHeight - 140; y -= 6) if (document.elementFromPoint(x, y)?.id === 'pulse-overlay-host') return true; return false; })()`), 4000));
    await P.eval(`(() => { const d=document.createElement('div');d.id='fake-modal';d.setAttribute('role','dialog');d.setAttribute('aria-modal','true');d.style.cssText='position:fixed;inset:40px;z-index:50;background:#222';document.body.appendChild(d) })()`);
    check("floating pill hides while a claude.ai dialog is open", await until(() => P.eval(`!(() => { for (let x = innerWidth - 10; x > innerWidth - 300; x -= 8) for (let y = innerHeight - 70; y > innerHeight - 140; y -= 6) if (document.elementFromPoint(x, y)?.id === 'pulse-overlay-host') return true; return false; })()`), 3000));
    await P.eval(`document.getElementById('fake-modal').remove()`);
    check("floating pill returns when the dialog closes", await until(() => P.eval(`(() => { for (let x = innerWidth - 10; x > innerWidth - 300; x -= 8) for (let y = innerHeight - 70; y > innerHeight - 140; y -= 6) if (document.elementFromPoint(x, y)?.id === 'pulse-overlay-host') return true; return false; })()`), 7000));

    // screenshots
    const shot = async (cdp, file, w, h) => { await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: false }); await sleep(300);
      const r = await cdp.send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(DIR, file), Buffer.from(r.data, "base64")); };
    await PP.eval(`(() => { const i = document.getElementById('tryInput'); i.focus(); i.value = 'wrte sylabus colour tha pmompt'; i.dispatchEvent(new Event('input')); })()`);
    const tryOut = await until(async () => { const t = (await PP.eval(`document.getElementById('tryOut').innerText`)).replace(/\s+/g, " "); return /syllabus/.test(t) && t; }, 5000);
    check("popup 'Try a word' shows auto-correct results", /wrte → write/.test(tryOut || "") && /sylabus → syllabus/.test(tryOut || "") && /colour ✓/.test(tryOut || "") && /tha → the/.test(tryOut || "") && /pmompt → prompt/.test(tryOut || ""), tryOut);
    const voiceOpts = await until(() => PP.eval(`(() => { const o = [...document.getElementById('s-wotdVoice').options].map((x) => x.text); return o.length > 1 && o; })()`), 5000);
    check("voice picker lists natural English voices only", voiceOpts && voiceOpts[0].startsWith("Auto") && !voiceOpts.some((t) => /^(Albert|Bad News|Bubbles|Zarvox|Whisper|Eddy|Grandma)\b/.test(t)), (voiceOpts || []).slice(0, 6).join(", "));
    const chosenVoice = voiceOpts?.[1] && await PP.eval(`(() => { const s = document.getElementById('s-wotdVoice'); s.value = s.options[1].value; s.dispatchEvent(new Event('change')); return s.value; })()`);
    check("chosen voice is saved in settings", !!chosenVoice && (await until(async () => (await get("pulse:settings"))?.wotdVoice === chosenVoice, 3000)), chosenVoice);
    await PP.eval(`(() => { const s = document.getElementById('s-wotdVoice'); s.value = ''; s.dispatchEvent(new Event('change')); })()`);
    await PP.eval(`document.getElementById('tryInput').scrollIntoView({block: 'center'})`);
    await shot(PP, "popup-settings.png", 368, 640);
    await PP.eval(`document.getElementById('current').hidden = false; document.getElementById('curTitle').textContent = 'Widget chat'; document.querySelector('[data-tab=chats]').click()`);
    await shot(PP, "popup-chats.png", 368, 560);
    await PP.eval(`document.querySelector('[data-tab=settings]').click()`);
    await PP.eval(`document.querySelector('#s-meterStyle [data-v=docked]').click(); document.querySelector('[data-tab=now]').click()`);
    await shot(PP, "popup-now.png", 368, 860);
    await sleep(600);
    await P.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 700, deviceScaleFactor: 2, mobile: false });
    await sleep(500);
    await shot(P, "docked.png", 1100, 700);
    await shot(P, "docked-narrow.png", 700, 500);
    await S.eval(`chrome.tabs.create({ url: "https://claude.ai/code" })`);
    const codeTarget = await until(async () => (await targets()).find((x) => x.type === "page" && x.url === "https://claude.ai/code"), 8000);
    const CODE = new Cdp(codeTarget.webSocketDebuggerUrl); await CODE.open();
    await CODE.send("Page.bringToFront");
    const codeDock = await until(() => CODE.eval(`(() => { const h = document.getElementById('pulse-overlay-host'), card = document.getElementById('code-card'), ph = document.getElementById('code-ph'); if (!h || !card || h.getBoundingClientRect().height < 10) return null; const b = h.getBoundingClientRect(), p = ph.getBoundingClientRect(); return { before: h.nextElementSibling === card, above: b.bottom <= card.getBoundingClientRect().top + 1, clear: b.bottom <= p.top || b.top >= p.bottom }; })()`), 8000);
    check("Code mode: the meter docks above the prompt card, never over its placeholder", codeDock?.before && codeDock.above && codeDock.clear, JSON.stringify(codeDock));
    await shot(CODE, "docked-code.png", 1100, 500);
    CODE.close();
    await S.eval(`chrome.tabs.query({ url: 'https://claude.ai/code' }).then((t) => chrome.tabs.remove(t.map((x) => x.id)))`);
    await P.send("Page.bringToFront");
    await sleep(300);
    const barH = await P.eval(`Math.round(document.getElementById('pulse-overlay-host').getBoundingClientRect().height)`);
    check("docked bar stays one line when chips don't fit", barH > 20 && barH <= 40, `height ${barH}px at 700px wide`);

    // 10. cross-AI: limit prompt on claude.ai, then ChatGPT → Claude, Gemini → DeepSeek
    exceedNext = true;
    await P.eval(`send()`);
    await sleep(1200);
    check("claude.ai limit hit → 'continue in' card above the bar", await until(() => P.eval(`(() => { const r = document.getElementById('pulse-overlay-host').getBoundingClientRect(); return document.elementFromPoint(r.left + 40, r.top - 40)?.id === 'pulse-overlay-host'; })()`), 4000));
    await shot(P, "limit-card.png", 1100, 700);
    exceedNext = false;

    const openTab = async (url) => {
      await S.eval(`chrome.tabs.create({ url: ${JSON.stringify(url)} })`);
      const t = await until(async () => (await targets()).find((x) => x.type === "page" && x.url === url), 8000);
      const c = new Cdp(t.webSocketDebuggerUrl); await c.open(); return c;
    };
    const tabMsg = (pattern, msg) => S.eval(`(async () => { const [t] = await chrome.tabs.query({url: ${JSON.stringify(pattern)}}); return chrome.tabs.sendMessage(t.id, ${JSON.stringify(msg)}); })()`);
    const hopAt = (cdp, x, y) => cdp.eval(`document.elementFromPoint(${x}, ${y})?.id === 'pulse-hop-host'`);

    const G = await openTab(`https://chatgpt.com/c/${GPT_ID}`);
    check("ChatGPT chat: 'continue elsewhere' tab on the right edge", await until(() => G.eval(`(() => { const y = innerHeight / 2; return document.elementFromPoint(innerWidth - 8, y)?.id === 'pulse-hop-host'; })()`), 6000));
    await G.eval(`document.getElementById('status').innerHTML = "<div>You've hit the Free plan limit for GPT-5.</div>"`);
    check("ChatGPT limit message → 'continue in' card", await until(() => G.eval(`(() => { for (let y = innerHeight - 120; y > innerHeight - 260; y -= 10) if (document.elementFromPoint(innerWidth - 120, y)?.id === 'pulse-hop-host') return true; return false; })()`), 4000));
    await shot(G, "chatgpt-limit.png", 1100, 700);
    const lib0 = (await get("pulse:library"))?.length || 0;
    await tabMsg("https://chatgpt.com/c/*", { type: "pulse:fork", dest: "claude" });
    const C2 = await until(async () => (await targets()).find((x) => x.type === "page" && x.url === "https://claude.ai/new"), 8000);
    let pasted2 = "";
    if (C2) { const c = new Cdp(C2.webSocketDebuggerUrl); await c.open(); pasted2 = await until(() => c.eval(`document.getElementById('composer')?.textContent || ''`), 8000) || ""; c.close(); }
    check("ChatGPT chat (read via its API) carried into a new Claude chat", /moving a conversation I had with ChatGPT/.test(pasted2) && /Fushimi Inari\./.test(pasted2), pasted2.slice(0, 80));
    check("…with the unanswered question called out", /ChatGPT never answered it[\s\S]*Add food spots/.test(pasted2));
    const lib1 = await get("pulse:library");
    check("ChatGPT chat saved to the library", lib1?.length === lib0 + 1 && lib1[0].source === "chatgpt" && /## ChatGPT/.test(lib1[0].markdown));
    G.close();

    const GM = await openTab("https://gemini.google.com/app/9f3c2a1b7d4e");
    await until(() => GM.eval(`!!document.getElementById('pulse-hop-host')`), 6000);
    await tabMsg("https://gemini.google.com/*", { type: "pulse:export" });
    const lib2 = await until(async () => { const l = await get("pulse:library"); return l?.[0]?.source === "gemini" && l; }, 5000);
    const gmd = lib2?.[0]?.markdown || "";
    check("Gemini chat read from the page into clean Markdown", /```python\nnums = \[3, 1, 2\]\nprint\(sorted\(nums\)\)\n```/.test(gmd) && /- returns a \*\*new\*\* list/.test(gmd) && /`sorted\(\)`/.test(gmd) && !/HIDDEN THINKING/.test(gmd), gmd.slice(0, 160).replace(/\n/g, "⏎"));
    await tabMsg("https://gemini.google.com/*", { type: "pulse:fork", dest: "deepseek" });
    const DS = await until(async () => (await targets()).find((x) => x.type === "page" && x.url === "https://chat.deepseek.com/"), 8000);
    let dsText = "";
    if (DS) { const c = new Cdp(DS.webSocketDebuggerUrl); await c.open(); dsText = await until(() => c.eval(`document.getElementById('chat-input')?.value || ''`), 8000) || ""; c.close(); }
    check("Gemini chat carried into DeepSeek", /moving a conversation I had with Gemini/.test(dsText) && /print\(sorted\(nums\)\)/.test(dsText), dsText.slice(0, 80));
    check("pending handoff consumed", (await get("pulse:handoff")) === null);
    GM.close();

    // 10b. sidebar card returns to its compact size when the free-reset box goes away
    await P.send("Page.bringToFront");
    const cardH = () => P.eval(`Math.round(document.getElementById('pulse-sidebar-host')?.getBoundingClientRect().height || 0)`);
    const withGrant = await until(cardH, 4000);
    await shot(P, "sidebar-with-reset.png", 1100, 700);
    const stNow = await get("pulse:state");
    await S.eval(`chrome.storage.local.set({'pulse:state': ${JSON.stringify({ ...stNow, grants: [] })}})`);
    await sleep(800);
    const noGrant = await cardH();
    await shot(P, "sidebar-no-reset.png", 1100, 700);
    check("sidebar card shrinks back to compact when the free reset is gone", withGrant > 100 && noGrant > 40 && withGrant - noGrant > 30, `with reset ${withGrant}px, without ${noGrant}px`);
    await S.eval(`chrome.storage.local.set({'pulse:state': ${JSON.stringify(stNow)}})`);

    // 11. Safari-style auto-correct while typing (real key events)
    const key = async (cdp, ch) => {
      if (ch === "\b") {
        await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, commands: ["DeleteBackward"] });
        return cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      }
      const extra = ch === " " ? { code: "Space", windowsVirtualKeyCode: 32 } : {};
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, ...extra });
      return cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch, ...extra });
    };
    const type = async (cdp, s) => { for (const ch of s) await key(cdp, ch); await sleep(60); };

    const AC = await openTab("https://chatgpt.com/");
    await until(() => AC.eval(`!!document.getElementById('prompt-textarea')`), 6000);
    await AC.eval(`document.getElementById('prompt-textarea').focus()`);
    await sleep(800); // dictionary loads on focus
    const val = () => AC.eval(`document.getElementById('prompt-textarea').value`);
    await type(AC, "i recieve teh ");
    check("auto-correct: typos fixed as you type (textarea)", (await val()) === "I receive the ", JSON.stringify(await val()));
    await type(AC, "\b");
    check("auto-correct: backspace right after a fix restores the original", (await val()) === "I receive teh", JSON.stringify(await val()));
    await type(AC, " ");
    check("auto-correct: an undone word is not fixed again", (await val()) === "I receive teh ", JSON.stringify(await val()));
    check("auto-correct: undone word remembered", ((await get("pulse:spell-learned")) || []).includes("teh"));
    await type(AC, "the the ");
    check("auto-correct: repeated word removed", (await val()) === "I receive teh the ", JSON.stringify(await val()));
    await type(AC, "`fucntion` dont.");
    check("auto-correct: code left alone, apostrophe added before punctuation", (await val()) === "I receive teh the `fucntion` don't.", JSON.stringify(await val()));
    await type(AC, " i'm sure inthe pyhton code ");
    check("auto-correct: I'm, a missed space and a coding term", (await val()).endsWith(" I'm sure in the python code "), JSON.stringify(await val()));
    await type(AC, "ofthe ");
    await type(AC, "\b");
    check("auto-correct: backspace undoes a missed-space fix", (await val()).endsWith(" code ofthe"), JSON.stringify(await val()));
    const stats = await until(async () => { const s = await get("pulse:spell-stats"); return s?.fixed >= 7 && s; }, 4000);
    check("auto-correct: fixes are counted for Settings", stats?.fixed >= 7 && stats?.undone >= 2, JSON.stringify(stats));
    await S.eval(`chrome.storage.local.get('pulse:settings').then(r => chrome.storage.local.set({'pulse:settings': {...r['pulse:settings'], autocorrect: false}}))`);
    await sleep(200);
    await type(AC, " wierd ");
    check("auto-correct: switched off in settings → no changes", (await val()).endsWith(" wierd "), JSON.stringify(await val()));
    await S.eval(`chrome.storage.local.get('pulse:settings').then(r => chrome.storage.local.set({'pulse:settings': {...r['pulse:settings'], autocorrect: true}}))`);
    await sleep(200);
    await type(AC, "wrte my sylabus on photosynthsis ");
    check("auto-correct: full word library (write, syllabus, photosynthesis)", (await val()).endsWith(" write my syllabus on photosynthesis "), JSON.stringify(await val()));
    await type(AC, "tha pmompt promt ");
    check("auto-correct: trained model fixes basic slips (tha pmompt promt → the prompt prompt)", (await val()).endsWith(" the prompt prompt "), JSON.stringify(await val()));
    AC.close();

    // contenteditable (claude.ai's message box)
    await P.send("Page.bringToFront");
    await P.eval(`(() => { const c = document.getElementById('composer'); c.textContent = ''; c.focus(); })()`);
    await sleep(800);
    const ce = () => P.eval(`document.getElementById('composer').textContent.replace(/\\u00a0/g, ' ')`);
    await type(P, "Please explian this wierd bug ");
    check("auto-correct: typos fixed as you type (contenteditable)", (await ce()) === "Please explain this weird bug ", JSON.stringify(await ce()));
    await type(P, "in the the ");
    check("auto-correct: repeated word removed (contenteditable)", (await ce()) === "Please explain this weird bug in the ", JSON.stringify(await ce()));
    await type(P, "\b");
    check("auto-correct: backspace restores the repeated word", (await ce()) === "Please explain this weird bug in the the", JSON.stringify(await ce()));
    await type(P, "\b");
    check("auto-correct: a second backspace is an ordinary delete", (await ce()) === "Please explain this weird bug in the th", JSON.stringify(await ce()));

    await P.eval(`(() => {
      const ed = document.createElement('div');
      ed.id = 'pm-like'; ed.contentEditable = 'true'; ed.className = 'tiptap ProseMirror'; ed.style.minHeight = '40px';
      document.getElementById('composer').after(ed);
      let text = '';
      const render = () => {
        ed.textContent = text;
        const r = document.createRange();
        if (ed.firstChild) r.setStart(ed.firstChild, ed.firstChild.length); else r.setStart(ed, 0);
        r.collapse(true);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      };
      const apply = (e) => {
        if (e.inputType === 'insertText' || e.inputType === 'insertReplacementText') text += e.data ?? '';
        else if (e.inputType === 'deleteContentBackward') text = text.slice(0, -1);
        render();
      };
      ed.addEventListener('beforeinput', (e) => { e.preventDefault(); apply(e); });
      ed.addEventListener('input', apply);
      ed.focus(); render();
    })()`);
    const pm = () => P.eval(`document.getElementById('pm-like').textContent.replace(/\\u00a0/g, ' ')`);
    await type(P, "now tel fiix this isue ");
    check("auto-correct: replaces the whole word in an editor that keeps its own caret (claude.ai)", (await pm()) === "now tell fix this issue ", JSON.stringify(await pm()));
    await type(P, "\b");
    check("auto-correct: backspace restores the original there too", (await pm()) === "now tell fix this isue", JSON.stringify(await pm()));
    await type(P, " and to to ");
    check("auto-correct: repeated word removed there too", (await pm()) === "now tell fix this isue and to ", JSON.stringify(await pm()));
    await P.eval(`document.getElementById('pm-like').remove()`);
    await shot(P, "autocorrect.png", 1100, 700);
    await S.eval(`chrome.storage.local.remove('pulse:spell-learned')`);

    await P.send("Emulation.clearDeviceMetricsOverride");
    await P.send("Page.bringToFront");
    const clickIn = async (hostId, selector, cdp = P) => {
      const id = await shadowNode(hostId, selector, cdp);
      if (!id) return false;
      const { model } = await cdp.send("DOM.getBoxModel", { nodeId: id });
      const q = model.border, x = (q[0] + q[4]) / 2, y = (q[1] + q[5]) / 2;
      for (const type of ["mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      return true;
    };
    const cardBox = () => P.eval(`(() => { const r = document.getElementById('pulse-word-host')?.getBoundingClientRect(); const n = document.querySelector('nav[aria-label=Conversations]').getBoundingClientRect(); return r && { h: Math.round(r.height), w: Math.round(r.width), inside: r.left >= n.left && r.right <= n.right }; })()`);
    const fitsCard = async () => { const id = await shadowNode("pulse-word-host", ".wd"); return id && onNode(id, `function () { const r = this.getBoundingClientRect(); return this.scrollWidth <= this.clientWidth && [...this.querySelectorAll('.wd-top, .wd-eye, .wd-say, .wd-x, .wd-word, .wd-pron, .wd-body, .wd-mean, .wd-ex, .wd-row, .wd-acts, .wd-btn')].every((e) => { const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5; }); }`); };
    const poke = () => S.eval(`chrome.storage.local.get('pulse:settings').then(r => chrome.storage.local.set({'pulse:settings': {...r['pulse:settings'], e2ePoke: Date.now()}}))`);

    await S.eval(`skillsFeed('test')`);
    const feed = await until(async () => { const f = await get("pulse:skills-feed"); return f?.ready && f.items.some((i) => i.tag === "fit") && f; }, 10000);
    check("skills feed built from the GitHub sources", !!feed, JSON.stringify((await get("pulse:skills-feed"))?.items?.map((i) => `${i.tag}:${i.id}`)));
    check("a skill released today leads the feed as New", feed?.items?.[0]?.id === "plugins:e2e-fresh" && feed.items[0].tag === "new", JSON.stringify(feed?.items?.[0]));
    const fit = feed?.items?.find((i) => i.tag === "fit");
    check("a skill that matches your chats is picked for you", fit && /widget/.test(fit.id) && fit.reasons.includes("widget"), JSON.stringify(fit && { id: fit.id, reasons: fit.reasons }));
    check("the community copy of an official skill is hidden", !feed?.items?.some((i) => i.id === "awesome:pdf"));
    check("GitHub API use stays small", githubCalls > 0 && githubCalls <= 12, `${githubCalls} API calls, ${skillRawCalls} raw file reads`);
    check("skills card sits between the usage card and the word card", await until(() => P.eval(`!!document.querySelector('nav[aria-label=Conversations] > #pulse-sidebar-host + #pulse-skills-host + #pulse-word-host')`), 5000));
    const skillNames = async () => { const id = await shadowNode("pulse-skills-host", ".sk-list"); return id ? onNode(id, `function () { return [...this.querySelectorAll('.sk-name')].map((e) => e.textContent); }`) : null; };
    const shownSkills = await until(async () => { const n = await skillNames(); return n?.[0] === "e2e-fresh" && n; }, 5000);
    check("skills card lists the picks", !!shownSkills, JSON.stringify(await skillNames()));
    const skFits = await (async () => { const id = await shadowNode("pulse-skills-host", ".sk"); return id && onNode(id, `function () { const r = this.getBoundingClientRect(); return { h: Math.round(r.height), fits: this.scrollWidth <= this.clientWidth && [...this.querySelectorAll('.sk-btn, .sk-name, .sk-tag')].every((e) => { const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5; }) }; }`); })();
    check("skills card fits the sidebar", skFits?.fits && skFits.h <= 282, JSON.stringify(skFits));
    const scrollRoom = await (async () => { const id = await shadowNode("pulse-skills-host", ".sk"); return id && onNode(id, `function () { const list = this.querySelector('.sk-list'), top = this.querySelector('.sk-top').getBoundingClientRect(), l = list.getBoundingClientRect(); const items = [...list.querySelectorAll('.sk-it')].map((e) => e.getBoundingClientRect().right); return { scrolls: list.scrollHeight > list.clientHeight, contentRight: Math.round(Math.max(...items)), headerRight: Math.round(top.right), scrollbarLeft: Math.round(l.left + list.clientWidth) }; }`); })();
    check("the skills scrollbar sits right of the content, never over it", scrollRoom && Math.abs(scrollRoom.contentRight - scrollRoom.headerRight) <= 1 && scrollRoom.contentRight <= scrollRoom.scrollbarLeft, JSON.stringify(scrollRoom));
    await P.send("Page.bringToFront");
    await clickIn("pulse-skills-host", ".sk-it [data-act=dismiss]");
    const afterDismiss = await until(async () => { const n = await skillNames(); return n && !n.includes("e2e-fresh") && n; }, 4000);
    check("Not for me removes the skill right away", !!afterDismiss, JSON.stringify(await skillNames()));
    check("Not for me is remembered", await until(async () => (await get("pulse:skills-marks"))?.dismissed?.includes("plugins:e2e-fresh"), 4000));
    check("the dismissed skill stays out of the feed", await until(async () => { const f = await get("pulse:skills-feed"); return f && !f.items.some((i) => i.id === "plugins:e2e-fresh"); }, 4000));
    await shot(P, "skills-card.png", 1100, 700);
    await P.send("Emulation.clearDeviceMetricsOverride");
    await P.eval(`window.postMessage({ __pulse: 1, kind: "skills", data: { skills: [{ name: "Widget Studio", enabled: true }] } }, location.origin)`);
    check("skills turned on in claude.ai are treated as installed", await until(async () => { const f = await get("pulse:skills-feed"); return (await get("pulse:skills-marks"))?.detected?.includes("widgetstudio") && f && !f.items.some((i) => i.id === "plugins:widget-studio"); }, 4000));

    await clickIn("pulse-skills-host", "[data-act=close]");
    check("the close button hides the skills card", await until(() => P.eval(`!document.getElementById('pulse-skills-host')`), 3000));
    await P.eval(`(() => { history.pushState({}, '', '/new'); document.body.appendChild(document.createElement('div')); })()`);
    await sleep(900);
    check("the skills card stays closed until the page is reloaded", await P.eval(`!document.getElementById('pulse-skills-host')`));

    const SKT = await openTab("https://chatgpt.com/?e2e-skills");
    const toastId = await until(() => shadowNode("pulse-skills-toast", ".card", SKT), 9000);
    const toastText = toastId ? await onNode(toastId, `function () { return this.textContent.replace(/\\s+/g, ' '); }`, SKT) : "";
    check("skills card shows on the other AI sites", /Claude skills for you/.test(toastText) && /widget/i.test(toastText), toastText.slice(0, 140));
    await shot(SKT, "skills-toast.png", 1100, 700);
    await clickIn("pulse-skills-toast", "[data-act=later]", SKT);
    check("Hide for today closes it and is remembered", await until(async () => !(await SKT.eval(`!!document.getElementById('pulse-skills-toast')`)) && (await get("pulse:skills-seen"))?.hiddenOn, 4000));
    SKT.close();
    await P.send("Page.bringToFront");

    const wordToday = await until(async () => { const t = await get("pulse:wotd-today"); return t?.word && t; }, 6000);
    check("word of the day picked and cached for today", !!wordToday?.word?.id && /^\d{4}-\d\d-\d\d$/.test(wordToday.date), JSON.stringify({ date: wordToday?.date, word: wordToday?.word?.id, theme: wordToday?.theme }));
    check("word card moves up under the usage card when the skills card is closed", await until(() => P.eval(`!!document.querySelector('nav[aria-label=Conversations] > #pulse-sidebar-host + #pulse-word-host')`), 5000));
    const darkBox = await until(cardBox, 4000);
    await shot(P, "word-card-dark.png", 1100, 760);
    check("word card is medium size in the dark theme (default view)", darkBox && darkBox.h >= 200 && darkBox.h <= 280 && darkBox.inside, JSON.stringify(darkBox));
    check("word card text stays inside the card (dark)", await fitsCard());

    await P.eval(`document.querySelector('nav[aria-label=Conversations]').style.width = '170px'`);
    await poke();
    await sleep(500);
    const narrowBox = await cardBox();
    await shot(P, "word-card-narrow.png", 1100, 760);
    check("word card stays within 280px at the narrowest sidebar", narrowBox && narrowBox.h <= 280 && narrowBox.inside, JSON.stringify(narrowBox));
    check("word card text stays inside the card (narrow)", await fitsCard());
    await P.eval(`document.querySelector('nav[aria-label=Conversations]').style.width = '240px'`);

    await P.eval(`document.body.style.background = '#f5f4ef'; document.querySelector('nav[aria-label=Conversations]').style.background = '#ecebe6'`);
    await poke();
    const isLight = await until(async () => { const id = await shadowNode("pulse-word-host", ".t.light"); return !!id; }, 4000);
    const lightBox = await cardBox();
    await shot(P, "word-card-light.png", 1100, 760);
    check("word card follows the light theme and keeps its size", isLight && lightBox.h >= 200 && lightBox.h <= 280, JSON.stringify(lightBox));
    check("word card text stays inside the card (light)", await fitsCard());
    await P.eval(`document.body.style.background = '#262624'; document.querySelector('nav[aria-label=Conversations]').style.background = '#1f1e1d'`);
    await poke();

    await clickIn("pulse-word-host", "[data-act=more]");
    await sleep(300);
    const openBox = await cardBox();
    const moreText = await onNode(await shadowNode("pulse-word-host", ".wd"), `function () { return this.innerText; }`);
    await shot(P, "word-card-more.png", 1100, 760);
    check("'More' shows synonyms, antonyms, the second example and the task without growing past 280px",
      openBox.h <= 280 && /Synonyms/i.test(moreText) && /Antonyms/i.test(moreText) && /presentation or interview/i.test(moreText) && /Try it today/i.test(moreText), JSON.stringify(openBox));
    await clickIn("pulse-word-host", "[data-act=more]");

    await clickIn("pulse-word-host", "[data-act=known]");
    const known = await until(async () => (await get("pulse:wotd-today"))?.status === "known", 3000);
    const histKnown = (await get("pulse:wotd-history")).find((h) => h.date === wordToday.date);
    check("'I know it' saves the status in today's history entry", known && histKnown?.status === "known", JSON.stringify(histKnown));
    await clickIn("pulse-word-host", "[data-act=review]");
    const review = await until(async () => (await get("pulse:wotd-today"))?.status === "review", 3000);
    const histReview = (await get("pulse:wotd-history")).find((h) => h.date === wordToday.date);
    check("'Review later' saves status and the date it was marked", review && histReview?.status === "review" && histReview.markedOn === wordToday.date, JSON.stringify(histReview));

    await P.send("Runtime.enable");
    await clickIn("pulse-word-host", "[data-act=say]");
    await sleep(300);
    check("speaker button works without breaking the card", !!(await shadowNode("pulse-word-host", ".wd-say")) && !!(await shadowNode("pulse-word-host", ".wd")));
    const iso = P.events.filter((e) => e.method === "Runtime.executionContextCreated").map((e) => e.params.context).find((c) => c.auxData?.type === "isolated" && /Pulse/.test(c.name));
    if (iso) await P.send("Runtime.evaluate", { contextId: iso.id, expression: `Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true })` });
    await poke();
    await sleep(400);
    check("without speech support the speaker hides quietly and the card still renders", !!iso && !(await shadowNode("pulse-word-host", ".wd-say")) && !!(await shadowNode("pulse-word-host", ".wd-word")));
    await P.send("Runtime.disable");

    await P.send("Page.reload");
    await until(() => P.eval(`!!document.getElementById('pulse-word-host')`), 8000);
    const afterReload = await S.eval(`refreshWordOfTheDay('test')`);
    check("same word all day after a page reload", afterReload?.word?.id === wordToday.word.id && afterReload.date === wordToday.date, `${wordToday.word.id} -> ${afterReload?.word?.id}`);

    const tomorrow = await S.eval(`(async () => {
      const Real = Date;
      globalThis.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [Real.now() + 864e5])); } static now() { return Real.now() + 864e5; } };
      try { return await wordOfTheDay(); } finally { globalThis.Date = Real; }
    })()`);
    check("a new word appears when the date moves to tomorrow", tomorrow?.date && tomorrow.date !== wordToday.date && tomorrow.word.id !== wordToday.word.id, `${wordToday.date} ${wordToday.word.id} -> ${tomorrow?.date} ${tomorrow?.word?.id}`);
    const cardShowsTomorrow = await until(async () => { const id = await shadowNode("pulse-word-host", ".wd-word b"); return id && (await onNode(id, `function () { return this.textContent; }`)) === tomorrow.word.word; }, 4000);
    check("the open card refreshes to the new day's word", !!cardShowsTomorrow);
    const backToday = await S.eval(`refreshWordOfTheDay('test')`);
    check("back on today the original word returns from history", backToday?.word?.id === wordToday.word.id && backToday.status === "review");

    const caretOf = (sel) => P.eval(`getComputedStyle(document.querySelector(${JSON.stringify(sel)})).caretColor`);
    const DARK_BLUE = "rgb(91, 140, 255)", LIGHT_BLUE = "rgb(52, 97, 245)";
    check("caret is the usage blue in the prompt box", (await until(async () => (await caretOf("#composer")) === DARK_BLUE && DARK_BLUE, 4000)) === DARK_BLUE, await caretOf("#composer"));
    const onlyCaret = await P.eval(`(() => { const s = document.getElementById('pulse-caret-style'); return !!s && s.parentElement === document.head && [...s.sheet.cssRules].every((r) => r.style.length === 1 && r.style[0] === 'caret-color'); })()`);
    check("the injected stylesheet only sets caret-color", onlyCaret);
    const snapshot = `(() => { const out = {}; for (const sel of ['body', 'nav', 'main', '#msg', 'fieldset', '#composer', '[data-testid=model-selector-dropdown]']) { const el = document.querySelector(sel); if (!el) continue; const cs = getComputedStyle(el); out[sel] = [...cs].filter((p) => p !== 'caret-color').map((p) => p + ':' + cs.getPropertyValue(p)).join(';'); } return out; })()`;
    const withCaret = await P.eval(snapshot);
    await P.eval(`document.getElementById('pulse-caret-style').disabled = true`);
    const withoutCaret = await P.eval(snapshot);
    await P.eval(`document.getElementById('pulse-caret-style').disabled = false`);
    check("nothing else on the page changes visually", JSON.stringify(withCaret) === JSON.stringify(withoutCaret), Object.keys(withCaret).filter((k) => withCaret[k] !== withoutCaret[k]).join(","));

    await P.eval(`(() => { history.pushState({}, '', '/chat/bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee'); const old = document.querySelector('fieldset'); const f = document.createElement('fieldset'); f.innerHTML = '<div contenteditable="true" class="ProseMirror" id="composer2" style="min-height:40px"></div>'; old.replaceWith(f); })()`);
    await sleep(300);
    check("caret stays blue after switching chats without a reload", (await caretOf("#composer2")) === DARK_BLUE, await caretOf("#composer2"));
    await P.eval(`(() => { history.pushState({}, '', '/new'); const f = document.querySelector('fieldset'); const d = document.createElement('div'); d.innerHTML = '<div contenteditable="true" class="tiptap ProseMirror" data-testid="chat-input" id="composer3" style="min-height:40px"></div>'; f.replaceWith(d); })()`);
    await sleep(300);
    check("caret is blue in a new chat (test-id selector)", (await caretOf("#composer3")) === DARK_BLUE, await caretOf("#composer3"));
    await P.eval(`document.body.style.background = '#f5f4ef'`);
    const lightCaret = await until(async () => (await caretOf("#composer3")) === LIGHT_BLUE, 3000);
    check("caret follows the light theme's usage blue", lightCaret, await caretOf("#composer3"));
    await P.eval(`document.body.style.background = '#262624'`);
    check("caret returns to the dark theme's blue", await until(async () => (await caretOf("#composer3")) === DARK_BLUE, 3000));
    await P.eval(`document.getElementById('pulse-caret-style').remove()`);
    check("caret style comes back if the page drops it", await until(async () => (await caretOf("#composer3")) === DARK_BLUE, 3000));
    await P.eval(`(() => { const d = document.getElementById('composer3').parentElement; d.innerHTML = '<div><div contenteditable="true" translate="no" class="tiptap ProseMirror" id="composer4" style="min-height:40px"></div></div>'; })()`);
    await sleep(300);
    check("caret is blue in a bare ProseMirror box (no fieldset, no test id)", (await caretOf("#composer4")) === DARK_BLUE, await caretOf("#composer4"));
    await P.eval(`(() => { const s = document.createElement('style'); s.id = 'late-page-css'; s.textContent = '.ProseMirror[contenteditable] { caret-color: rgb(1, 2, 3) !important; }'; document.head.appendChild(s); })()`);
    check("caret stays blue when the page adds its own caret rule later", await until(async () => (await caretOf("#composer4")) === DARK_BLUE, 3000), await caretOf("#composer4"));
    await P.eval(`document.getElementById('late-page-css').remove()`);
    await P.eval(`(() => { document.getElementById('composer4').innerHTML = '<p class="is-empty" id="composer4p">x</p>'; const s = document.createElement('style'); s.id = 'inner-css'; s.textContent = 'main div .tiptap.ProseMirror[contenteditable][translate] p.is-empty { caret-color: rgb(4, 5, 6) !important; }'; document.head.appendChild(s); })()`);
    check("caret stays blue inside the box even when the page colors the inner paragraph", await until(async () => (await caretOf("#composer4p")) === DARK_BLUE, 3000), await caretOf("#composer4p"));
    await P.eval(`document.getElementById('inner-css').remove()`);
    await P.eval(`(() => { const d = document.getElementById('composer4').parentElement; d.innerHTML = '<textarea id="composer5" style="min-height:40px;width:300px"></textarea>'; })()`);
    await P.eval(`document.getElementById('composer5').focus()`);
    check("caret is blue in a prompt box with unknown markup once it is focused", await until(async () => (await caretOf("#composer5")) === DARK_BLUE, 3000), await caretOf("#composer5"));
    await P.eval(`(() => { const d = document.getElementById('composer5').parentElement; d.innerHTML = '<div contenteditable="true" translate="no" class="tiptap ProseMirror" id="composer4" style="min-height:40px"></div>'; })()`);

    const bankIds = await S.eval(`wordBank().then((b) => b.map((w) => w.id))`);
    const lowHistory = bankIds.slice(0, bankIds.length - 20).map((id, i) => ({ date: new Date(Date.UTC(2025, 0, 1) + i * 864e5).toISOString().slice(0, 10), wordId: id, status: "new" }));
    const keep = await get("pulse:wotd-history");
    const fullHistory = [...lowHistory, ...keep];
    const sameHistory = (a, b) => { const norm = (list) => JSON.stringify((list || []).map((h) => Object.fromEntries(Object.entries(h).sort()))); return norm(a) === norm(b); };
    await S.eval(`chrome.storage.local.set({ 'pulse:wotd-history': ${JSON.stringify(fullHistory)}, 'pulse:wotd-sync': {}, 'pulse:wotd-imported': [] })`);
    wordPack = { version: 2, words: [packWord("e2e-standup"), packWord("e2e-standup"), packWord("explain"), { id: "broken" }, packWord("e2e-retro", "soft-skills")] };
    packCalls = dictCalls = 0;
    const first = await S.eval(`syncWordBank('test')`);
    const imported = await get("pulse:wotd-imported");
    check("nearly empty bank: online import adds only the valid new pack words", first?.ran && imported?.map((w) => w.id).join() === "e2e-standup,e2e-retro" && packCalls === 1, JSON.stringify({ reason: first?.reason, imported: imported?.map((w) => w.id), packCalls }));
    const second = await S.eval(`syncWordBank('test')`);
    check("import runs at most once a day", second?.reason === "checked-today" && packCalls === 1, second?.reason);
    check("import never touches the history", sameHistory(await get("pulse:wotd-history"), fullHistory));

    wordPack = "{ not json";
    await S.eval(`chrome.storage.local.set({ 'pulse:wotd-sync': { version: 2, waitingOnline: true, retryAt: Date.now() + 3600e3 } })`);
    const before = packCalls;
    await P.eval(`window.dispatchEvent(new Event('online'))`);
    const afterOnline = await until(async () => packCalls > before && (await get("pulse:wotd-sync"))?.lastRunAt, 5000);
    const syncState = await get("pulse:wotd-sync");
    check("the 'online' event retries the import right away", !!afterOnline, JSON.stringify(syncState));
    check("a broken pack adds nothing and leaves the card and history alone", (await get("pulse:wotd-imported")).length === 2 && sameHistory(await get("pulse:wotd-history"), fullHistory) && !!(await shadowNode("pulse-word-host", ".wd-word")), `dictionary lookups: ${dictCalls}`);
    const wordX = await (async () => { const id = await shadowNode("pulse-word-host", ".wd"); return id && onNode(id, `function () { const r = this.getBoundingClientRect(), x = this.querySelector('.wd-x').getBoundingClientRect(); return { top: Math.round(x.top - r.top), right: Math.round(r.right - x.right) }; }`); })();
    check("word card has a close button in its top-right corner", wordX && wordX.top <= 16 && wordX.right <= 16, JSON.stringify(wordX));
    await P.send("Page.bringToFront");
    await clickIn("pulse-word-host", "[data-act=close]");
    check("the close button hides the word card", await until(() => P.eval(`!document.getElementById('pulse-word-host')`), 3000));
    await P.eval(`(() => { history.pushState({}, '', '/new'); document.body.appendChild(document.createElement('div')); })()`);
    await poke();
    await sleep(900);
    check("the word card stays closed until the page is reloaded", await P.eval(`!document.getElementById('pulse-word-host')`));
    await P.send("Page.reload");
    check("after a reload the word card and the skills card come back", await until(() => P.eval(`!!document.getElementById('pulse-word-host') && !!document.getElementById('pulse-skills-host')`), 10000));
    await S.eval(`chrome.storage.local.set({ 'pulse:wotd-history': ${JSON.stringify(keep)} })`);

    console.log(`\nusage endpoint calls: ${usageCalls} · screenshots in ${DIR}`);
    S.close(); P.close(); PP.close();
  } catch (e) {
    console.log("ERROR", e.stack || e.message);
    results.push(false);
  } finally {
    chrome.kill();
    server.close();
    const failed = results.filter((x) => !x).length;
    console.log(failed ? `\n${failed} FAILED` : `\nALL ${results.length} PASSED`);
    process.exit(failed ? 1 : 0);
  }
})();
