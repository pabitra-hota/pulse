/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../lib/skills.js");

const DAY = 864e5;
const NOW = Date.parse("2026-12-11T12:00:00Z");
const [OFFICIAL, PLUGINS, COMPOSIO, AWESOME] = S.SOURCES;

const skill = (id, extra = {}) => ({
  id, key: S.norm(id.split(":")[1]), name: id.split(":")[1], desc: "", url: "https://github.com/x/y", source: id.split(":")[0],
  official: ["skills", "plugins"].includes(id.split(":")[0]), type: "skill", category: "", install: "", releasedAt: null, ...extra,
});

test("SKILL.md frontmatter: plain, quoted and folded descriptions", () => {
  assert.deepEqual(S.parseSkillMd("---\nname: pdf\ndescription: Work with PDF files.\nlicense: MIT\n---\n# PDF"), { name: "pdf", description: "Work with PDF files." });
  assert.equal(S.parseSkillMd('---\nname: "xlsx"\ndescription: "Spreadsheets: formulas and charts"\n---').description, "Spreadsheets: formulas and charts");
  assert.equal(S.parseSkillMd("---\nname: docx\ndescription: >\n  Create and edit\n  Word documents.\n---").description, "Create and edit Word documents.");
  assert.equal(S.parseSkillMd("no frontmatter"), null);
  assert.equal(S.parseSkillMd("---\nname: only-name\n---"), null);
});

test("official skills manifest lists skill folders with install commands", () => {
  const paths = S.skillPaths({ name: "anthropic-agent-skills", plugins: [{ name: "document-skills", skills: ["./skills/pdf", "./skills/xlsx/"] }, { name: "bad", skills: ["../etc", 4] }] });
  assert.deepEqual(paths, [
    { path: "skills/pdf", plugin: "document-skills", marketplace: "anthropic-agent-skills" },
    { path: "skills/xlsx", plugin: "document-skills", marketplace: "anthropic-agent-skills" },
  ]);
});

test("plugin marketplace entries get a GitHub link and an install command", () => {
  const items = S.parseMarketplace({
    name: "claude-plugins-official",
    plugins: [
      { name: "asana", description: "Asana tasks from Claude Code.", source: "./external_plugins/asana", category: "productivity" },
      { name: "aikido", description: "Security scanning.", source: { source: "url", url: "https://github.com/AikidoSec/aikido-claude-plugin.git" } },
      { name: "adobe", description: "Creative tools.", source: { source: "git-subdir", url: "https://github.com/adobe/skills.git", path: "plugins/cc", ref: "main" } },
      { name: "site", description: "Has a homepage.", homepage: "https://example.com/plugin", source: "./plugins/site" },
      { name: "no-desc" },
    ],
  }, PLUGINS);
  assert.deepEqual(items.map((i) => i.url), [
    "https://github.com/anthropics/claude-plugins-official/tree/main/external_plugins/asana",
    "https://github.com/AikidoSec/aikido-claude-plugin",
    "https://github.com/adobe/skills/tree/main/plugins/cc",
    "https://example.com/plugin",
  ]);
  assert.equal(items[0].id, "plugins:asana");
  assert.equal(items[0].install, "/plugin install asana@claude-plugins-official");
  assert.equal(items[0].type, "plugin");
  assert.equal(items[0].official, true);
});

test("awesome lists: bullets and tables, relative links, skipped sections and author credits", () => {
  const md = [
    "## Contents",
    "- [Skills](#skills) - Jump to the list of skills",
    "## Skills",
    "### Document Processing",
    "- [Markdown to EPUB](https://github.com/smerchek/claude-epub-skill) - Converts markdown files into EPUB ebooks. *By [@smerchek](https://github.com/smerchek)*",
    "- [MCP Builder](./mcp-builder/) - Guides creation of high-quality MCP servers.",
    "- [Short](https://github.com/a/b) - Tiny",
    "| **[playwright-skill](https://github.com/lackeyjb/playwright-skill)** | General-purpose browser automation using Playwright |",
    "## Getting Started",
    "- [Setup guide](https://github.com/x/guide) - How to install skills step by step",
  ].join("\n");
  const items = S.parseAwesome(md, COMPOSIO);
  assert.deepEqual(items.map((i) => i.id), ["composio:markdown-to-epub", "composio:mcp-builder", "composio:playwright-skill"]);
  assert.equal(items[0].desc, "Converts markdown files into EPUB ebooks.");
  assert.equal(items[0].category, "Document Processing");
  assert.equal(items[1].url, "https://github.com/ComposioHQ/awesome-claude-skills/tree/master/mcp-builder");
  assert.equal(items[2].official, false);
});

