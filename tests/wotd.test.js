/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
process.env.TZ = "Asia/Kolkata";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const W = require("../lib/wotd.js");
const P = require("../lib/wordpack.js");

const BANK = JSON.parse(fs.readFileSync(path.join(__dirname, "../lib/words/bank.json"), "utf8"));
const CANDIDATES = JSON.parse(fs.readFileSync(path.join(__dirname, "../lib/words/candidates.json"), "utf8"));
const INSTALL = "2026-12-11";
const SEED = "a1b2c3d4e5f60718";

function simulate(days, { bank = BANK, seed = SEED, install = INSTALL, mark } = {}) {
  let history = [];
  const picks = [];
  for (let i = 0; i < days; i++) {
    const date = W.addDays(install, i);
    const pick = W.pickWord({ date, seed, installDate: install, history, bank });
    history = W.recordPick(history, date, pick);
    picks.push({ date, ...pick, word: bank.find((w) => w.id === pick.wordId) });
    const status = mark?.(i, pick);
    if (status) history = W.markWord(history, date, pick.wordId, status);
  }
  return { history, picks };
}

function dictEntry(word, { pos = "verb", def = `To ${word} something in a clear way.`, synonyms = ["alpha", "beta", "gamma"], antonyms = [] } = {}) {
  return [{ word, meanings: [{ partOfSpeech: pos, definitions: [{ definition: def, synonyms: [], antonyms: [] }], synonyms, antonyms }] }];
}

function packWord(id, extra = {}) {
  return {
    id,
    word: id,
    pos: "verb",
    pronunciation: "test-word",
    meaning: "A test meaning.",
    synonyms: ["one", "two", "three"],
    antonyms: ["None common"],
    examples: { conversation: "We said it in class.", presentation: "We said it in the demo." },
    task: "Use it once today.",
    category: "workplace",
    level: 1,
    ...extra,
  };
}

test("word bank: at least 365 complete entries with unique ids and words", () => {
  assert.ok(BANK.length >= 365, `only ${BANK.length} words`);
  const ids = new Set();
  const words = new Set();
  for (const w of BANK) {
    assert.ok(W.validWord(w), `invalid entry: ${w.id}`);
    assert.equal(w.synonyms.length, 3, w.id);
    assert.ok(w.antonyms.length === 2 || (w.antonyms.length === 1 && w.antonyms[0] === "None common"), w.id);
    assert.ok(!ids.has(w.id), `duplicate id ${w.id}`);
    assert.ok(!words.has(w.word.toLowerCase()), `duplicate word ${w.word}`);
    ids.add(w.id);
    words.add(w.word.toLowerCase());
  }
});

test("word bank: categories evenly spread and every level present", () => {
  for (const c of W.CATEGORIES) {
    const list = BANK.filter((w) => w.category === c);
    assert.ok(list.length >= 55 && list.length <= 70, `${c}: ${list.length}`);
    for (const level of [1, 2, 3]) assert.ok(list.filter((w) => w.level === level).length >= 10, `${c} level ${level}`);
  }
});

test("word bank and candidates: plain printable ASCII only, no hidden characters", () => {
  for (const file of ["bank.json", "candidates.json"]) {
    const raw = fs.readFileSync(path.join(__dirname, "../lib/words", file), "utf8");
    assert.ok(!/[^\x09\x0a\x20-\x7e]/.test(raw), `${file} has non-ASCII characters`);
  }
});

test("candidates: 300+ new plain words with category, level and pronunciation", () => {
  assert.ok(CANDIDATES.length >= 300, `only ${CANDIDATES.length}`);
  const bankWords = new Set(BANK.map((w) => w.word.toLowerCase()));
  const seen = new Set();
  for (const c of CANDIDATES) {
    assert.ok(/^[a-z][a-z-]*$/.test(c.word), c.word);
    assert.ok(!bankWords.has(c.word), `${c.word} already in bank`);
    assert.ok(!seen.has(c.word), `${c.word} listed twice`);
    seen.add(c.word);
    assert.ok(W.CATEGORIES.includes(c.category) && [1, 2, 3].includes(c.level) && c.pronunciation && c.pos, c.word);
  }
  for (const c of W.CATEGORIES) assert.ok(CANDIDATES.filter((x) => x.category === c).length >= 45, c);
});

