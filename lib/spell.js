/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
/*
 * Pulse — offline spelling engine for Safari-style auto-correct.
 * Pure logic, no DOM. A frequency-ranked word list plus a common-misspellings map.
 * Candidates are Damerau edits (distance 1, then 2 within a time budget), scored by
 * word frequency + edit cost, where neighbouring keys, swapped and doubled letters are cheap.
 * A confidence threshold leaves unsure words alone: a wrong "fix" is worse than none.
 */
(function (root) {
  "use strict";

  const ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  const KEYPOS = {};
  ROWS.forEach((r, y) => [...r].forEach((c, x) => (KEYPOS[c] = [x + y * 0.5, y])));
  /** Distance between two keys on a QWERTY keyboard, in key widths. */
  const KEYDIST = (() => {
    const d = {};
    for (const a in KEYPOS) {
      d[a] = {};
      for (const b in KEYPOS) d[a][b] = Math.hypot(KEYPOS[a][0] - KEYPOS[b][0], KEYPOS[a][1] - KEYPOS[b][1]);
    }
    return d;
  })();
  const ADJ = {};
  for (const a in KEYDIST) ADJ[a] = new Set(Object.keys(KEYDIST[a]).filter((b) => b !== a && KEYDIST[a][b] <= 1.27));
  // Letters people swap by sound rather than by finger (c/k/s, i/y, …).
  const SOUND = new Set("ck kc cs sc sz zs ks sk iy yi fv vf gj jg dt td bp pb mn nm".match(/../g));
  const LETTERS = "abcdefghijklmnopqrstuvwxyz";
  const VOWELS = new Set("aeiouy");

  // Repeats people type on purpose ("I had had enough", "that that", "bye bye").
  const ALLOWED_DOUBLES = new Set(
    "had that is do no so very really bye ha haha hah yeah yes now go well blah bla tsk knock quite many more far long too oh ah hey please there out ok okay come run hurry".split(" ")
  );

  // Error-model parameters. The block between the markers is written by tools/train-spell.mjs, which fits it
  // on synthetic keyboard typos, real human misspellings and correctly spelled words (as negatives).
  const DEFAULTS = {
    // trained:start
    transpose: 0.09, // swapped letters: "teh"
    adjacent: 0.547, // neighbouring key: "wprk"
    subK: 1, // extra cost per key-width for a wrong key further away
    replaceMax: 1.2, // cap for any wrong letter
    vowel: 0.75, // vowel for vowel: "seperate"
    sound: 0.288, // sound-alike letters: c/k/s, i/y
    double: 0.115, // doubled / undoubled letter: "comming", "ocur"
    missed: 0.3, // missed a letter
    extraNear: 0.625, // extra key next to a neighbouring letter (fat finger)
    extraFar: 1.88, // extra key nowhere near: rarer than a missed one ("promt" is "prompt", not "prom")
    first: 0.375, // extra cost for changing the first letter (people rarely get it wrong)…
    firstAdj: 0.192, // …but less when the first key is a neighbour of the right one ("yhe" → the)
    d2: 0.5, // extra cost for a second edit
    split: 0.5, // a missed space between two common words
    weight: 3, // edit cost vs. frequency
    maxBase: 16.9, // confidence threshold for a 4-letter word…
    maxPerLetter: 0.24, // …relaxed per extra letter (one slip in a long word is almost surely a typo)
    realFloor: 25000, // a known word this common is never treated as a typo
    realCand: 1440, // a real-word fix must go to a word at least this common
    realMargin: 4.8, // how much more likely the fix must be, after the edit cost (log scale)
    shuffle: 0.8, // scrambled letters: "porpmt", "pomrpt" → prompt (same letters, wrong order)…
    shufflePos: 0.25, // …plus this for every letter out of place
    shuffleMiss: 0.6, // …plus this when a letter is also missing or extra ("pormt" → prompt)
    // trained:end
    budgetMs: 8,
  };

  const WORD_RE = /^[A-Za-z]+(?:'[A-Za-z]+)?$/;
  const SPLIT_RANK = 2500; // both halves of a run-together word must be this common
  const SPLIT_FUNCTION_RANK = 150; // …and one of them among the most common words
  const SPLIT_PREFIX = new Set("re un im non pre sub over under out there here per mis self co de dis".split(" "));
  const SPLIT_SUFFIX = new Set("less like ness ful ment ship wise ward able ly hood".split(" "));
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  function matchCase(original, fixed) {
    if (!fixed) return fixed;
    if (original[0] !== original[0].toLowerCase()) return fixed[0].toUpperCase() + fixed.slice(1);
    return fixed;
  }

  const HOT_RANKS = 60000; // the most common words also live in a Map, for the fast distance-2 search

  /**
   * Packed, sorted lexicon: the whole dictionary stays one string; per word only an offset, a length
   * and a rank (−1 = known but never suggested). Lookups are allocation-free binary searches,
   * so ~330k words cost a few MB per tab instead of tens.
   * Format: one word per line, sorted by UTF-16 code unit, "word\t<rank base36>" or just "word".
   */
  function packLexicon(text) {
    let n = 0;
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
    if (text.length && text.charCodeAt(text.length - 1) !== 10) n++;
    const st = new Uint32Array(n), ln = new Uint8Array(n), rk = new Int32Array(n), pr = new Uint8Array(n);
    let k = 0, i = 0;
    while (i < text.length && k < n) {
      let j = text.indexOf("\n", i);
      if (j < 0) j = text.length;
      if (j > i) {
        const prot = text.charCodeAt(j - 1) === 33; // "!" = protected word
        const lineEnd = prot ? j - 1 : j;
        const tab = text.indexOf("\t", i);
        const end = tab >= 0 && tab < lineEnd ? tab : lineEnd;
        st[k] = i;
        ln[k] = Math.min(255, end - i);
        rk[k] = end < lineEnd ? parseInt(text.slice(end + 1, lineEnd), 36) : -1;
        pr[k] = prot ? 1 : 0;
        k++;
      }
      i = j + 1;
    }
    const size = k;
    function find(w) {
      let lo = 0, hi = size - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1, s0 = st[mid], L = ln[mid], m = Math.min(L, w.length);
        let c = 0;
        for (let x = 0; x < m && !c; x++) c = w.charCodeAt(x) - text.charCodeAt(s0 + x);
        if (!c) c = w.length - L;
        if (!c) return mid;
        if (c < 0) hi = mid - 1;
        else lo = mid + 1;
      }
      return -1;
    }
    return {
      size,
      has: (w) => find(w) >= 0,
      isProtected: (w) => {
        const i = find(w);
        return i >= 0 && pr[i] === 1;
      },
      rank: (w) => {
        const i = find(w);
        return i >= 0 && rk[i] >= 0 ? rk[i] : undefined;
      },
      eachRanked(limit, cb) {
        for (let i = 0; i < size; i++) if (rk[i] >= 0 && rk[i] < limit) cb(text.substr(st[i], ln[i]), rk[i]);
      },
    };
  }

  /** The same interface over plain arrays (ranked words, then known-only words). */
  function arrayLexicon(words, valid) {
    const rank = new Map();
    for (const w of words || []) if (w && !rank.has(w)) rank.set(w, rank.size);
    const v = new Set(valid || []);
    return {
      size: rank.size + v.size,
      has: (w) => rank.has(w) || v.has(w),
      isProtected: () => false,
      rank: (w) => rank.get(w),
      eachRanked(limit, cb) {
        for (const [w, r] of rank) if (r < limit) cb(w, r);
      },
    };
  }

  /**
   * dict: a lexicon from parseDict(), or (older style) an array of words ranked by frequency + opts.valid.
   * opts.typos: { misspelling: correction }. opts.extra: more suggestable words. opts.params: tuning.
   */
  function createSpeller(dict, opts = {}) {
    const P = { ...DEFAULTS, ...(opts.params || {}) };
    const lex = dict && typeof dict.has === "function" ? dict : arrayLexicon(dict, opts.valid);
    const hot = new Map();
    lex.eachRanked(HOT_RANKS, (w, r) => hot.set(w, r));
    const extra = new Map();
    for (const w of opts.extra || []) {
      const l = String(w).toLowerCase();
      if (l && lex.rank(l) === undefined) extra.set(l, HOT_RANKS + extra.size);
    }
    const rk = (w) => {
      const h = hot.get(w);
      if (h !== undefined) return h;
      const r = lex.rank(w);
      return r !== undefined ? r : extra.get(w);
    };
    // a Map-like view so the rest of the engine reads naturally
    const rank = { has: (w) => rk(w) !== undefined, get: rk };
    const typos = opts.typos || {};
    const learned = new Set();

    const known = (w) => hot.has(w) || lex.has(w) || extra.has(w) || learned.has(w);
    const freq = (w) => Math.log(10 + rk(w));

    /** Typed key `a` where `b` was meant. */
    function subCost(a, b) {
      const d = KEYDIST[a] ? KEYDIST[a][b] : 9;
      let c = d <= 1.27 ? P.adjacent : Math.min(P.replaceMax, P.adjacent + P.subK * (d - 1));
      if (VOWELS.has(a) && VOWELS.has(b)) c = Math.min(c, P.vowel);
      if (SOUND.has(a + b)) c = Math.min(c, P.sound);
      return c;
    }
    /** Typed an extra key `ch` between `before` and `after`. */
    function extraCost(ch, before, after) {
      if (ch === before || ch === after) return P.double;
      if ((before && ADJ[ch] && ADJ[ch].has(before)) || (after && ADJ[ch] && ADJ[ch].has(after))) return P.extraNear;
      return P.extraFar;
    }

    /** Single edits of w; with onlyKnown, only those that are suggestable words. Keeps the cheapest cost. */
    function edits1(w, out, base, onlyKnown, hotOnly) {
      const add = (c, cost, swap, firstPen) => {
        if (onlyKnown && !(hotOnly ? hot.has(c) : rank.has(c))) return;
        if (c[0] !== w[0] && !swap) cost += firstPen === undefined ? P.first : firstPen;
        const prev = out.get(c);
        if (prev === undefined || base + cost < prev) out.set(c, base + cost);
      };
      const n = w.length;
      for (let i = 0; i <= n; i++) {
        const L = w.slice(0, i), R = w.slice(i);
        const before = L[L.length - 1];
        if (R) {
          const ch = R[0];
          add(L + R.slice(1), extraCost(ch, before, R[1])); // typed an extra key
          if (R.length > 1 && ch !== R[1]) add(L + R[1] + ch + R.slice(2), P.transpose, true); // swapped
          for (const c of LETTERS) if (c !== ch) add(L + c + R.slice(1), subCost(ch, c), false, i === 0 && ADJ[ch] && ADJ[ch].has(c) ? P.firstAdj : undefined); // wrong key
        }
        for (const c of LETTERS) add(L + c + R, c === before || c === R[0] ? P.double : P.missed); // missed a key
      }
      return out;
    }

    function best(cands) {
      let top = null, topScore = Infinity;
      for (const [c, cost] of cands) {
        const s = cost * P.weight + freq(c);
        if (s < topScore || (s === topScore && c < top)) (top = c), (topScore = s);
      }
      return top ? { word: top, score: topScore, cost: cands.get(top) } : null;
    }

    /**
     * Scrambled letters: "porpmt", "tpmorp" → prompt. Common words are indexed by their letters in sorted
     * order, so a scrambled word (or one with a letter also missing or extra) is found with a few lookups.
     */
    let anagrams = null;
    const sortLetters = (w) => w.split("").sort().join("");
    function anagramIndex() {
      if (anagrams) return anagrams;
      anagrams = new Map();
      for (const [w] of hot) {
        if (w.length < 4 || w.length > 14 || !/^[a-z]+$/.test(w)) continue;
        const k = sortLetters(w), a = anagrams.get(k);
        if (a === undefined) anagrams.set(k, w);
        else if (typeof a === "string") anagrams.set(k, [a, w]);
        else if (a.length < 8) a.push(w);
      }
      return anagrams;
    }
    function scramble(lower) {
      const n = lower.length;
      if (n < 4 || n > 14 || !/^[a-z]+$/.test(lower)) return null;
      const idx = anagramIndex();
      const k = sortLetters(lower);
      let top = null, topScore = Infinity, topCost = 0;
      const consider = (key, extraCost) => {
        const hit = idx.get(key);
        if (hit === undefined) return;
        for (const c of typeof hit === "string" ? [hit] : hit) {
          if (c === lower) continue;
          let out = 0;
          for (let i = 0, m = Math.min(n, c.length); i < m; i++) if (lower[i] !== c[i]) out++;
          const cost = P.shuffle + P.shufflePos * out + extraCost + (c[0] !== lower[0] ? P.first : 0);
          const sc = cost * P.weight + freq(c);
          if (sc < topScore) (top = c), (topScore = sc), (topCost = cost);
        }
      };
      consider(k, 0);
      for (let i = 0; i < n; i++) if (k[i] !== k[i - 1]) consider(k.slice(0, i) + k.slice(i + 1), P.shuffleMiss); // an extra letter
      for (const c of LETTERS) {
        let i = 0;
        while (i < n && k[i] < c) i++;
        consider(k.slice(0, i) + c + k.slice(i), P.shuffleMiss); // a missed letter
      }
      return top ? { word: top, score: topScore, cost: topCost } : null;
    }

    /** A missed space: "inthe" → "in the". Both halves must be common words. */
    function split(lower) {
      const n = lower.length;
      if (n < 4 || n > 20) return null;
      let top = null, topScore = Infinity;
      for (let i = 1; i < n; i++) {
        const a = lower.slice(0, i), b = lower.slice(i);
        if ((a.length < 2 && a !== "a" && a !== "i") || (b.length < 2 && b !== "a")) continue;
        if (SPLIT_PREFIX.has(a) || SPLIT_SUFFIX.has(b)) continue; // "rejudge", "musicless" are words, not typos
        const ra = rank.get(a), rb = rank.get(b);
        if (ra === undefined || rb === undefined || ra > SPLIT_RANK || rb > SPLIT_RANK) continue;
        if (Math.min(ra, rb) > SPLIT_FUNCTION_RANK) continue; // one half must be a function word (the, you, is…)
        const sc = P.split * P.weight + freq(a) + freq(b);
        if (sc < topScore) (top = `${a === "i" ? "I" : a} ${b}`), (topScore = sc);
      }
      return top ? { word: top, score: topScore } : null;
    }

    function suggest(lower) {
      const n = lower.length;
      const d1 = edits1(lower, new Map(), 0, true);
      if (d1.size) {
        const b = best(d1);
        if (n >= 4) {
          const sp = split(lower);
          if (sp && sp.score < b.score) return sp.word;
          const sh = scramble(lower);
          if (sh && sh.score < b.score) return sh.score <= maxScore(n) ? sh.word : null;
        }
        if (n <= 2) return b.cost <= P.transpose && rank.get(b.word) < 3000 ? b.word : null;
        if (n === 3) return b.cost <= P.adjacent + 0.01 && rank.get(b.word) < 5000 ? b.word : null;
        return b.score <= maxScore(n) ? b.word : null;
      }
      const sp = split(lower);
      if (sp && sp.score <= maxScore(n)) return sp.word;
      const sh = scramble(lower);
      if (n < 5 || n > 14) return sh && sh.score <= maxScore(n) ? sh.word : null;
      // distance 2: expand single edits (cheapest first) once more, within a time budget
      const first = [...edits1(lower, new Map(), 0, false)].sort((a, b) => a[1] - b[1]);
      const d2 = new Map();
      const deadline = now() + P.budgetMs;
      for (let i = 0; i < first.length; i++) {
        edits1(first[i][0], d2, first[i][1] + P.d2, true, true);
        if ((i & 7) === 7 && now() > deadline) break;
      }
      let b = best(d2);
      if (b && b.word.length < 3) b = null;
      if (sh && (!b || sh.score < b.score)) b = sh;
      return b && b.score <= maxScore(n) ? b.word : null;
    }

    function maxScore(n) {
      return P.maxBase + P.maxPerLetter * Math.max(0, n - 4);
    }

    /**
     * Real-word errors: the typed word exists but is rare, and a far more common word is one cheap slip
     * away ("tha" → the, "juts" → just). Bayes rule: fix only when P(fix) × P(slip) clearly beats P(word).
     */
    function realWord(lower) {
      const n = lower.length;
      if (n < 3 || n > 12 || lex.isProtected(lower) || extra.has(lower)) return null;
      const r = rk(lower);
      const rw = r === undefined ? 400000 : r;
      if (rw < P.realFloor) return null;
      const d1 = edits1(lower, new Map(), 0, true, true);
      let top = null, topScore = Infinity;
      for (const [c, cost] of d1) {
        const rc = hot.get(c);
        if (rc === undefined || rc > P.realCand) continue;
        const sc = cost * P.weight + Math.log(10 + rc);
        if (sc < topScore) (top = c), (topScore = sc);
      }
      if (!top) return null;
      const gain = Math.log(10 + rw) - Math.log(10 + hot.get(top));
      return gain - P.weight * d1.get(top) > P.realMargin ? top : null;
    }

    /**
     * Correct one word. ctx = { prev?: previous word, sentenceStart?: bool }
     * Returns null (leave it) or { fixed, kind: "typo" | "spelling" | "case" | "contraction" | "duplicate" }.
     */
    function correct(word, ctx = {}) {
      if (!word || word.length > 24 || !WORD_RE.test(word)) return null;
      const lower = word.toLowerCase();
      if (ctx.prev && word.length > 1 && lower === String(ctx.prev).toLowerCase() && !ALLOWED_DOUBLES.has(lower) && !learned.has(`${lower} ${lower}`)) {
        return { fixed: "", kind: "duplicate" };
      }
      if (word === "i") return { fixed: "I", kind: "case" };
      // i'm / i'll / i've / i'd → I'm …
      const iC = /^i'(m|ll|ve|d)$/.exec(word);
      if (iC) return { fixed: `I'${iC[1]}`, kind: "case" };
      // misplaced apostrophe: does'nt → doesn't
      const nt = /^([A-Za-z]+)'nt$/.exec(word);
      if (nt && !learned.has(lower)) {
        const f = `${nt[1].toLowerCase()}n't`;
        if (known(f)) return { fixed: matchCase(word, f), kind: "contraction" };
      }
      // Shift held too long: THe → The, WHat → What (not iPhone / eBay style names)
      if (/^[A-Z]{2}[a-z]+$/.test(word) && !/^[IE][^AEIOU]/.test(word) && !learned.has(lower)) {
        const tl = Object.hasOwn(typos, lower) ? typos[lower] : undefined;
        const base = rank.has(lower) && rank.get(lower) < 30000 ? lower : tl && !tl.includes(" ") && !tl.includes("'") ? tl : null;
        if (base) return { fixed: base[0].toUpperCase() + base.slice(1), kind: "case" };
      }
      const rest = word.slice(1);
      if (rest !== rest.toLowerCase()) return null; // ALL CAPS, camelCase, acronyms
      if (word[0] !== lower[0] && !ctx.sentenceStart) return null; // likely a proper noun
      if (learned.has(lower)) return null;

      const t = Object.hasOwn(typos, lower) ? typos[lower] : undefined;
      if (t && t !== lower) {
        return { fixed: t.startsWith("I'") ? t : matchCase(word, t), kind: t.includes("'") ? "contraction" : "typo" };
      }
      if (lower.includes("'")) return null;
      if (known(lower)) {
        const rwFix = realWord(lower);
        return rwFix ? { fixed: matchCase(word, rwFix), kind: "spelling" } : null;
      }
      const s = suggest(lower);
      return s && s !== lower ? { fixed: s === "i" ? "I" : matchCase(word, s), kind: "spelling" } : null;
    }

    return {
      correct,
      known: (w) => known(String(w).toLowerCase()),
      learn: (w) => w && learned.add(String(w).toLowerCase()),
      forget: () => learned.clear(),
      warm: () => void anagramIndex(), // build the scrambled-letters index ahead of time (idle)
      size: lex.size + extra.size,
    };
  }

  /**
   * Parse the bundled dictionary into a lexicon for createSpeller().
   * Current format: sorted "word\t<rank36>" / "word" lines. Older format (ranked words, "--", known-only words)
   * is still read, so an old dictionary file keeps working.
   */
  function parseDict(text) {
    text = String(text || "").replace(/\r/g, "");
    if (/(^|\n)--\n/.test(text) || !text.includes("\t")) {
      const lines = text.split("\n").map((s) => s.trim());
      const cut = lines.indexOf("--");
      return arrayLexicon((cut < 0 ? lines : lines.slice(0, cut)).filter(Boolean), cut < 0 ? [] : lines.slice(cut + 1).filter(Boolean));
    }
    return packLexicon(text);
  }

  const api = { createSpeller, parseDict, packLexicon, matchCase, ALLOWED_DOUBLES, DEFAULTS, KEYDIST };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseSpell = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
