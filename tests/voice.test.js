/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("../lib/voice.js");

const voice = (name, lang, extra = {}) => ({ name, lang, voiceURI: name, localService: true, default: false, ...extra });
const MAC = [
  voice("Rishi", "en-IN", { default: true }), voice("Albert", "en-US"), voice("Bad News", "en-US"), voice("Bubbles", "en-US"),
  voice("Daniel", "en-GB"), voice("Eddy (English (United States))", "en-US"), voice("Fred", "en-US"), voice("Grandma (English (United Kingdom))", "en-GB"),
  voice("Karen", "en-AU"), voice("Moira", "en-IE"), voice("Samantha", "en-US"), voice("Tessa", "en-ZA"), voice("Whisper", "en-US"),
  voice("Zarvox", "en-US"), voice("Amelie", "fr-CA"),
];

test("auto voice skips novelty voices and picks a natural English one", () => {
  const best = V.pickVoice(MAC);
  assert.equal(best.name, "Samantha");
  const names = V.rankVoices(MAC).map((v) => v.name);
  for (const bad of ["Albert", "Bad News", "Bubbles", "Fred", "Whisper", "Zarvox", "Amelie", "Eddy (English (United States))", "Grandma (English (United Kingdom))"]) assert.ok(!names.includes(bad), bad);
  assert.deepEqual(names, ["Samantha", "Daniel", "Rishi", "Karen", "Moira", "Tessa"]);
});

test("offline voices win over online ones, and premium voices win over standard ones", () => {
  const list = [voice("Google US English", "en-US", { localService: false }), voice("Samantha", "en-US"), voice("Ava (Premium)", "en-US")];
  assert.equal(V.pickVoice(list).name, "Ava (Premium)");
  assert.equal(V.pickVoice([voice("Google UK English Female", "en-GB", { localService: false })]).name, "Google UK English Female");
});

test("a chosen voice is used when it is installed, otherwise auto", () => {
  assert.equal(V.pickVoice(MAC, "Rishi").name, "Rishi");
  assert.equal(V.pickVoice(MAC, "Gone voice").name, "Samantha");
  assert.equal(V.pickVoice([]), null);
});

test("labels are short and show the accent", () => {
  assert.equal(V.voiceLabel(voice("Rishi", "en-IN")), "Rishi - India");
  assert.equal(V.voiceLabel(voice("Reed (English (United Kingdom))", "en-GB")), "Reed - UK");
  assert.equal(V.voiceLabel(voice("Google US English", "en-US", { localService: false })), "Google US English - US (online)");
  assert.ok(V.isNatural(voice("Daniel", "en-GB")));
  assert.ok(!V.isNatural(voice("Eddy (English (United States))", "en-US")));
});

test("speaking without speech support fails quietly", async () => {
  assert.equal(V.canSpeak(), false);
  assert.equal(await V.speak("hello"), false);
  assert.deepEqual(await V.loadVoices(), []);
});
