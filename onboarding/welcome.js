/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
document.getElementById("open").addEventListener("click", () => {
  if (globalThis.chrome?.tabs) chrome.tabs.create({ url: "https://claude.ai/new" });
  else location.href = "https://claude.ai/new";
});
PulseFormat.sign(document);
