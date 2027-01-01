/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const S = require("../lib/spell.js");

const DICT = path.join(__dirname, "..", "lib", "dict");
const D = S.parseDict(fs.readFileSync(path.join(DICT, "en-words.txt"), "utf8"));
const typos = JSON.parse(fs.readFileSync(path.join(DICT, "en-typos.json"), "utf8"));
const sp = S.createSpeller(D, { typos });
const fix = (w, ctx) => sp.correct(w, ctx)?.fixed ?? null;

test("dictionary loads the full word library", () => {
  assert.ok(D.size > 300000, `words: ${D.size}`);
  assert.equal(D.rank("the"), 0);
  assert.equal(D.rank("aardvark") > 0, true);
  for (const bad of ["teh", "recieve", "becuase", "taht", "somthing", "diferent"]) assert.ok(!sp.known(bad), bad);
});

test("fixes common typos, misspellings and missing apostrophes", () => {
  const cases = {
    teh: "the", recieve: "receive", becuase: "because", definately: "definitely", wierd: "weird",
    dont: "don't", im: "I'm", doesnt: "doesn't", hte: "the", taht: "that", waht: "what", jsut: "just",
    exmaple: "example", fucntion: "function", quesiton: "question", langauge: "language", explian: "explain",
    diffrent: "different", informaton: "information", databse: "database", reponse: "response",
    paragrah: "paragraph", previos: "previous", tranlate: "translate", sumary: "summary", helo: "hello", anser: "answer",
  };
  for (const [w, want] of Object.entries(cases)) assert.equal(fix(w), want, w);
});

test("i becomes I, and case is preserved", () => {
  assert.equal(fix("i"), "I");
  assert.equal(fix("Teh", { sentenceStart: true }), "The");
  assert.equal(fix("Recieve", { sentenceStart: true }), "Receive");
});

test("removes an immediately repeated word, but not intentional ones", () => {
  assert.deepEqual(sp.correct("the", { prev: "the" }), { fixed: "", kind: "duplicate" });
  assert.deepEqual(sp.correct("The", { prev: "the" }), { fixed: "", kind: "duplicate" });
  for (const w of ["had", "that", "bye", "very"]) assert.equal(sp.correct(w, { prev: w }), null, w);
  assert.equal(sp.correct("the", { prev: "then" }), null);
});

test("leaves correct words, names, code and acronyms alone", () => {
  for (const w of ["the", "hello", "prompt", "refactor", "kubernetes", "chatgpt", "gonna", "okay", "lol", "pleas", "bellow"]) {
    assert.equal(fix(w), null, w);
  }
  assert.equal(fix("Pabitra"), null, "capitalized mid-sentence = proper noun");
  assert.equal(fix("Kuberntes"), null, "capitalized mid-sentence = proper noun");
  for (const w of ["API", "JSON", "useState", "getElementById", "v2", "x86", "https://x.io", "foo_bar", "a.b", ""]) {
    assert.equal(sp.correct(w), null, w);
  }
});

test("a word the user undid is never corrected again", () => {
  const s = S.createSpeller(D, { typos });
  assert.equal(s.correct("teh").fixed, "the");
  s.learn("teh");
  assert.equal(s.correct("teh"), null);
  s.learn("the the");
  assert.equal(s.correct("the", { prev: "the" }), null);
  s.forget();
  assert.equal(s.correct("teh").fixed, "the");
});

test("short words are only fixed when the fix is obvious", () => {
  assert.equal(fix("fo"), null);
  assert.equal(fix("ot"), null);
  assert.equal(fix("tje"), "the"); // neighbouring key
  assert.equal(fix("xyz"), null);
});

test("is fast: typical words well under 2 ms, worst case under 15 ms", () => {
  const words = ["teh", "recieve", "exmaple", "databse", "quesiton", "the", "prompt", "xqzvbnmrtyplkj", "abcdefghijklmn", "supercalifragil"];
  sp.correct("warmup");
  let typical = 0, worst = 0;
  for (const w of words) {
    const t = performance.now();
    sp.correct(w);
    const d = performance.now() - t;
    worst = Math.max(worst, d);
    if (w.length < 10) typical = Math.max(typical, d);
  }
  assert.ok(typical < 2, `typical ${typical.toFixed(2)} ms`);
  assert.ok(worst < 15, `worst ${worst.toFixed(2)} ms`);
});