test("commit messages date a release by whole words only", () => {
  const items = [skill("composio:imagen"), skill("composio:septim-agents-pack"), skill("composio:great-cto"), skill("composio:deep-research"), skill("composio:research")];
  assert.deepEqual(S.idsInMessage("Add Septim Agents Pack skill (#748)", items), ["composio:septim-agents-pack"]);
  assert.deepEqual(S.idsInMessage("Add great_cto: Claude Code SDLC plugin", items), ["composio:great-cto"]);
  assert.deepEqual(S.idsInMessage("Add deep-research skill", items), ["composio:deep-research"]);
  assert.deepEqual(S.idsInMessage("Update imagen skill docs", items), []);
  assert.deepEqual(S.idsInMessage("bump(imagen): 1 -> 2", items), []);
});

test("commit details show which skills a commit added", () => {
  assert.deepEqual(S.addedIds({ files: [
    { filename: "skills/new-one/SKILL.md", status: "added" },
    { filename: "skills/pdf/SKILL.md", status: "modified" },
    { filename: "skills/new-one/scripts/run.py", status: "added" },
  ] }, OFFICIAL, new Set()), ["skills:new-one"]);
  const known = new Set(["plugins:shiny", "plugins:old"]);
  assert.deepEqual(S.addedIds({ files: [{ filename: ".claude-plugin/marketplace.json", patch: '@@ -1 +1 @@\n+    {\n+      "name": "shiny",\n+      "author": { "name": "Someone" },\n-      "name": "old",\n       "name": "old"' }] }, PLUGINS, known), ["plugins:shiny"]);
  assert.deepEqual(S.addedIds({ files: [{ filename: "README.md", patch: "+- [Cool Skill](https://github.com/a/cool) - Does cool things fast\n+Some text" }] }, COMPOSIO, new Set(["composio:cool-skill"])), ["composio:cool-skill"]);
});

function mockGitHub(routes) {
  const calls = [];
  const fetcher = async (url, { etag } = {}) => {
    calls.push(url);
    for (const [re, reply] of routes) {
      if (re.test(url)) {
        const r = typeof reply === "function" ? reply(url, etag) : reply;
        return { etag: null, ...r, text: typeof r.text === "string" || r.text === undefined ? r.text : JSON.stringify(r.text) };
      }
    }
    return { status: 404 };
  };
  return { fetcher, calls };
}

const commit = (sha, date, message) => ({ sha, commit: { message, committer: { date } } });

