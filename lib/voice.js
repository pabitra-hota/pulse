/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
(function (root) {
  "use strict";

  const NOVELTY = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|wobble|good news|jester|organ|pipe organ|superstar|trinoids|whisper|zarvox|fred|junior|ralph|kathy|princess|deranged|hysterical|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;
  const QUALITY = /\b(premium|enhanced|neural|natural)\b/i;
  const GOOD = /^(microsoft )?(ava|samantha|allison|susan|zoe|evan|nathan|tom|joelle|noelle|daniel|serena|kate|oliver|karen|lee|moira|rishi|veena|aman|tessa|fiona|aria|jenny|guy|zira|david|mark|hazel|george|heera|ravi|neerja|prabhat|libby|ryan|sonia|natasha|william)\b/i;
  const ACCENT = { "en-US": "US", "en-GB": "UK", "en-IN": "India", "en-AU": "Australia", "en-IE": "Ireland", "en-ZA": "South Africa", "en-CA": "Canada", "en-NZ": "New Zealand" };

  const langOf = (v) => String(v?.lang || "").replace("_", "-");

  function score(v) {
    if (!/^en(-|$)/i.test(langOf(v)) || NOVELTY.test(v.name || "")) return -1;
    let s = 0;
    if (v.localService) s += 100;
    if (QUALITY.test(v.name)) s += 40;
    if (GOOD.test(v.name)) s += 20;
    s += { "en-US": 6, "en-GB": 5, "en-IN": 4 }[langOf(v)] || 0;
    if (v.default) s += 1;
    return s;
  }

  function rankVoices(voices) {
    return (voices || [])
      .map((v) => ({ v, s: score(v) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s || a.v.name.localeCompare(b.v.name))
      .map((x) => x.v);
  }

  function pickVoice(voices, preferred) {
    const list = rankVoices(voices);
    if (preferred) {
      const hit = list.find((v) => v.voiceURI === preferred || v.name === preferred);
      if (hit) return hit;
    }
    return list[0] || null;
  }

  function isNatural(v) {
    return !!v && (QUALITY.test(v.name) || GOOD.test(v.name));
  }

  function voiceLabel(v) {
    const name = v.name.replace(/\s*\(English \([^)]*\)\)\s*$/, "");
    const accent = ACCENT[langOf(v)] || langOf(v);
    return `${name} - ${accent}${v.localService ? "" : " (online)"}`;
  }

  function synth() {
    return typeof root.SpeechSynthesisUtterance === "function" && root.speechSynthesis ? root.speechSynthesis : null;
  }

  function loadVoices(timeout = 1500) {
    const s = synth();
    if (!s) return Promise.resolve([]);
    const now = s.getVoices();
    if (now.length) return Promise.resolve(now);
    return new Promise((resolve) => {
      const done = () => {
        s.removeEventListener("voiceschanged", done);
        clearTimeout(timer);
        resolve(s.getVoices());
      };
      const timer = setTimeout(done, timeout);
      s.addEventListener("voiceschanged", done);
    });
  }

  async function speak(text, { voice: preferred = "", slow = false } = {}) {
    const s = synth();
    if (!text || !s) return false;
    try {
      const voice = pickVoice(await loadVoices(), preferred);
      s.cancel();
      const u = new root.SpeechSynthesisUtterance(text);
      if (voice) u.voice = voice;
      u.lang = voice ? langOf(voice) : "en-US";
      u.rate = slow ? 0.6 : 0.9;
      u.pitch = 1;
      return await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 8000);
        u.onend = () => (clearTimeout(timer), resolve(true));
        u.onerror = () => (clearTimeout(timer), resolve(false));
        s.speak(u);
      });
    } catch {
      return false;
    }
  }

  const api = { rankVoices, pickVoice, isNatural, voiceLabel, loadVoices, speak, canSpeak: () => !!synth() };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PulseVoice = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
