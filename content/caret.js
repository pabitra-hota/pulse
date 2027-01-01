/* Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file. */
(() => {
  "use strict";

  const O = globalThis.PulseOverlay;
  const C = globalThis.PulseComposer;
  const STYLE_ID = "pulse-caret-style";
  const MARK = "data-pulse-caret";
  const BOOST = ":not(#pulse-caret-a):not(#pulse-caret-b)";
  const PROMPT_BOX = [
    `[${MARK}]`,
    'div.ProseMirror[contenteditable="true"]',
    '[data-testid="chat-input"][contenteditable="true"]',
    'fieldset div[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
  ];
  const BOXES = PROMPT_BOX.map((s) => s + BOOST).join(", ");
  const EDITABLE = '[contenteditable="true"], [contenteditable=""], textarea';

  const token = {};
  globalThis.__pulseCaret = token;
  const alive = () => globalThis.__pulseCaret === token && !!chrome.runtime?.id;

  let style = null;
  let color = null;
  const observers = [];
  const dark = matchMedia("(prefers-color-scheme: dark)");

  function stop() {
    observers.forEach((o) => o.disconnect());
    dark.removeEventListener("change", later);
    document.removeEventListener("focusin", onFocus, true);
  }

  function markComposer(el = C?.findComposer("claude")) {
    if (el && !el.hasAttribute(MARK) && el.matches(EDITABLE)) el.setAttribute(MARK, "");
  }

  function onFocus(e) {
    if (!alive()) return stop();
    const box = C?.findComposer("claude");
    if (box && (e.target === box || box.contains(e.target))) markComposer(box);
  }

  function apply() {
    if (!alive() || !O) return stop();
    const next = O.pageIsLight() ? O.ACCENT.light : O.ACCENT.dark;
    if (!style?.isConnected) {
      style = document.getElementById(STYLE_ID) || Object.assign(document.createElement("style"), { id: STYLE_ID });
      color = null;
    }
    const parent = document.head || document.documentElement;
    const sheets = parent.querySelectorAll(':scope > style, :scope > link[rel~="stylesheet"]');
    if (style.parentNode !== parent || sheets[sheets.length - 1] !== style) parent.appendChild(style);
    if (next !== color) {
      color = next;
      style.textContent = `:is(${BOXES}), :is(${BOXES}) * { caret-color: ${next} !important; }`;
    }
    markComposer();
  }

  function later() {
    apply();
    setTimeout(apply, 350);
  }

  apply();
  const watch = (target, options) => {
    if (!target) return;
    const o = new MutationObserver(later);
    o.observe(target, options);
    observers.push(o);
  };
  const themeAttrs = { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-mode"] };
  watch(document.documentElement, themeAttrs);
  watch(document.body, themeAttrs);
  watch(document.head, { childList: true });
  dark.addEventListener("change", later);
  document.addEventListener("focusin", onFocus, true);
})();
