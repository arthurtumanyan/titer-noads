/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Loads the plugin's modules as a browser does that starts the worker again or opens a page: none of them remembers
 * anything of the time before. The browser itself (tests/browser.mjs) keeps its state.
 */
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {JSDOM} from "jsdom";

const SOURCE = fileURLToPath(new URL("../src/", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "titer-worker-"));
writeFileSync(join(root, "package.json"), '{"type": "module"}');
process.on("exit", () => rmSync(root, {recursive: true, force: true}));

export const settled = (ms = 30) => new Promise(done => setTimeout(done, ms));
let copies = 0;

export function load(file) {
  const copy = join(root, String(++copies));
  cpSync(SOURCE, copy, {recursive: true});
  return import(pathToFileURL(join(copy, file)));
}

export async function startWorker(browser) {
  browser.restart();
  await load("background.js");
  await settled();
}

const PAGE = "chrome-extension://plugin/";

export const send = (message, sender = {url: `${PAGE}popup.html`}) => new Promise(done => {
  const [kept] = chrome.runtime.onMessage.fire(message, sender, answer => done(structuredClone(answer)));
  if (!kept)
    done("refused");
});

/* One of the plugin's own pages, with its script run. `address` is what follows its name. */
export async function openPage(name, address = "", tab = {id: 1}) {
  const {window} = new JSDOM(readFileSync(join(SOURCE, `${name}.html`), "utf8"), {url: `https://plugin.example/${name}.html${address}`, pretendToBeVisual: true});
  const went = [];
  globalThis.document = window.document;
  globalThis.location = {search: address, reload: () => went.push("reload"), replace: url => went.push(url)};
  globalThis.close = () => went.push("close");
  chrome.runtime.sendMessage = message => send(message, {url: `${PAGE}${name}.html`, tab, frameId: 0});
  await load(`${name}.js`);
  const at = id => window.document.getElementById(id);
  const act = async (id, type = "click") => {
    if (type === "change" && at(id).type === "checkbox")
      at(id).checked = !at(id).checked;
    at(id).dispatchEvent(new window.Event(type, {bubbles: true}));
    await settled();
  };
  await settled();
  return {window, at, act, went};
}
