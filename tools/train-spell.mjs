/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
// Train Pulse's auto-correct error model (dev only, never shipped).
//
// The engine in lib/spell.js is a noisy-channel corrector: P(intended word) from word frequency ×
// P(typed | intended) from a keyboard-geometry error model. This script fits the error model's
// parameters on data, then writes them into the "trained" block of lib/spell.js.
//
// Data (all built deterministically, so runs are reproducible):
//   • synthetic keyboard typos of common words (wrong neighbouring key, missed key, extra key,
//     swapped letters, doubled/undoubled letters, a few two-slip typos), split train / test
//   • real human misspellings: Wikipedia's "Lists of common misspellings/For machines"
//     (pass the file as the first argument; the typo map is switched off so the engine itself is measured)
//   • scrambled letters ("porpmt" → prompt), with the first letter kept or not, sometimes with a letter missing
//   • negatives: correctly spelled words sampled by frequency (Zipf) and uniformly; changing one is a false fix
//
//   node tools/train-spell.mjs path/to/misspell.txt          train, report, write the trained block
//   node tools/train-spell.mjs path/to/misspell.txt --eval   report only
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const require = createRequire(import.meta.url);
const S = require(path.join(ROOT, "lib", "spell.js"));
const DICT = S.parseDict(readFileSync(path.join(ROOT, "lib", "dict", "en-words.txt"), "utf8"));
const MISSPELL = process.argv[2];
const EVAL_ONLY = process.argv.includes("--eval");

// ── deterministic random ──
let seed = 0x9e3779b9;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rand() * a.length)];

// ── vocabulary by rank ──
const ranked = [];
const knownOnly = [];
DICT.eachRanked(1e9, (w, r) => (ranked[r] = w));
const rankedList = ranked.filter(Boolean);
{
  // known-only words, for the uniform negative sample
  const text = readFileSync(path.join(ROOT, "lib", "dict", "en-words.txt"), "utf8");
  for (const line of text.split("\n")) if (line && !line.includes("\t") && !line.endsWith("!") && /^[a-z]{4,}$/.test(line)) knownOnly.push(line);
}
const base = S.createSpeller(DICT, {});
const rankOf = (w) => DICT.rank(w);

// ── keyboard typo simulator ──
const ADJ = {};
for (const a in S.KEYDIST) ADJ[a] = Object.keys(S.KEYDIST[a]).filter((b) => b !== a && S.KEYDIST[a][b] <= 1.27);
const VOW = "aeiou";
function slip(w) {
  const i = Math.floor(rand() * w.length);
  const ch = w[i];
  const r = rand();
  if (r < 0.3 && ADJ[ch]) return w.slice(0, i) + pick(ADJ[ch]) + w.slice(i + 1); // wrong neighbouring key
  if (r < 0.52 && w.length > 3) return w.slice(0, i) + w.slice(i + 1); // missed key
  if (r < 0.67 && i < w.length - 1 && w[i] !== w[i + 1]) return w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2); // swapped
  if (r < 0.8 && ADJ[ch]) return w.slice(0, i + 1) + pick(ADJ[ch]) + w.slice(i + 1); // extra key next to it
  if (r < 0.88) return w.slice(0, i + 1) + ch + w.slice(i + 1); // doubled
  if (r < 0.95 && VOW.includes(ch)) return w.slice(0, i) + pick(VOW.replace(ch, "").split("")) + w.slice(i + 1); // vowel
  return w.slice(0, i) + String.fromCharCode(97 + Math.floor(rand() * 26)) + w.slice(i + 1); // any key
}
// scrambled letters: "porpmt", "tpmorp" (often the first letter is kept), sometimes with a letter missing
function scrambled(w) {
  const keep = rand() < 0.7 ? 1 : 0;
  const a = w.slice(keep).split("");
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  let t = w.slice(0, keep) + a.join("");
  if (rand() < 0.2) {
    const i = 1 + Math.floor(rand() * (t.length - 1));
    t = t.slice(0, i) + t.slice(i + 1);
  }
  return t;
}
function scrambles(n) {
  const out = [];
  while (out.length < n) {
    const w = rankedList[Math.floor(Math.exp(rand() * Math.log(30000)))];
    if (!w || w.length < 4 || w.length > 10 || !/^[a-z]+$/.test(w)) continue;
    const t = scrambled(w);
    if (t === w || rankOf(t) !== undefined) continue;
    out.push([t, w]);
  }
  return out;
}
function synth(n) {
  const out = [];
  while (out.length < n) {
    // log-uniform over the 30k most common words ≈ how often people type them
    const r = Math.floor(Math.exp(rand() * Math.log(30000)));
    const w = rankedList[r];
    if (!w || w.length < 3 || !/^[a-z]+$/.test(w)) continue;
    let t = slip(w);
    if (rand() < 0.12 && w.length >= 6) t = slip(t);
    if (t === w || !/^[a-z]+$/.test(t)) continue;
    const tr = rankOf(t);
    if (tr !== undefined && tr < 20000) continue; // a real common word: needs context, not a speller
    out.push([t, w]);
  }
  return out;
}

