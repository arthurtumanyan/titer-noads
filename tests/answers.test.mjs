/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * What Firefox's package answers where a site asks for a well-known ad script only to see whether it is blocked.
 */
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {beforeEach, test} from "node:test";
import {fakeBrowser} from "./browser.mjs";
import {send, settled, startWorker} from "./worker.mjs";

const {BUILD = "build/plugin"} = process.env;
const table = {selectors: [], broad: [], generic: {}, hosts: {}, lifted: {}, pages: []};
const FILES = {base: {base: "b1", groups: []}, update: {url: "", key: ""}, cosmetic: table, popups: [], youtube: {}, other: {}, "rules/malware-1": [], "rules/malware-2": [], "rules/ads": []};
let browser;
const led = () => browser.rules.session.filter(({action}) => action.redirect?.url);
const answersTo = async url => (await Promise.all(chrome.webRequest.onBeforeRequest.fire({tabId: 1, frameId: 0, type: "xmlhttprequest", url}))).filter(answer => answer?.redirectUrl);

async function start(permissions) {
  browser = fakeBrowser(FILES);
  const manifest = chrome.runtime.getManifest();
  chrome.runtime.getManifest = () => ({...manifest, permissions});
  await startWorker(browser);
  chrome.runtime.onInstalled.fire({reason: "install"});
  await settled();
}

beforeEach(() => start(["webRequest", "webRequestBlocking"]));

test("three ad scripts are led to a name that no server can have, and only there is the answer empty", async () => {
  const [{action: {redirect: {url}}}] = led();
  assert.match(url, /^https:\/\/[0-9a-f-]{36}\.invalid\/$/);
  assert.equal(led().length, 3);
  assert.ok(led().every(rule => rule.action.redirect.url === url && rule.condition.resourceTypes.join() === "xmlhttprequest"));
  assert.deepEqual(await answersTo(url), [{redirectUrl: "data:text/plain,"}]);
  assert.deepEqual(await answersTo("https://guess.invalid/"), [], "a page cannot find the plugin by a name of its own");
});

test("the name stays while the browser runs, and is another one after it was closed", async () => {
  const [before] = led();
  await send({type: "change", settings: {noise: true}});
  assert.equal(led()[0].action.redirect.url, before.action.redirect.url);
  browser.rules.session = [];
  chrome.runtime.onStartup.fire();
  await settled();
  assert.equal(led().length, 3);
  assert.notEqual(led()[0].action.redirect.url, before.action.redirect.url);
});

test("without the list of ads nothing is led anywhere", async () => {
  const {settings} = await send({type: "state"});
  await send({type: "change", settings: {lists: {...settings.lists, ads: false}}});
  assert.deepEqual(led(), []);
  await send({type: "change", settings: {lists: settings.lists}});
  assert.equal(led().length, 3);
});

test("only Firefox's package may answer, and without that nothing is led anywhere", async () => {
  const permissionsOf = name => JSON.parse(readFileSync(`${BUILD}/${name}/manifest.json`, "utf8")).permissions;
  assert.ok(permissionsOf("firefox").includes("webRequestBlocking"));
  assert.ok(!permissionsOf("chrome").includes("webRequestBlocking"));
  await start(permissionsOf("chrome"));
  assert.deepEqual(led(), []);
});
