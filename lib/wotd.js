/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
(function (root) {
  "use strict";

  const CATEGORIES = ["conversation", "presentation", "tech-communication", "interview", "workplace", "soft-skills"];
  const CATEGORY_NAMES = {
    conversation: "Conversation",
    presentation: "Presentation",
    "tech-communication": "Tech talk",
    interview: "Interview",
    workplace: "Workplace",
    "soft-skills": "Soft skills",
  };
  const NONE = "None common";
  const DAY_MS = 864e5;
  const REVIEW_AFTER_DAYS = 7;
  const LOW_PER_CATEGORY = 5;
  const LOW_TOTAL = 30;
  const HIDDEN_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/;

  function localDate(d = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function dayNumber(date) {
    const [y, m, d] = String(date).split("-").map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
  }

  function addDays(date, n) {
    return new Date((dayNumber(date) + n) * DAY_MS).toISOString().slice(0, 10);
  }

  const weekday = (date) => new Date(dayNumber(date) * DAY_MS).getUTCDay();

  function nextMidnight(now = new Date()) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  }

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function random(seed) {
    let a = hash(String(seed));
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(list, seed) {
    const out = list.slice();
    const rand = random(seed);
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  function newSeed() {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function weekIndex(installDate, date) {
    return Math.max(0, Math.floor((dayNumber(date) - dayNumber(installDate)) / 7));
  }

  function maxLevel(installDate, date) {
    const w = weekIndex(installDate, date);
    return w < 4 ? 1 : w < 12 ? 2 : 3;
  }

  function anyCategory(date, seed) {
    return CATEGORIES[hash(`${seed}|${date}|any`) % CATEGORIES.length];
  }

  function themeFor(date, seed) {
    switch (weekday(date)) {
      case 1:
        return "presentation";
      case 2:
        return "conversation";
      case 3:
        return "tech-communication";
      case 4:
        return "interview";
      case 5:
        return Math.floor((dayNumber(date) + 3) / 7) % 2 ? "soft-skills" : "workplace";
      case 6:
        return "review";
      default:
        return anyCategory(date, seed);
    }
  }

  function showCounts(history) {
    const counts = new Map();
    for (const h of history) if (!h.repeat) counts.set(h.wordId, (counts.get(h.wordId) || 0) + 1);
    return counts;
  }

  function latestByWord(history) {
    const latest = new Map();
    for (const h of history) latest.set(h.wordId, h);
    return latest;
  }

  function dueForReview(date, history, ids) {
    const today = dayNumber(date);
    const markedOn = (h) => dayNumber(h.markedOn || h.date);
    const due = [...latestByWord(history).values()].filter((h) => h.status === "review" && ids.has(h.wordId) && today - markedOn(h) >= REVIEW_AFTER_DAYS);
    due.sort((a, b) => markedOn(a) - markedOn(b) || (a.wordId < b.wordId ? -1 : 1));
    return due[0]?.wordId || null;
  }

  function pickInCategory({ date, seed, installDate, bank, counts, category }) {
    const pool = bank.filter((w) => w.category === category);
    if (!pool.length) return null;
    const round = Math.min(...pool.map((w) => counts.get(w.id) || 0));
    const fresh = pool.filter((w) => (counts.get(w.id) || 0) === round);
    const cap = maxLevel(installDate, date);
    const fits = fresh.filter((w) => w.level <= cap);
    const relaxed = fits.length ? fits : fresh.filter((w) => w.level <= cap + 1);
    const choices = (relaxed.length ? relaxed : fresh).map((w) => w.id).sort();
    return shuffle(choices, `${seed}|${date}|${category}`)[0];
  }

  function pickWord({ date, seed, installDate, history = [], bank }) {
    const ids = new Set(bank.map((w) => w.id));
    const already = history.find((h) => h.date === date && ids.has(h.wordId));
    if (already) return { wordId: already.wordId, theme: already.theme || null, repeat: !!already.repeat };

    const theme = themeFor(date, seed);
    if (theme === "review") {
      const wordId = dueForReview(date, history, ids);
      if (wordId) return { wordId, theme: "review", repeat: true };
    }

    const counts = showCounts(history);
    const first = CATEGORIES.includes(theme) ? theme : anyCategory(date, seed);
    for (const category of [first, ...CATEGORIES.filter((c) => c !== first)]) {
      const wordId = pickInCategory({ date, seed, installDate: installDate || date, bank, counts, category });
      if (wordId) return { wordId, theme: category, repeat: false };
    }
    return null;
  }

  function recordPick(history, date, pick) {
    if (history.some((h) => h.date === date)) return history;
    const entry = { date, wordId: pick.wordId, status: "new", theme: pick.theme };
    if (pick.repeat) entry.repeat = true;
    return [...history, entry];
  }

  function markWord(history, date, wordId, status) {
    return history.map((h) => {
      if (h.date !== date || h.wordId !== wordId) return h;
      const next = { ...h, status };
      if (status === "review") next.markedOn = date;
      else delete next.markedOn;
      return next;
    });
  }

  function unseenCounts(history, bank) {
    const counts = showCounts(history);
    const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
    let total = 0;
    for (const w of bank) {
      if (counts.get(w.id)) continue;
      byCategory[w.category]++;
      total++;
    }
    return { byCategory, total };
  }

  function bankIsLow(history, bank) {
    const u = unseenCounts(history, bank);
    return u.total < LOW_TOTAL || CATEGORIES.some((c) => u.byCategory[c] < LOW_PER_CATEGORY);
  }

  function text(s, max) {
    return typeof s === "string" && s.trim().length > 0 && s.length <= max && !HIDDEN_CHARS.test(s);
  }

  function validWord(w) {
    if (!w || typeof w !== "object") return false;
    const ants = w.antonyms;
    const antonymsOk = Array.isArray(ants) && ((ants.length === 2 && ants.every((a) => text(a, 40) && a !== NONE)) || (ants.length === 1 && ants[0] === NONE));
    return (
      text(w.id, 60) && /^[a-z][a-z0-9-]*$/.test(w.id) &&
      text(w.word, 60) && text(w.pos, 30) && text(w.pronunciation, 80) && text(w.meaning, 300) &&
      Array.isArray(w.synonyms) && w.synonyms.length === 3 && w.synonyms.every((s) => text(s, 40)) &&
      antonymsOk &&
      !!w.examples && text(w.examples.conversation, 400) && text(w.examples.presentation, 400) &&
      text(w.task, 300) &&
      CATEGORIES.includes(w.category) &&
      [1, 2, 3].includes(w.level)
    );
  }

  function cleanWord(w) {
    return {
      id: w.id,
      word: w.word.trim(),
      pos: w.pos.trim(),
      pronunciation: w.pronunciation.trim(),
      meaning: w.meaning.trim(),
      synonyms: w.synonyms.map((s) => s.trim()),
      antonyms: w.antonyms.map((s) => s.trim()),
      examples: { conversation: w.examples.conversation.trim(), presentation: w.examples.presentation.trim() },
      task: w.task.trim(),
      category: w.category,
      level: w.level,
    };
  }

  function mergeWords(bank, incoming) {
    const ids = new Set(bank.map((w) => w.id));
    const words = new Set(bank.map((w) => w.word.toLowerCase()));
    const added = [];
    let rejected = 0;
    for (const w of Array.isArray(incoming) ? incoming : []) {
      if (!validWord(w) || ids.has(w.id) || words.has(w.word.trim().toLowerCase())) {
        rejected++;
        continue;
      }
      ids.add(w.id);
      words.add(w.word.trim().toLowerCase());
      added.push(cleanWord(w));
    }
    return { added, rejected };
  }

  function combineBank(bundled, imported) {
    return [...bundled, ...mergeWords(bundled, imported).added];
  }

  const api = {
    CATEGORIES,
    CATEGORY_NAMES,
    NONE,
    REVIEW_AFTER_DAYS,
    localDate,
    dayNumber,
    addDays,
    weekday,
    nextMidnight,
    shuffle,
    newSeed,
    weekIndex,
    maxLevel,
    themeFor,
    pickWord,
    recordPick,
    markWord,
    unseenCounts,
    bankIsLow,
    validWord,
    mergeWords,
    combineBank,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseWords = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