test("local date, not UTC: the day changes at local midnight", () => {
  assert.equal(W.localDate(new Date("2026-12-10T18:29:00Z")), "2026-12-10");
  assert.equal(W.localDate(new Date("2026-12-10T18:31:00Z")), "2026-12-11");
  assert.equal(W.nextMidnight(new Date("2026-12-10T20:00:00Z")), Date.parse("2026-12-11T18:30:00Z"));
});

test("same word all day, new word the next day", () => {
  const date = "2026-12-14";
  const a = W.pickWord({ date, seed: SEED, installDate: INSTALL, history: [], bank: BANK });
  const b = W.pickWord({ date, seed: SEED, installDate: INSTALL, history: [], bank: [...BANK].reverse() });
  assert.deepEqual(a, b);
  const history = W.recordPick([], date, a);
  assert.equal(W.pickWord({ date, seed: SEED, installDate: INSTALL, history, bank: BANK }).wordId, a.wordId);
  assert.equal(W.recordPick(history, date, { wordId: "other" }), history);
  const tomorrow = W.pickWord({ date: W.addDays(date, 1), seed: SEED, installDate: INSTALL, history, bank: BANK });
  assert.notEqual(tomorrow.wordId, a.wordId);
});

test("400-day simulation: no repeat inside a category cycle", () => {
  const { picks } = simulate(400, { mark: (i) => (i % 9 === 0 ? "review" : i % 4 === 0 ? "known" : null) });
  const size = Object.fromEntries(W.CATEGORIES.map((c) => [c, BANK.filter((w) => w.category === c).length]));
  const cycle = Object.fromEntries(W.CATEGORIES.map((c) => [c, new Set()]));
  let cycles = 0;
  for (const p of picks) {
    if (p.repeat) continue;
    const seen = cycle[p.word.category];
    if (seen.has(p.wordId)) {
      assert.equal(seen.size, size[p.word.category], `${p.wordId} repeated on ${p.date} before its cycle finished`);
      cycle[p.word.category] = new Set([p.wordId]);
      cycles++;
    } else seen.add(p.wordId);
  }
  assert.equal(picks.length, 400);
  assert.ok(cycles >= 2, `expected at least two categories to start a new cycle, got ${cycles}`);
});

test("700-day simulation on a small bank wraps into new cycles cleanly", () => {
  const small = W.CATEGORIES.flatMap((c) => BANK.filter((w) => w.category === c).slice(0, 8));
  const { picks } = simulate(700, { bank: small });
  const per = Object.fromEntries(W.CATEGORIES.map((c) => [c, []]));
  for (const p of picks) if (!p.repeat) per[p.word.category].push(p.wordId);
  for (const c of W.CATEGORIES) {
    const ids = per[c];
    assert.ok(ids.length > 16, `${c} only shown ${ids.length} times`);
    for (let i = 0; i + 8 <= ids.length; i += 8) assert.equal(new Set(ids.slice(i, i + 8)).size, 8, `${c} cycle ${i / 8} repeats`);
  }
});

test("weekday themes: Mon presentation, Tue conversation, Wed tech, Thu interview, Fri alternates", () => {
  const { picks } = simulate(140);
  const expected = { 1: "presentation", 2: "conversation", 3: "tech-communication", 4: "interview" };
  const fridays = [];
  for (const p of picks) {
    const day = W.weekday(p.date);
    if (expected[day]) assert.equal(p.word.category, expected[day], p.date);
    if (day === 5) fridays.push(p.word.category);
    if (day === 6 && !p.repeat) assert.ok(W.CATEGORIES.includes(p.word.category));
  }
  assert.ok(fridays.every((c) => c === "workplace" || c === "soft-skills"));
  for (let i = 1; i < fridays.length; i++) assert.notEqual(fridays[i], fridays[i - 1], "Friday themes should alternate");
  const sundays = picks.filter((p) => W.weekday(p.date) === 0).map((p) => p.word.category);
  assert.ok(new Set(sundays).size >= 3, "Sunday should vary its category");
});

test("level progression: weeks 1-4 level 1, weeks 5-12 up to level 2, then all", () => {
  const { picks } = simulate(130);
  for (const [i, p] of picks.entries()) {
    if (p.repeat) continue;
    if (i < 28) assert.equal(p.word.level, 1, p.date);
    else if (i < 84) assert.ok(p.word.level <= 2, p.date);
  }
  assert.ok(picks.slice(84).some((p) => p.word.level === 3));
  assert.equal(W.maxLevel(INSTALL, W.addDays(INSTALL, 27)), 1);
  assert.equal(W.maxLevel(INSTALL, W.addDays(INSTALL, 28)), 2);
  assert.equal(W.maxLevel(INSTALL, W.addDays(INSTALL, 84)), 3);
});

