/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mock, test} from "node:test";
import {fakeBrowser} from "./browser.mjs";

const BUILD = new URL("../build/plugin/", import.meta.url);
fakeBrowser({});
const texts = [];
let closed = 0;
chrome.action = {setBadgeText: async ({tabId, text}) => {
  if (tabId === closed)
    throw new Error("no such tab");
  texts.push([tabId, text]);
}};
mock.timers.enable({apis: ["Date", "setTimeout"], now: 1000});
const {blockedIn, blockedOn, forgetPage, pageArrived, pageAsked} = await import(new URL("firefox/lib/tabs.js", BUILD));
const shown = async () => {
  for (let i = 0; i < 20; i++)
    await Promise.resolve();
  mock.timers.tick(300);
  return texts.splice(0);
};

test("Firefox's button has the number of the menu, written once for many requests", async () => {
  await pageAsked(1, 1000);
  await pageArrived(1, "news.example");
  for (const name of ["ads.example", "ads.example", "count.example"])
    await blockedIn(1, name);
  assert.deepEqual(await shown(), [[1, "3"]]);
  assert.deepEqual(await blockedOn(1), [["ads.example", 2], ["count.example", 1]]);
});

test("a new page begins without a number, another tab keeps its own, and a large one is cut", async () => {
  mock.timers.tick(1000);
  await blockedIn(2, "ads.example");
  await pageAsked(1, 3000);
  await pageArrived(1, "quiet.example");
  assert.deepEqual((await shown()).sort(), [[1, ""], [2, "1"]]);
  for (let i = 0; i < 1000; i++)
    await blockedIn(2, "ads.example");
  assert.deepEqual(await shown(), [[2, "999+"]]);
});

test("a tab that is closed does no harm", async () => {
  closed = 2;
  await forgetPage(2);
  assert.deepEqual(await shown(), []);
});

test("the open site's name is not stored, and the count goes on after the browser stopped the worker", async () => {
  await pageAsked(7, 9000);
  await pageArrived(7, "private.example");
  await blockedIn(7, "ads.example");
  mock.timers.tick(1000);
  const {pages} = await chrome.storage.session.get("pages");
  assert.deepEqual(pages.find(([id]) => id === 7), [7, {names: [["ads.example", 1]]}]);
  const later = await import(new URL("firefox/lib/tabs.js?again", BUILD));
  await later.pageArrived(7, "private.example");
  await later.blockedIn(7, "ads.example");
  assert.deepEqual(await later.blockedOn(7), [["ads.example", 2]]);
  await later.pageArrived(7, "other.example");
  assert.deepEqual(await later.blockedOn(7), []);
});

test("a phone that refuses the button's colours does not stop the settings", async () => {
  chrome.action.setBadgeBackgroundColor = chrome.action.setBadgeTextColor = async () => { throw new Error("not on this device"); };
  await (await import(new URL("firefox/lib/badge.js", BUILD))).showCount();
});

test("Chrome counts itself, and each package has one of the two files", () => {
  assert.ok(["chrome", "firefox"].every(name => existsSync(new URL(`${name}/lib/badge.js`, BUILD)) && !existsSync(new URL(`${name}/lib/badge-firefox.js`, BUILD))));
});
