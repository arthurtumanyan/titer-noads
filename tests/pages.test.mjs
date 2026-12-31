/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The settings page while things change around it.
 */
import assert from "node:assert/strict";
import {beforeEach, test} from "node:test";
import {fakeBrowser} from "./browser.mjs";
import {openPage, send, settled, startWorker} from "./worker.mjs";

const FILES = {
  base: {base: "b1", groups: []}, update: {url: "", key: ""}, popups: [], cosmetic: {selectors: [], broad: [], generic: {}, hosts: {}, lifted: {}, pages: []},
  lists: {rulesets: [{id: "ads", filters: 1, lists: [{title: "Ads", date: "2026-12-01"}]}], leftOut: 0}
};

let browser, page, stored;

beforeEach(async () => {
  browser = fakeBrowser(FILES);
  await startWorker(browser);
  chrome.runtime.onInstalled.fire({reason: "install"});
  await settled();
  chrome.runtime.id = "x";
  chrome.storage.onChanged = {addListener: listener => { stored = listener; }};
  page = await openPage("options");
});

/* As a person does: the value changes and the field says so, but is not left yet. */
function type(id, value) {
  page.at(id).value = value;
  page.at(id).dispatchEvent(new page.window.Event("input", {bubbles: true}));
}

async function elsewhere(message, changes) {
  await send(message);
  await stored(changes);
  await settled();
}

const value = id => page.at(id).value;
const DRAFTS = {own: "||draft.example^", off: "draft.example", hidden: "draft.example##.x", titer: "http://192.168.1.1:9100"};

test("what is typed and not saved yet stays when something else changes", async () => {
  Object.entries(DRAFTS).forEach(([id, text]) => type(id, text));
  await page.act("signal", "change");
  await elsewhere({type: "change", settings: {off: ["menu.example"]}}, {settings: {}});
  await stored({recovery: {}});
  await settled();
  Object.entries(DRAFTS).forEach(([id, text]) => assert.equal(value(id), text, id));
});

test("fields without typing show what was changed elsewhere, the own filters too", async () => {
  await elsewhere({type: "change", settings: {off: ["menu.example"]}}, {settings: {}});
  await elsewhere({type: "own", own: {text: "||menu.example^", rules: [], table: FILES.cosmetic}}, {own: {}});
  assert.deepEqual([value("off"), value("own")], ["menu.example", "||menu.example^"]);
});

test("after a save the field shows what was saved", async () => {
  type("off", "https://A.example/path a.example");
  await page.act("off", "change");
  assert.equal(value("off"), "a.example");
  await elsewhere({type: "change", settings: {off: ["b.example"]}}, {settings: {}});
  assert.equal(value("off"), "b.example");
});

test("after a save that failed the typed text stays", async () => {
  browser.calls.fault = (name, stage) => {
    if (name === "dynamic" && stage === "before")
      throw new Error("Internal error.");
  };
  for (const id of ["off", "own"]) {
    type(id, DRAFTS[id]);
    await page.act(id, "change");
    assert.deepEqual([value(id), page.at("saved").textContent], [DRAFTS[id], "Internal error."]);
  }
  delete browser.calls.fault;
});

/* Holds the browser at its next change of rules until the returned function is called. */
function hold() {
  let release;
  const held = new Promise(done => { release = done; });
  browser.calls.fault = (name, stage) => name === "dynamic" && stage === "before" ? held : undefined;
  return () => {
    delete browser.calls.fault;
    release();
  };
}

test("what is typed while a save is under way stays", async () => {
  const release = hold();
  type("off", "a.example");
  await page.act("off", "change");
  type("off", "a.example\nb.exam");
  release();
  await settled(100);
  assert.equal(value("off"), "a.example\nb.exam");
});

test("a settings file is written after the change that is under way", async () => {
  const files = [], made = URL.createObjectURL;
  URL.createObjectURL = blob => (files.push(blob), "blob:x");
  page.window.HTMLAnchorElement.prototype.click = () => null;
  const release = hold();
  type("off", "a.example");
  await page.act("off", "change");
  await page.act("save-file");
  assert.equal(files.length, 0);
  release();
  await settled(100);
  URL.createObjectURL = made;
  assert.deepEqual(JSON.parse(await files[0].text()).off, ["a.example"]);
});