test("level rule relaxes by one level when nothing fits", () => {
  const bank = [...BANK.filter((w) => w.category !== "presentation"), ...BANK.filter((w) => w.category === "presentation" && w.level >= 2)];
  const pick = W.pickWord({ date: "2026-12-14", seed: SEED, installDate: INSTALL, history: [], bank });
  const word = bank.find((w) => w.id === pick.wordId);
  assert.equal(word.category, "presentation");
  assert.equal(word.level, 2);
});

test("Saturday review: shows a word marked 'Review later' at least 7 days ago", () => {
  const saturday = "2026-12-19";
  assert.equal(W.weekday(saturday), 6);
  const old = { date: "2026-12-11", wordId: "articulate", status: "review", theme: "presentation", markedOn: "2026-12-11" };
  const recent = { date: "2026-12-15", wordId: "concise", status: "review", theme: "presentation", markedOn: "2026-12-15" };
  const due = W.pickWord({ date: saturday, seed: SEED, installDate: INSTALL, history: [old, recent], bank: BANK });
  assert.deepEqual(due, { wordId: "articulate", theme: "review", repeat: true });

  const notYet = W.pickWord({ date: saturday, seed: SEED, installDate: INSTALL, history: [recent], bank: BANK });
  assert.equal(notYet.repeat, false);
  assert.notEqual(notYet.wordId, "concise");

  const knownLater = [old, { date: "2026-12-12", wordId: "articulate", status: "known", theme: "review", repeat: true }];
  assert.equal(W.pickWord({ date: saturday, seed: SEED, installDate: INSTALL, history: knownLater, bank: BANK }).repeat, false);

  const reviewed = W.recordPick([old], saturday, due);
  assert.equal(reviewed.at(-1).repeat, true);
  const nextSaturday = W.pickWord({ date: W.addDays(saturday, 7), seed: SEED, installDate: INSTALL, history: reviewed, bank: BANK });
  assert.equal(nextSaturday.repeat, false, "a reviewed word is not shown again unless marked again");
});

test("marking keeps history consistent", () => {
  let history = W.recordPick([], "2026-12-14", { wordId: "explain", theme: "presentation" });
  history = W.markWord(history, "2026-12-14", "explain", "review");
  assert.deepEqual(history, [{ date: "2026-12-14", wordId: "explain", status: "review", theme: "presentation", markedOn: "2026-12-14" }]);
  history = W.markWord(history, "2026-12-14", "explain", "known");
  assert.deepEqual(history, [{ date: "2026-12-14", wordId: "explain", status: "known", theme: "presentation" }]);
});

test("low-bank trigger: under 5 unseen in a category or under 30 in total", () => {
  assert.equal(W.bankIsLow([], BANK), false);
  const presentation = BANK.filter((w) => w.category === "presentation");
  const seenAllButFour = presentation.slice(4).map((w, i) => ({ date: W.addDays(INSTALL, i), wordId: w.id, status: "new" }));
  assert.equal(W.bankIsLow(seenAllButFour, BANK), true);
  const seenAllButFive = presentation.slice(5).map((w, i) => ({ date: W.addDays(INSTALL, i), wordId: w.id, status: "new" }));
  assert.equal(W.bankIsLow(seenAllButFive, BANK), false);
  const nearlyAll = BANK.slice(0, BANK.length - 29).map((w, i) => ({ date: W.addDays(INSTALL, i), wordId: w.id, status: "new" }));
  assert.equal(W.bankIsLow(nearlyAll, BANK), true);
});