// ── datasets ──
const synthTrain = synth(4000), synthTest = synth(4000);
const scrTrain = scrambles(800), scrTest = scrambles(800);
const wiki = [];
if (MISSPELL) {
  for (const l of readFileSync(MISSPELL, "utf8").split("\n")) {
    const m = /^\s*([a-z]+)->([a-z]+)\s*$/.exec(l);
    if (!m) continue;
    const tr = rankOf(m[1]);
    if (tr !== undefined && tr < 20000) continue;
    wiki.push([m[1], m[2]]);
  }
}
const wikiTrain = wiki.filter((_, i) => i % 2 === 0), wikiTest = wiki.filter((_, i) => i % 2 === 1);
const negZipf = [], negUni = [];
while (negZipf.length < 3000) {
  const w = rankedList[Math.floor(Math.exp(rand() * Math.log(rankedList.length)))];
  if (w && /^[a-z]{3,}$/.test(w)) negZipf.push(w);
}
while (negUni.length < 3000) {
  const w = rand() < 0.5 ? rankedList[5000 + Math.floor(rand() * (rankedList.length - 5000))] : pick(knownOnly);
  if (w && /^[a-z]{3,}$/.test(w)) negUni.push(w);
}

// ── evaluation ──
function evaluate(params, sets) {
  const sp = S.createSpeller(DICT, { params: { ...params, budgetMs: 4 } });
  const res = {};
  for (const [name, data] of Object.entries(sets.pos)) {
    let right = 0, wrong = 0;
    for (const [t, want] of data) {
      const x = sp.correct(t, {});
      if (x && x.fixed === want) right++;
      else if (x) wrong++;
    }
    res[name] = { right: right / data.length, wrong: wrong / data.length };
  }
  for (const [name, data] of Object.entries(sets.neg)) {
    let changed = 0;
    for (const w of data) if (sp.correct(w, {})) changed++;
    res[name] = { changed: changed / data.length };
  }
  return res;
}
function objective(r) {
  let o = 0;
  for (const k of ["synth", "wiki"]) if (r[k]) o += r[k].right - 2 * r[k].wrong;
  if (r.scramble) o += 0.5 * (r.scramble.right - 2 * r.scramble.wrong);
  return o - 8 * r.negZipf.changed - 3 * r.negUni.changed;
}
const fmt = (r) =>
  Object.entries(r)
    .map(([k, v]) => `${k}: ` + ("right" in v ? `right ${(100 * v.right).toFixed(1)}% wrong ${(100 * v.wrong).toFixed(1)}%` : `changed ${(100 * v.changed).toFixed(2)}%`))
    .join(" | ");

const trainSets = { pos: { synth: synthTrain, wiki: wikiTrain, scramble: scrTrain }, neg: { negZipf, negUni } };
const testSets = { pos: { synth: synthTest, wiki: wikiTest, scramble: scrTest }, neg: { negZipf: negZipf.slice().reverse(), negUni } };

const start = { ...S.DEFAULTS };
delete start.budgetMs;
console.log(`data: ${synthTrain.length}+${synthTest.length} synthetic, ${scrTrain.length}+${scrTest.length} scrambled, ${wiki.length} human misspellings, ${negZipf.length + negUni.length} correct words`);
console.log("before (test):", fmt(evaluate(start, testSets)));
if (EVAL_ONLY) process.exit(0);

// ── coordinate descent ── ("split", the missed-space cost, is hand-tuned: these sets have no run-together words)
const BOUNDS = {
  transpose: [0.05, 1], adjacent: [0.1, 1.2], subK: [0.05, 1], replaceMax: [1, 3.5], vowel: [0.2, 1.5], sound: [0.2, 1.5],
  double: [0.05, 0.8], missed: [0.3, 1.8], extraNear: [0.2, 1.5], extraFar: [0.5, 2.5], first: [0.3, 2.5], firstAdj: [0, 1.5],
  d2: [0, 1.5], weight: [1.5, 5], maxBase: [10, 17], maxPerLetter: [0, 1], realFloor: [25000, 60000],
  realCand: [500, 20000], realMargin: [0.5, 6], shuffle: [0.2, 2], shufflePos: [0.05, 0.8], shuffleMiss: [0.2, 1.5],
};
let best = { ...start }, bestObj = objective(evaluate(best, trainSets));
console.log(`train objective ${bestObj.toFixed(4)}`);
for (let round = 0; round < 3; round++) {
  for (const k of Object.keys(BOUNDS)) {
    for (const f of [0.6, 0.8, 1.25, 1.6]) {
      const v = Math.min(BOUNDS[k][1], Math.max(BOUNDS[k][0], +(best[k] * f).toPrecision(3)));
      if (v === best[k]) continue;
      const cand = { ...best, [k]: v };
      const o = objective(evaluate(cand, trainSets));
      if (o > bestObj + 1e-4) (best = cand), (bestObj = o), console.log(`  round ${round + 1}: ${k} = ${v}  → ${o.toFixed(4)}`);
    }
  }
}
console.log("after (test): ", fmt(evaluate(best, testSets)));

// ── write the trained block ──
const file = path.join(ROOT, "lib", "spell.js");
const src = readFileSync(file, "utf8");
const out = src.replace(/(\/\/ trained:start\n)([\s\S]*?)(\s*\/\/ trained:end)/, (m, a, body, z) => {
  const lines = body.split("\n").map((line) => {
    const mm = /^(\s*)(\w+): ([\d.]+),(.*)$/.exec(line);
    return mm && mm[2] in best ? `${mm[1]}${mm[2]}: ${best[mm[2]]},${mm[4]}` : line;
  });
  return a + lines.join("\n") + z;
});
writeFileSync(file, out);
console.log("wrote trained parameters to lib/spell.js");