test("parseDict reads the packed format and the older ranked format", () => {
  const p = S.parseDict("apple\t1\nbanana\ncherry\t0\n");
  assert.equal(p.size, 3);
  assert.equal(p.rank("cherry"), 0);
  assert.equal(p.rank("apple"), 1);
  assert.equal(p.rank("banana"), undefined);
  assert.ok(p.has("banana") && !p.has("bananas") && !p.has("ap") && !p.has("zzz"));
  const old = S.parseDict("a\nb\n--\nc\n");
  assert.equal(old.rank("b"), 1);
  assert.ok(old.has("c") && old.rank("c") === undefined);
});

test("full word library: rare, British and Indian-English words are known", () => {
  for (const w of ["write", "syllabus", "syllabi", "photosynthesis", "mitochondria", "thermodynamics", "colour", "organisation",
    "programme", "aluminium", "jewellery", "prepone", "timepass", "lakh", "crore", "aardvark", "zygote", "quinoa", "xylophone",
    "onomatopoeia", "serendipity", "pneumonia", "entrepreneurship", "biodiversity", "cryptocurrency"]) {
    assert.ok(sp.known(w), w);
    assert.equal(fix(w), null, w);
  }
});

test("misspellings of everyday and study words are fixed", () => {
  const cases = { wrte: "write", wirte: "write", wrtie: "write", writting: "writing", writen: "written",
    sylabus: "syllabus", syllabis: "syllabus", silabus: "syllabus", syllbus: "syllabus",
    becuz: "because", becoz: "because", rember: "remember", remeber: "remember", photosynthsis: "photosynthesis",
    mitochondrea: "mitochondria", assigment: "assignment", grammer: "grammar", sentance: "sentence", thier: "their" };
  for (const [w, want] of Object.entries(cases)) assert.equal(fix(w), want, w);
});

test("I-contractions, misplaced apostrophes and Shift held too long", () => {
  assert.equal(fix("i'm"), "I'm");
  assert.equal(fix("i'll"), "I'll");
  assert.equal(fix("i've"), "I've");
  assert.equal(fix("does'nt"), "doesn't");
  assert.equal(fix("could'nt"), "couldn't");
  assert.equal(fix("THe", { sentenceStart: true }), "The");
  assert.equal(fix("WHat"), "What");
  for (const w of ["IPhone", "EBay", "HTTPs"]) assert.equal(fix(w), null, w);
});

test("a missed space is put back, but real compounds and words stay", () => {
  const cases = { inthe: "in the", ofthe: "of the", ifyou: "if you", iwant: "I want", wantto: "want to", canyou: "can you", alot: "a lot", thankyou: "thank you", eachother: "each other", atleast: "at least" };
  for (const [w, want] of Object.entries(cases)) assert.equal(fix(w), want, w);
  for (const w of ["into", "onto", "cannot", "however", "something", "timeout", "init", "todo", "goto", "takeoff", "wellbeing", "rejudge"]) {
    assert.equal(fix(w), null, w);
  }
});

test("coding vocabulary: terms kept, typos fixed", () => {
  for (const w of ["kwargs", "stdout", "async", "nullable", "regex", "webhook", "middleware", "dataframe", "pytorch", "kubectl", "fastapi", "vite", "pydantic", "hyperparameter", "embeddings", "finetuning"]) {
    assert.equal(fix(w), null, w);
  }
  const cases = { pyhton: "python", javscript: "javascript", typscript: "typescript", kuberentes: "kubernetes", dokcer: "docker", pytroch: "pytorch", djnago: "django", fucntion: "function", retrun: "return", lenght: "length", asnyc: "async", algoritm: "algorithm", databse: "database", enviroment: "environment", paramter: "parameter" };
  for (const [w, want] of Object.entries(cases)) assert.equal(fix(w), want, w);
});