test("validation: rejects broken, duplicate and hidden-character entries", () => {
  const good = packWord("standup-ready");
  assert.ok(W.validWord(good));
  assert.ok(W.validWord(packWord("two-ants", { antonyms: ["late", "slow"] })));
  assert.ok(!W.validWord(packWord("one-ant", { antonyms: ["late"] })));
  assert.ok(!W.validWord(packWord("mixed-ants", { antonyms: ["late", "None common"] })));
  assert.ok(!W.validWord(packWord("two-syns", { synonyms: ["a", "b"] })));
  assert.ok(!W.validWord(packWord("no-task", { task: "" })));
  assert.ok(!W.validWord(packWord("bad-cat", { category: "gre" })));
  assert.ok(!W.validWord(packWord("bad-level", { level: 4 })));
  assert.ok(!W.validWord(packWord("Bad Id")));
  assert.ok(!W.validWord(packWord("zw", { meaning: "Hidden" + String.fromCharCode(0x200b) + "char." })));
  assert.ok(!W.validWord({ ...good, examples: null }));
  assert.ok(!W.validWord(null));

  const { added, rejected } = W.mergeWords(BANK, [good, good, packWord("explain"), packWord("other-id", { word: "Explain" }), { junk: true }, "text"]);
  assert.deepEqual(added.map((w) => w.id), ["standup-ready"]);
  assert.equal(rejected, 5);
  assert.deepEqual(W.combineBank(BANK, [good, packWord("explain")]).length, BANK.length + 1);
});

test("dictionary fallback: fills meaning and synonyms, skips weak entries", () => {
  const cand = { word: "convey", pos: "verb", pronunciation: "kun-vay", category: "presentation", level: 3 };
  const entry = P.fromDictionary(cand, dictEntry("convey", { def: "to communicate or make known", synonyms: ["communicate", "express", "relay", "impart"], antonyms: ["withhold", "conceal"] }));
  assert.ok(W.validWord(entry));
  assert.equal(entry.meaning, "To communicate or make known.");
  assert.deepEqual(entry.synonyms, ["communicate", "express", "relay"]);
  assert.deepEqual(entry.antonyms, ["withhold", "conceal"]);
  assert.match(entry.examples.conversation, /'convey'/);
  assert.match(entry.task, /"convey"/);

  const oneAntonym = P.fromDictionary(cand, dictEntry("convey", { synonyms: ["a-b", "relay", "express", "impart"], antonyms: ["hide"] }));
  assert.deepEqual(oneAntonym.antonyms, ["None common"]);
  assert.equal(P.fromDictionary(cand, dictEntry("convey", { synonyms: ["relay", "express"] })), null);
  assert.equal(P.fromDictionary(cand, { title: "No Definitions Found" }), null);
  assert.equal(P.fromDictionary(cand, null), null);
  assert.equal(P.fromDictionary(cand, dictEntry("convey", { def: "x".repeat(200) })), null);
});

function fakeNetwork(routes) {
  const calls = [];
  const fetchJson = async (url) => {
    calls.push(url);
    const hit = Object.entries(routes).find(([k]) => url.endsWith(k));
    const value = hit ? hit[1] : routes["*"];
    if (value instanceof Error) throw value;
    if (value === undefined) throw Object.assign(new Error("HTTP 404"), { status: 404 });
    return typeof value === "function" ? value(url) : value;
  };
  return { fetchJson, calls };
}

const nearlyEmpty = () => BANK.slice(0, BANK.length - 20).map((w, i) => ({ date: W.addDays("2025-01-01", i), wordId: w.id, status: "new" }));

test("remote pack: imports only new, valid words from a newer version", async () => {
  const pack = { version: 2, words: [packWord("sync-up"), packWord("sync-up"), packWord("explain"), packWord("broken", { synonyms: [] }), packWord("heads-up", { category: "conversation" })] };
  const net = fakeNetwork({ "word-pack.json": pack });
  const res = await P.runImport({ fetchJson: net.fetchJson, bank: BANK, candidates: CANDIDATES, version: 1 });
  assert.equal(res.ok, true);
  assert.equal(res.source, "pack");
  assert.equal(res.version, 2);
  assert.deepEqual(res.words.map((w) => w.id), ["sync-up", "heads-up"]);
  assert.equal(net.calls.length, 1);

  const again = fakeNetwork({ "word-pack.json": pack, "*": undefined });
  const same = await P.runImport({ fetchJson: again.fetchJson, bank: BANK, candidates: CANDIDATES.slice(0, 3), version: 2 });
  assert.equal(same.version, 2);
  assert.equal(same.words.length, 0);
  assert.equal(again.calls.length, 4, "an old pack version falls back to the dictionary");
});

