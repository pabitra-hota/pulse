/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
(function (root) {
  "use strict";

  const W = typeof module !== "undefined" && module.exports ? require("./wotd.js") : root.PulseWords;

  const WORD_PACK_URL = "https://raw.githubusercontent.com/pabitra-hota/pulse-words/main/word-pack.json";
  const DICTIONARY_URL = "https://api.dictionaryapi.dev/api/v2/entries/en/";
  const RETRY_MS = [3600e3, 6 * 3600e3, 24 * 3600e3];
  const MAX_LOOKUPS = 40;

  const TEMPLATES = {
    conversation: {
      conversation: (w, g) => `Me to my roommate: "I picked up the word '${w}' today. It basically means ${g}."`,
      presentation: (w, g) => `In a class discussion: "Let me use the word '${w}' here, which means ${g}."`,
      task: (w) => `Use "${w}" once today in a normal chat with a friend or classmate.`,
    },
    presentation: {
      conversation: (w, g) => `Before the seminar I told my friend, "I want to use '${w}' in my talk. It means ${g}."`,
      presentation: (w, g) => `During my slides: "A good word for this part is '${w}', meaning ${g}."`,
      task: (w) => `Use "${w}" once while you rehearse your next class presentation.`,
    },
    "tech-communication": {
      conversation: (w, g) => `In our team chat: "Quick note, by '${w}' I mean ${g}."`,
      presentation: (w, g) => `In the code walkthrough: "One word that helps here is '${w}', which means ${g}."`,
      task: (w) => `Use "${w}" once when you explain a bug or feature to a teammate.`,
    },
    interview: {
      conversation: (w, g) => `Practising with a friend: "I want to use '${w}' in my interview. It means ${g}."`,
      presentation: (w, g) => `In a mock interview: "A word I would use for my last project is '${w}', meaning ${g}."`,
      task: (w) => `Use "${w}" once in a practice answer about one of your projects.`,
    },
    workplace: {
      conversation: (w, g) => `Asking my senior: "Is '${w}' the right word here? I mean ${g}."`,
      presentation: (w, g) => `In a standup: "The key word for my update today is '${w}', which means ${g}."`,
      task: (w) => `Use "${w}" once in an email or message to a teacher, mentor, or teammate.`,
    },
    "soft-skills": {
      conversation: (w, g) => `Talking in the hostel: "I read about '${w}' today. It means ${g}, and I want to work on it."`,
      presentation: (w, g) => `In a team retro: "One word I want us to keep in mind is '${w}', which means ${g}."`,
      task: (w) => `Notice one moment today where "${w}" describes what you did, and say it out loud.`,
    },
  };

  const unique = (list) => [...new Set(list)];
  const plainTerm = (s) => typeof s === "string" && /^[a-z][a-z -]{1,24}$/i.test(s);

  function toSentence(def) {
    const s = String(def || "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    const body = s[0].toUpperCase() + s.slice(1);
    return /[.!?]$/.test(body) ? body : `${body}.`;
  }

  function gloss(meaning) {
    const s = meaning.replace(/[.!?]+$/, "");
    return s[0].toLowerCase() + s.slice(1);
  }

  function fromDictionary(candidate, data) {
    const meanings = (Array.isArray(data) ? data : []).flatMap((e) => (Array.isArray(e?.meanings) ? e.meanings : []));
    if (!meanings.length) return null;
    const pos = meanings.some((m) => m.partOfSpeech === candidate.pos) ? candidate.pos : meanings[0].partOfSpeech;
    if (typeof pos !== "string" || !pos) return null;
    const same = meanings.filter((m) => m.partOfSpeech === pos);
    const defs = same.flatMap((m) => m.definitions || []).map((d) => d?.definition).filter((d) => typeof d === "string" && d.length >= 8);
    const meaning = toSentence(defs.find((d) => d.length <= 140));
    if (!meaning) return null;

    const word = candidate.word.toLowerCase();
    const collect = (key) =>
      unique([...same.flatMap((m) => m[key] || []), ...same.flatMap((m) => (m.definitions || []).flatMap((d) => d?.[key] || []))].filter(plainTerm).map((s) => s.toLowerCase())).filter((s) => s !== word);
    const synonyms = collect("synonyms").slice(0, 3);
    if (synonyms.length < 3) return null;
    const ants = collect("antonyms");
    const antonyms = ants.length >= 2 ? ants.slice(0, 2) : [W.NONE];

    const t = TEMPLATES[candidate.category];
    const g = gloss(meaning);
    const entry = {
      id: word.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
      word: candidate.word,
      pos,
      pronunciation: candidate.pronunciation,
      meaning,
      synonyms,
      antonyms,
      examples: { conversation: t.conversation(candidate.word, g), presentation: t.presentation(candidate.word, g) },
      task: t.task(candidate.word),
      category: candidate.category,
      level: candidate.level,
    };
    return W.validWord(entry) ? entry : null;
  }

  function lookupOrder(candidates, bank, history, tried) {
    const have = new Set(bank.map((w) => w.word.toLowerCase()));
    const skip = new Set(tried);
    const unseen = W.unseenCounts(history, bank).byCategory;
    const groups = W.CATEGORIES.map((c) => candidates.filter((x) => x.category === c && !have.has(x.word.toLowerCase()) && !skip.has(x.word)).sort((a, b) => a.level - b.level))
      .map((list, i) => ({ list, need: unseen[W.CATEGORIES[i]] }))
      .sort((a, b) => a.need - b.need);
    const out = [];
    for (let i = 0; groups.some((g) => i < g.list.length); i++) for (const g of groups) if (i < g.list.length) out.push(g.list[i]);
    return out;
  }

  async function runImport({ fetchJson, bank, history = [], candidates = [], version = 0, tried = [], packUrl = WORD_PACK_URL, maxLookups = MAX_LOOKUPS }) {
    const result = { words: [], version, tried: [...tried], source: null, ok: false };

    try {
      const pack = await fetchJson(packUrl);
      result.ok = true;
      if (pack && Number.isInteger(pack.version) && pack.version > version && Array.isArray(pack.words)) {
        result.version = pack.version;
        result.words = W.mergeWords(bank, pack.words).added;
        if (result.words.length) result.source = "pack";
      }
    } catch {}
    if (result.words.length) return result;

    for (const c of lookupOrder(candidates, bank, history, tried).slice(0, maxLookups)) {
      let data;
      try {
        data = await fetchJson(DICTIONARY_URL + encodeURIComponent(c.word));
      } catch (e) {
        if (e?.status === 404) {
          result.ok = true;
          result.tried.push(c.word);
          continue;
        }
        break;
      }
      result.ok = true;
      result.tried.push(c.word);
      const entry = fromDictionary(c, data);
      if (entry) result.words.push(...W.mergeWords([...bank, ...result.words], [entry]).added);
    }
    if (result.words.length && !result.source) result.source = "dictionary";
    return result;
  }

  async function syncWords({ sync = {}, bank, history = [], candidates = [], online, now = Date.now(), trigger = "check", fetchJson, packUrl }) {
    const date = W.localDate(new Date(now));
    const skip = (reason, next = sync) => ({ ran: false, reason, sync: next, words: [] });
    if (sync.checkedOn === date) return skip("checked-today");
    if (!W.bankIsLow(history, bank)) return skip("enough-words");
    if (!online) return skip("offline", { ...sync, waitingOnline: true });
    if (sync.retryAt && now < sync.retryAt && !(trigger === "online" && sync.waitingOnline)) return skip("backoff");

    const res = await runImport({ fetchJson, bank, history, candidates, version: sync.version || 0, tried: sync.tried || [], packUrl });
    if (res.ok) {
      return {
        ran: true,
        reason: res.source || "nothing-new",
        words: res.words,
        sync: { version: res.version, tried: res.tried, checkedOn: date, failures: 0, retryAt: null, waitingOnline: false, lastRunAt: now, lastAdded: res.words.length },
      };
    }
    const failures = (sync.failures || 0) + 1;
    return {
      ran: true,
      reason: "failed",
      words: [],
      sync: { ...sync, tried: res.tried, failures, retryAt: now + RETRY_MS[Math.min(failures, RETRY_MS.length) - 1], waitingOnline: false, lastRunAt: now },
    };
  }

  async function fetchJson(url) {
    const res = await fetch(url, { cache: "no-cache", credentials: "omit" });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res.json();
  }

  const api = { WORD_PACK_URL, DICTIONARY_URL, RETRY_MS, TEMPLATES, fromDictionary, runImport, syncWords, fetchJson };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseWordPack = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
