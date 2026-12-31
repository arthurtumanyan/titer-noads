/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Lets a person point at something on the page and hide it for good. Put into a page only when it is
 * asked for in the plugin's menu. What stands over the page is out of its scripts' reach, and only
 * a person's own clicks and keys count.
 */
(() => {
  "use strict";

  /* The mark stands among the plugin's own scripts: an element of the page could pretend to be the tool. */
  const COLOUR = "#e8622c";
  if (globalThis.titerPicker)
    return;
  globalThis.titerPicker = true;

  const holder = document.createElement("div"), root = holder.attachShadow({mode: "closed"});
  holder.id = "titer-picker";
  holder.popover = "manual";
  holder.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;display:block!important;border:0!important;padding:0!important;background:transparent!important";
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    #cover { position: fixed; inset: 0; cursor: crosshair; }
    #frame { position: fixed; border: 3px solid ${COLOUR}; border-radius: 4px; background: rgb(232 98 44 / .2); pointer-events: none; }
    #bar { position: fixed; inset: auto 0 max(1rem, env(safe-area-inset-bottom)); width: fit-content; max-width: calc(100vw - 2rem); box-sizing: border-box; margin: 0 auto;
      padding: .8rem 1rem; font: 15px/1.4 system-ui, sans-serif; color: #e3f1ef; background: #0f2a2b; border-radius: 12px; box-shadow: 0 2px 16px rgb(0 0 0 / .4); }
    #bar.up { inset: 1rem 0 auto; }
    p { margin: 0 0 .7rem; }
    div div { display: flex; flex-wrap: wrap; gap: .5rem; }
    button { min-height: 2.6rem; padding: 0 1rem; font: inherit; font-weight: 600; color: #e3f1ef; background: transparent; border: 1px solid #2b5251; border-radius: 8px; cursor: pointer; }
    #hide { color: #052522; background: #2dd4bf; }
    button:disabled { opacity: .45; cursor: default; }
    :focus-visible { outline: 2px solid #5eead4; outline-offset: 2px; }
    [hidden] { display: none !important; }`);
  root.adoptedStyleSheets = [sheet];

  function make(tag, id, text = "") {
    const node = document.createElement(tag);
    node.id = id;
    node.textContent = text;
    return node;
  }

  const cover = make("div", "cover"), frame = make("div", "frame"), bar = make("div", "bar"), buttons = make("div", "buttons");
  const say = make("p", "say", "Choose what to hide on this page.");
  const wider = make("button", "wider", "Larger part"), hide = make("button", "hide", "Hide"), cancel = make("button", "cancel", "Cancel");
  say.setAttribute("role", "status");
  frame.hidden = true;
  wider.disabled = hide.disabled = true;
  buttons.append(hide, wider, cancel);
  bar.append(say, buttons);
  root.append(cover, frame, bar);
  let chosen = null;

  /* The page itself, and what holds nearly all of it, cannot be chosen. */
  const isPage = node => !node || node === document.body || node === document.documentElement || ["MAIN", "HTML", "BODY"].includes(node.tagName);

  /* Names with a long number in them are often made anew for every page. */
  const lasting = name => name.length < 50 && /^[a-z](?:[a-z_-]|\d{1,2}(?!\d))*$/i.test(name);

  /* A selector for this one element: by its id, by its classes, or by its place below something that has one. */
  function selectorOf(node) {
    const only = text => document.querySelectorAll(text).length === 1;
    const parts = [];
    for (let at = node; at && at !== document.documentElement; at = at.parentElement) {
      const tag = CSS.escape(at.localName), id = at.id && lasting(at.id) ? `#${CSS.escape(at.id)}` : "";
      const classes = [...at.classList].filter(lasting).slice(0, 4).map(name => `.${CSS.escape(name)}`).join("");
      for (const own of [id, classes && tag + classes].filter(Boolean)) {
        const whole = [own, ...parts].join(" > ");
        if (only(whole))
          return whole;
      }
      const same = [...at.parentElement.children].filter(other => other.localName === at.localName);
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(at) + 1})` : tag);
    }
    return ["html", ...parts].join(" > ");
  }

  function show() {
    frame.hidden = !chosen;
    hide.disabled = !chosen;
    wider.disabled = isPage(chosen?.parentElement);
    if (!chosen)
      return;
    const {left, top, width, height} = chosen.getBoundingClientRect();
    Object.assign(frame.style, {left: `${left - 3}px`, top: `${top - 3}px`, width: `${width}px`, height: `${height}px`});
    bar.classList.toggle("up", top + height / 2 > innerHeight / 2);
  }

  function choose(event) {
    if (!event.isTrusted)
      return;
    const found = document.elementsFromPoint(event.clientX, event.clientY).find(node => node !== holder);
    chosen = isPage(found) ? null : found;
    say.textContent = chosen ? "Hide this part on every page of this site?" : "That is the page itself. Choose a part of it.";
    show();
  }

  function close() {
    removeEventListener("keydown", key, true);
    removeEventListener("scroll", show, true);
    removeEventListener("resize", show);
    holder.remove();
    delete globalThis.titerPicker;
  }

  function key(event) {
    if (event.isTrusted && event.key === "Escape") {
      event.stopImmediatePropagation();
      close();
    }
  }

  const act = work => event => event.isTrusted && work();
  cover.addEventListener("click", choose);
  cancel.addEventListener("click", act(close));
  wider.addEventListener("click", act(() => {
    chosen = isPage(chosen.parentElement) ? chosen : chosen.parentElement;
    show();
  }));
  hide.addEventListener("click", act(async () => {
    if (!chosen.isConnected) {
      chosen = null;
      say.textContent = "The page has just replaced this part. Choose it again.";
      return show();
    }
    const answer = await chrome.runtime.sendMessage({type: "hide", selector: selectorOf(chosen)}).catch(error => ({error}));
    if (!answer?.error)
      return close();
    say.textContent = "This part cannot be hidden.";
    return undefined;
  }));
  addEventListener("keydown", key, true);
  addEventListener("scroll", show, true);
  addEventListener("resize", show);
  document.documentElement.append(holder);
  holder.showPopover();
  cancel.focus({preventScroll: true});
})();