test("research and general vocabulary: terms kept, typos fixed", () => {
  for (const w of ["heteroscedasticity", "pharmacokinetics", "epistemology", "methodology", "longitudinal", "multicollinearity", "stakeholders"]) {
    assert.equal(fix(w), null, w);
  }
  const cases = { hypotesis: "hypothesis", methodolgy: "methodology", reserach: "research", anaylsis: "analysis", corelation: "correlation", regresion: "regression", epidemiolgy: "epidemiology", explaination: "explanation", tommorow: "tomorrow", reccomend: "recommend", neccessary: "necessary" };
  for (const [w, want] of Object.entries(cases)) assert.equal(fix(w), want, w);
});

test("basic keyboard slips and prompt words are fixed", () => {
  const cases = {
    tha: "the", thw: "the", tge: "the", rhe: "the", yhe: "the", fpr: "for", wht: "what", tht: "that", ths: "the",
    juts: "just", pmompt: "prompt", promt: "prompt", propmt: "prompt", prmpt: "prompt", wrte: "write",
    sumarize: "summarize", explian: "explain", wnat: "want",
  };
  for (const [w, want] of Object.entries(cases)) assert.equal(fix(w), want, w);
  for (const w of ["form", "from", "prom", "then", "than", "wan", "fro", "ids", "fore", "todo", "goto", "navbar", "gmail", "constructor", "prototype"]) {
    assert.equal(fix(w), null, w);
  }
});

test("the 20,000 most common words are never changed", () => {
  const changed = [];
  D.eachRanked(20000, (w) => {
    if (/^[a-z]{3,}$/.test(w) && fix(w)) changed.push(w);
  });
  assert.deepEqual(changed, []);
});

test("trained model: held-out keyboard typos of common words", () => {
  // seeded simulator, same slip types the trainer uses: wrong neighbouring key, missed, swapped, extra, doubled
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const adj = (c) => Object.keys(S.KEYDIST[c] || {}).filter((k) => k !== c && S.KEYDIST[c][k] <= 1.27);
  const words = [];
  D.eachRanked(8000, (w, r) => r > 100 && /^[a-z]{4,}$/.test(w) && words.push(w));
  let right = 0, wrong = 0, n = 0;
  while (n < 1500) {
    const w = words[Math.floor(rand() * words.length)];
    const i = 1 + Math.floor(rand() * (w.length - 1));
    const k = rand(), a = adj(w[i]);
    const t = k < 0.35 && a.length ? w.slice(0, i) + a[Math.floor(rand() * a.length)] + w.slice(i + 1)
      : k < 0.6 ? w.slice(0, i) + w.slice(i + 1)
      : k < 0.8 && i < w.length - 1 ? w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2)
      : w.slice(0, i + 1) + w[i] + w.slice(i + 1);
    if (t === w || sp.known(t)) continue;
    n++;
    const f = fix(t);
    if (f === w) right++;
    else if (f) wrong++;
  }
  console.log(`  held-out typos: right ${((100 * right) / n).toFixed(1)}%, wrong ${((100 * wrong) / n).toFixed(1)}%`);
  assert.ok(right / n >= 0.92, `right ${right}/${n}`);
  assert.ok(wrong / n <= 0.06, `wrong ${wrong}/${n}`);
});

test("scrambled letters are put back in order", () => {
  const cases = {
    porpmt: "prompt", pomrpt: "prompt", tpmorp: "prompt", exlpain: "explain", suamrmize: "summarize",
    fucntoin: "function", becuaes: "because", lpease: "please", tehir: "their", qiuck: "quick",
  };
  for (const [w, want] of Object.entries(cases)) assert.equal(fix(w), want, w);
  // real words made of the same letters are never "unscrambled"
  for (const w of ["form", "from", "silent", "listen", "night", "thing", "stop", "post", "spot", "dog", "god"]) assert.equal(fix(w), null, w);
});