function catalogRoutes(state) {
  return [
    [/anthropics\/skills\/main\/\.claude-plugin\/marketplace\.json$/, () => ({ status: 200, etag: '"s1"', text: { name: "anthropic-agent-skills", plugins: [{ name: "document-skills", skills: state.officialSkills }] } })],
    [/anthropics\/skills\/main\/skills\/([\w-]+)\/SKILL\.md$/, (url) => ({ status: 200, text: `---\nname: ${url.split("/").slice(-2)[0]}\ndescription: The ${url.split("/").slice(-2)[0]} skill for documents.\n---` })],
    [/claude-plugins-official\/main\/\.claude-plugin\/marketplace\.json$/, (url, etag) => (etag === '"p1"' && !state.pluginsChanged ? { status: 304 } : { status: 200, etag: '"p1"', text: { name: "claude-plugins-official", plugins: state.plugins } })],
    [/raw\.githubusercontent\.com\/(ComposioHQ|travisvn)\//, { status: 200, text: "## Skills\n- [Trading Desk](https://github.com/t/desk) - Stock trading scanner and earnings notes" }],
    [/api\.github\.com\/repos\/anthropics\/claude-plugins-official\/commits\?/, () => (state.rateLimited ? { status: 403, rateReset: state.rateReset } : { status: 200, text: state.pluginCommits })],
    [/api\.github\.com\/repos\/.*\/commits\?/, { status: 200, text: [] }],
    [/api\.github\.com\/repos\/.*\/commits\/\w+$/, { status: 200, text: { files: [] } }],
  ];
}

test("first sync builds the catalog and dates releases from commit messages", async () => {
  const state = {
    officialSkills: ["./skills/pdf", "./skills/xlsx"],
    plugins: [{ name: "champion-kit", description: "Kit for champions.", source: "./plugins/champion-kit" }, { name: "xcode", description: "Build iOS apps.", source: "./plugins/xcode" }],
    pluginCommits: [commit("a1", "2026-12-07T10:00:00Z", "bump(xcode): 1 -> 2"), commit("a2", "2026-12-06T10:00:00Z", "Add champion-kit plugin (#7017)"), commit("a3", "2026-11-06T10:00:00Z", "Add Xcode plugin (xcode)")],
  };
  const { fetcher, calls } = mockGitHub(catalogRoutes(state));
  const r = await S.syncCatalog({ fetcher, now: NOW });
  assert.equal(r.ran, true);
  const by = Object.fromEntries(r.catalog.map((i) => [i.id, i]));
  assert.ok(by["skills:pdf"] && by["skills:xlsx"] && by["plugins:xcode"] && by["composio:trading-desk"] && by["awesome:trading-desk"]);
  assert.equal(by["skills:pdf"].install, "/plugin install document-skills@anthropic-agent-skills");
  assert.equal(by["plugins:champion-kit"].releasedAt, Date.parse("2026-12-06T10:00:00Z"));
  assert.equal(by["plugins:xcode"].releasedAt, Date.parse("2026-11-06T10:00:00Z"));
  assert.equal(by["skills:pdf"].releasedAt, null);
  assert.equal(r.added, 0);
  assert.ok(calls.filter((u) => u.startsWith("https://api.github.com/")).length <= 12, "first run stays well inside the GitHub limit");
});

test("later syncs: throttled, 304 keeps items, new entries count as released now, rate limits back off", async () => {
  const state = {
    officialSkills: ["./skills/pdf"],
    plugins: [{ name: "xcode", description: "Build iOS apps.", source: "./plugins/xcode" }],
    pluginCommits: [],
  };
  const { fetcher, calls } = mockGitHub(catalogRoutes(state));
  const first = await S.syncCatalog({ fetcher, now: NOW });
  const again = await S.syncCatalog({ fetcher, catalog: first.catalog, state: first.state, now: NOW + 60e3 });
  assert.equal(again.ran, false);
  assert.equal(again.reason, "fresh");

  const before = calls.length;
  const kept = await S.syncCatalog({ fetcher, catalog: first.catalog, state: first.state, now: NOW + 3600e3 });
  assert.equal(kept.catalog.find((i) => i.id === "plugins:xcode").firstSeen, NOW);
  assert.equal(kept.added, 0);
  assert.ok(calls.slice(before).every((u) => !u.startsWith("https://api.github.com/")), "nothing changed, so no API calls");

  state.pluginsChanged = true;
  state.rateLimited = true;
  state.plugins = [...state.plugins, { name: "brand-new", description: "Fresh off the press.", source: "./plugins/brand-new" }];
  const later = NOW + 2 * 3600e3;
  state.rateReset = later + 30 * 60e3;
  const next = await S.syncCatalog({ fetcher, catalog: kept.catalog, state: kept.state, now: later });
  assert.equal(next.added, 1);
  assert.equal(next.catalog.find((i) => i.id === "plugins:brand-new").releasedAt, later);
  assert.equal(next.state.retryAt, later + 30 * 60e3);
  assert.equal(next.catalog.find((i) => i.id === "plugins:xcode").releasedAt, null);
});

test("a failed source keeps its old items", async () => {
  const old = [{ ...skill("composio:keep-me"), firstSeen: NOW - DAY }];
  const { fetcher } = mockGitHub([[/./, { status: 500 }]]);
  const r = await S.syncCatalog({ fetcher, catalog: old, now: NOW, force: true });
  assert.deepEqual(r.catalog.map((i) => i.id), ["composio:keep-me"]);
});

const CATALOG = [
  skill("skills:pdf", { name: "pdf", desc: "Read, merge and split PDF files and fill PDF forms." }),
  skill("skills:xlsx", { name: "xlsx", desc: "Excel spreadsheets with formulas and charts." }),
  skill("skills:frontend-design", { name: "frontend-design", desc: "Distinctive UI design for web pages and landing pages." }),
  skill("plugins:trader", { name: "trader", type: "plugin", desc: "Stock trading scanner, earnings and market news." }),
  skill("plugins:security", { name: "security", type: "plugin", desc: "Security audit and vulnerability scanning for code." }),
  skill("composio:pdf", { name: "pdf", desc: "Extract text from PDFs." }),
  skill("composio:gif-maker", { name: "gif-maker", desc: "Make animated GIF images." }),
];

test("the profile ranks skills that match your own chats", () => {
  const titles = [
    { text: "Merge two PDF reports", at: NOW - DAY },
    { text: "Fill a PDF form", at: NOW - 2 * DAY },
    { text: "Earnings for TSLA", at: NOW - 40 * DAY },
  ];
  const profile = S.buildProfile({ titles, now: NOW });
  const pdf = S.score(CATALOG[0], profile, NOW);
  const trader = S.score(CATALOG[3], profile, NOW);
  const gif = S.score(CATALOG[6], profile, NOW);
  assert.ok(pdf.score > trader.score && trader.score > gif.score, JSON.stringify({ pdf, trader, gif }));
  assert.ok(pdf.reasons.includes("pdf"), pdf.reasons.join());
  const cooled = S.buildProfile({ titles, dismissed: [CATALOG[0]], now: NOW });
  assert.ok(S.score(CATALOG[0], cooled, NOW).score < pdf.score, "Not for me cools that topic down");
});

test("feed: newest releases first, then the best fits, without owned or dismissed skills", () => {
  const profile = S.buildProfile({ titles: ["Stock trading scanner ideas", "Landing page design"], now: NOW });
  const catalog = CATALOG.map((it) => (it.id === "plugins:security" ? { ...it, releasedAt: NOW - DAY } : it));
  const feed = S.pickFeed({ catalog, profile, now: NOW });
  assert.equal(feed[0].id, "plugins:security");
  assert.equal(feed[0].tag, "new");
  assert.deepEqual(feed.slice(1).map((f) => f.tag), ["fit", "fit"]);
  assert.deepEqual(feed.slice(1).map((f) => f.id).sort(), ["plugins:trader", "skills:frontend-design"]);
  assert.equal(feed[0].label, "Official plugin");

  const owned = S.pickFeed({ catalog, profile, have: ["plugins:trader", "Frontend Design"], dismissed: ["plugins:security"], now: NOW });
  assert.ok(!owned.some((f) => ["plugins:trader", "skills:frontend-design", "plugins:security"].includes(f.id)), owned.map((f) => f.id).join());
  assert.ok(!S.pickFeed({ catalog, now: NOW, size: 10 }).some((f) => f.id === "composio:pdf"), "a community copy of an official skill is hidden");
});

test("feed: a newer release replaces older ones, and old releases stop being new", () => {
  const base = CATALOG.map((it) => (it.id === "skills:xlsx" ? { ...it, releasedAt: NOW - 2 * DAY } : it));
  const quiet = S.pickFeed({ catalog: base, now: NOW });
  assert.equal(quiet[0].id, "skills:xlsx", "no release today: the 2-day-old one stays");
  assert.equal(quiet[0].tag, "new");
  const busy = base.map((it) => (it.id === "skills:pdf" ? { ...it, releasedAt: NOW - 60e3 } : it));
  const fresh = S.pickFeed({ catalog: busy, now: NOW });
  assert.equal(fresh[0].id, "skills:pdf");
  assert.ok(!fresh.some((f) => f.id === "skills:xlsx" && f.tag === "new"), "the older release drops out of New");
  const stale = S.pickFeed({ catalog: base, now: NOW + 20 * DAY });
  assert.ok(!stale.some((f) => f.tag === "new"), "nothing is new after two weeks");
  assert.equal(stale[0].id, "skills:xlsx");
  assert.equal(stale[0].tag, "latest", "the newest release still shows, marked Latest");
  assert.ok(!S.pickFeed({ catalog: base, now: NOW + 200 * DAY }).some((f) => f.tag === "latest"), "very old releases are not shown as latest");
});

test("feed: the best fit stays, the other picks rotate day by day", () => {
  const many = Array.from({ length: 9 }, (_, i) => skill(`plugins:pdf-tool-${i}`, { name: `pdf tool ${i}`, desc: `PDF helper number ${i}${" pdf".repeat(9 - i)}` }));
  const profile = S.buildProfile({ titles: ["pdf pdf pdf"], now: NOW });
  const days = [0, 1, 2, 3].map((d) => S.pickFeed({ catalog: many, profile, now: NOW + d * DAY }).map((f) => f.id));
  assert.ok(days.every((d) => d[0] === days[0][0]), "the top match is always shown");
  assert.ok(new Set(days.map((d) => d.slice(1).join())).size > 1, "the rest changes from day to day");
  assert.deepEqual(S.pickFeed({ catalog: many, profile, now: NOW }), S.pickFeed({ catalog: many, profile, now: NOW + 3600e3 }));
});

test("names from claude.ai's skills list, enabled ones only", () => {
  const names = S.namesFromJson({ skills: [{ name: "PDF", enabled: true }, { display_title: "Frontend Design" }, { name: "Off", enabled: false }], cursor: null });
  assert.deepEqual(names.sort(), ["frontenddesign", "pdf"]);
});

test("age labels", () => {
  const at = (d) => NOW - d * DAY;
  assert.equal(S.ageLabel(NOW, NOW), "today");
  assert.equal(S.ageLabel(at(1), NOW), "yesterday");
  assert.equal(S.ageLabel(at(3), NOW), "3d ago");
  assert.equal(S.ageLabel(at(21), NOW), "3w ago");
  assert.equal(S.ageLabel(null, NOW), "");
});