test("bad or duplicate packs never throw or touch history", async () => {
  const history = nearlyEmpty();
  const snapshot = JSON.stringify(history);
  for (const pack of [null, "nope", { version: "9", words: [] }, { version: 5, words: "x" }, { version: 5, words: [{ id: 1 }, null, BANK[0]] }]) {
    const net = fakeNetwork({ "word-pack.json": pack, "*": dictEntry("x", { synonyms: ["a"] }) });
    const res = await P.syncWords({ sync: {}, bank: BANK, history, candidates: CANDIDATES, online: true, fetchJson: net.fetchJson, now: Date.parse("2026-12-11T06:00:00Z") });
    assert.equal(res.ran, true);
    assert.equal(res.words.length, 0);
  }
  const res = await P.syncWords({ sync: {}, bank: BANK, history, candidates: CANDIDATES, online: true, fetchJson: fakeNetwork({ "word-pack.json": new SyntaxError("bad json"), "*": new TypeError("offline") }).fetchJson, now: Date.parse("2026-12-11T06:00:00Z") });
  assert.equal(res.reason, "failed");
  assert.equal(JSON.stringify(history), snapshot);
});

test("nearly empty bank: imports once when online, skips offline, runs on the 'online' event", async () => {
  const history = nearlyEmpty();
  const now = Date.parse("2026-12-11T06:00:00Z");
  const net = fakeNetwork({ "word-pack.json": { version: 3, words: [packWord("stand-up-ready"), packWord("pair-up", { category: "interview" })] } });

  const offline = await P.syncWords({ sync: {}, bank: BANK, history, candidates: CANDIDATES, online: false, fetchJson: net.fetchJson, now });
  assert.equal(offline.reason, "offline");
  assert.equal(offline.sync.waitingOnline, true);
  assert.equal(net.calls.length, 0);

  const online = await P.syncWords({ sync: offline.sync, bank: BANK, history, candidates: CANDIDATES, online: true, trigger: "online", fetchJson: net.fetchJson, now });
  assert.equal(online.ran, true);
  assert.equal(online.words.length, 2);
  assert.equal(online.sync.checkedOn, "2026-12-11");
  assert.equal(online.sync.version, 3);
  assert.equal(net.calls.length, 1);

  const bank = W.combineBank(BANK, online.words);
  const sameDay = await P.syncWords({ sync: online.sync, bank, history, candidates: CANDIDATES, online: true, fetchJson: net.fetchJson, now: now + 3600e3 });
  assert.equal(sameDay.reason, "checked-today");
  assert.equal(net.calls.length, 1);

  const plenty = await P.syncWords({ sync: {}, bank: BANK, history: [], candidates: CANDIDATES, online: true, fetchJson: net.fetchJson, now });
  assert.equal(plenty.reason, "enough-words");
  assert.equal(net.calls.length, 1);
});

test("failed imports back off 1h, 6h, then 24h", async () => {
  const history = nearlyEmpty();
  const down = fakeNetwork({ "*": new TypeError("Failed to fetch") });
  let now = Date.parse("2026-12-11T06:00:00Z");
  let sync = {};
  const gaps = [];
  for (let i = 0; i < 4; i++) {
    const res = await P.syncWords({ sync, bank: BANK, history, candidates: CANDIDATES, online: true, fetchJson: down.fetchJson, now });
    assert.equal(res.reason, "failed");
    gaps.push((res.sync.retryAt - now) / 3600e3);
    const early = await P.syncWords({ sync: res.sync, bank: BANK, history, candidates: CANDIDATES, online: true, fetchJson: down.fetchJson, now: now + 60e3 });
    assert.equal(early.reason, "backoff");
    sync = res.sync;
    now = res.sync.retryAt;
  }
  assert.deepEqual(gaps, [1, 6, 24, 24]);

  const waiting = { ...sync, waitingOnline: true };
  const net = fakeNetwork({ "word-pack.json": { version: 1, words: [packWord("recovered")] } });
  const back = await P.syncWords({ sync: waiting, bank: BANK, history, candidates: CANDIDATES, online: true, trigger: "online", fetchJson: net.fetchJson, now: now + 60e3 });
  assert.equal(back.ran, true);
  assert.equal(back.sync.failures, 0);
});

test("offline with an exhausted bank keeps working by starting a new cycle", () => {
  const history = BANK.map((w, i) => ({ date: W.addDays("2025-01-01", i), wordId: w.id, status: "new" }));
  const pick = W.pickWord({ date: "2026-12-14", seed: SEED, installDate: "2025-01-01", history, bank: BANK });
  assert.ok(pick && !pick.repeat);
  assert.equal(BANK.find((w) => w.id === pick.wordId).category, "presentation");
});
