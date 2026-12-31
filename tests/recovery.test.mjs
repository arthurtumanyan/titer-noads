/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * A browser that refuses a call, or stops the worker between two of them, leaves the plugin with settings that say
 * what the browser does, or with a word that they do not.
 */
import assert from "node:assert/strict";
import {beforeEach, test} from "node:test";
import {fakeBrowser} from "./browser.mjs";
import {openPage, send, settled, startWorker} from "./worker.mjs";

const block = name => ({priority: 2, action: {type: "block"}, condition: {requestDomains: [name]}});
const names = name => [{id: 1, ...block(name), priority: 1}];
const table = {selectors: [], broad: [], generic: {}, hosts: {}, lifted: {}, pages: []};
const FILES = {
  base: {base: "b1", groups: []}, update: {url: "", key: ""}, cosmetic: table, popups: [], youtube: {}, other: {},
  "rules/malware-1": names("bad.example"), "rules/malware-2": names("worse.example"), "rules/ads": [{id: 1, ...block("ads.example")}]
};
let browser;
const change = settings => send({type: "change", settings});
const state = () => send({type: "state"});

/* What the browser does, in one value that tests compare. */
const doing = () => structuredClone({
  enabled: [...browser.rules.enabled].sort(), dynamic: browser.rules.dynamic, session: browser.rules.session,
  disabled: Object.entries(browser.rules.disabled).filter(([, ids]) => ids.length).map(([id, ids]) => [id, [...ids].sort()]),
  scripts: browser.scripts().map(script => ({...script})).sort((one, other) => one.id < other.id ? -1 : 1)
});

beforeEach(async () => {
  browser = fakeBrowser(FILES);
  await startWorker(browser);
  chrome.runtime.onInstalled.fire({reason: "install"});
  await settled();
});

test("a pause that the browser does not lift is still told as a pause", async () => {
  await change({paused: true});
  const before = doing();
  browser.calls.fault = (name, stage) => {
    if (name === "dynamic" && stage === "before")
      throw new Error("Internal error while updating dynamic rules.");
  };
  assert.match((await change({paused: false})).error, /Internal error/);
  assert.deepEqual(doing().dynamic, before.dynamic, "everything is still let through");
  assert.equal((await state()).settings.paused, true);
});

test("a script that is refused takes neither the setting nor the other scripts along", async () => {
  const before = doing();
  browser.calls.refused = "noise";
  assert.match((await change({noise: true, off: ["a.example"]})).error, /refused/);
  delete browser.calls.refused;
  assert.deepEqual(doing(), before);
  const {settings} = await state();
  assert.deepEqual([settings.noise, settings.off], [false, []]);
});

test("a start at which YouTube's script is refused still brings the others, and says that something is missing", async () => {
  await chrome.scripting.unregisterContentScripts({ids: ["youtube", "counter"]});
  browser.calls.refused = "youtube";
  chrome.runtime.onStartup.fire();
  await settled();
  assert.deepEqual(browser.scripts().map(({id}) => id), ["counter"]);
  assert.match((await state()).protection.error, /refused/);
  delete browser.calls.refused;
  await send({type: "repair"});
  assert.deepEqual([browser.scripts().length, (await state()).protection.ok], [2, true]);
});

test("scripts with other exclusions than the settings ask for are put right", async () => {
  await change({off: ["a.example"]});
  const before = doing();
  await chrome.scripting.updateContentScripts([{id: "counter", excludeMatches: [], persistAcrossSessions: true}]);
  chrome.runtime.onStartup.fire();
  await settled();
  assert.deepEqual(doing(), before);
});

test("half a list that finds no room leaves nothing of it at work", async () => {
  await change({lists: {malware: false}});
  Object.assign(browser.store, {
    release: {version: "20270101T000000Z", base: "b1", lists: {rulesets: []}, groups: []}, releaseCosmetic: table, releasePopups: [], shape: null,
    releaseRules: {"malware-1": {disable: [], add: [block("new.example")]}}
  });
  browser.calls.full = "malware-2";
  assert.match((await change({lists: {malware: true}})).error, /no room.*malware/);
  assert.equal((await state()).settings.lists.malware, false);
  assert.deepEqual([[...browser.rules.enabled].filter(id => /malware/.test(id)), browser.rules.dynamic], [[], []]);
});

test("a list that fails for another reason than room is not told as one without room", async () => {
  await change({lists: {cookies: false}});
  browser.calls.fault = (name, stage, {enableRulesetIds = []} = {}) => {
    if (name === "rulesets" && stage === "before" && enableRulesetIds.includes("cookies"))
      throw new Error("Internal error.");
  };
  const {error} = await change({lists: {cookies: true}});
  assert.match(error, /Internal error/);
  assert.doesNotMatch(error, /no room/);
});

test("where the way back fails too, the plugin says so until it is repaired", async () => {
  await change({paused: true});
  const before = doing();
  let broken = false;
  browser.calls.fault = (name, stage) => {
    broken ||= name === "update" || name === "register";
    if (broken && stage === "before" && ["register", "update", "dynamic", "unregister"].includes(name))
      throw new Error("The browser is broken.");
  };
  assert.match((await change({paused: false})).error, /broken/);
  const {settings, protection} = await state();
  assert.deepEqual([settings.paused, protection.ok], [true, false]);
  await startWorker(browser);
  assert.equal((await state()).protection.ok, false, "also for the next worker");
  const popup = await openPage("popup");
  assert.equal(popup.at("trouble").hidden, false);
  assert.match(popup.at("trouble").textContent, /incomplete/);
  delete browser.calls.fault;
  await popup.act("repair");
  assert.deepEqual([doing(), (await state()).protection.ok], [before, true]);
});

const never = new Promise(() => null);

/* Each change of the browser in turn is the last that the worker makes. */
async function stopAtEach(prepare, act, judge) {
  for (let last = 0; ; last++) {
    browser = fakeBrowser(FILES);
    await startWorker(browser);
    chrome.runtime.onInstalled.fire({reason: "install"});
    await settled();
    await prepare();
    let at = 0, stopped = "", tell;
    const cut = new Promise(done => { tell = done; });
    browser.calls.fault = (name, stage) => {
      if (stopped || at++ === last) {
        stopped ||= `${stage} ${name}, change ${last}`;
        tell();
        return never;
      }
      return undefined;
    };
    await Promise.race([act(), cut]);
    await settled(20);
    delete browser.calls.fault;
    if (!stopped)
      return last;
    await startWorker(browser);
    await judge(stopped);
  }
}

test("a worker stopped at any point of a change comes back to settings that are true", async () => {
  const wanted = {off: ["a.example"], paused: false, noise: true, lists: {privacy: false, cookies: true}};
  await change({paused: true});
  const before = [doing(), (await state()).settings];
  await change(wanted);
  const after = [doing(), (await state()).settings];
  const steps = await stopAtEach(() => change({paused: true}), () => change(wanted), async where => {
    const {settings, protection} = await state(), now = [doing(), settings];
    assert.ok(protection.ok, where);
    assert.deepEqual(now, settings.paused ? before : after, where);
  });
  assert.ok(steps > 10, `${steps} steps`);
});

test("the menu goes on showing what is true after a click that failed", async () => {
  await change({paused: true});
  browser.calls.tabs = {1: {id: 1, url: "https://news.example/"}};
  const popup = await openPage("popup");
  browser.calls.fault = (name, stage) => {
    if (name === "dynamic" && stage === "before")
      throw new Error("Internal error.");
  };
  await popup.act("pause");
  assert.deepEqual(popup.went, [], "the page is not loaded anew over the failure");
  assert.match(popup.at("hint").textContent, /could not/);
  assert.equal(popup.at("pause").textContent, "Go on blocking");
});

test("the menu's switch for a site goes back when the site could not be switched", async () => {
  browser.calls.tabs = {1: {id: 1, url: "https://news.example/"}};
  const popup = await openPage("popup");
  browser.calls.fault = (name, stage) => {
    if (name === "dynamic" && stage === "before")
      throw new Error("Internal error.");
  };
  await popup.act("on", "change");
  assert.deepEqual([popup.at("on").checked, /could not/.test(popup.at("hint").textContent)], [true, true]);
});

test("a settings file is taken in as a whole or not at all", async () => {
  const table2 = {...table, selectors: [".mine"], broad: [0], never: []}, file = {own: {text: "a", rules: [block("mine.example")], table: table2}, settings: {off: ["a.example", "localhost"], noise: true}};
  await send({type: "own", own: {text: "old", rules: [], table: {...table, never: []}}});
  const before = [doing(), (await state()).settings];
  browser.calls.refused = "noise";
  assert.match((await send({type: "load", ...file})).error, /refused/);
  delete browser.calls.refused;
  assert.deepEqual([doing(), (await state()).settings, (await state()).own], [...before, "old"]);
  assert.match((await send({type: "load", ...file, settings: {off: "all", youtube: false}})).error, /cannot be read/);
  assert.deepEqual([doing(), (await state()).settings, (await state()).own], [...before, "old"]);
  assert.equal(await send({type: "load", ...file}), undefined);
  assert.deepEqual([(await state()).own, (await state()).settings.off, browser.rules.dynamic.length], ["a", ["a.example", "localhost"], 2]);
});

const YT = ["https://*.youtube-nocookie.com/*", "https://*.youtube.com/*", "https://*.youtubekids.com/*"];
test("each of YouTube's sites is switched off for itself", async () => {
  const scripts = async off => {
    await change({off});
    return browser.scripts().filter(({id}) => id === "youtube").map(({matches, excludeMatches = []}) => [matches, excludeMatches])[0];
  };
  assert.deepEqual(await scripts(["m.youtube.com"]), [YT, ["*://*.m.youtube.com/*"]]);
  assert.deepEqual(await scripts(["www.youtube.com", "a.example"]), [YT, ["*://*.www.youtube.com/*"]]);
  assert.deepEqual(await scripts(["youtube-nocookie.com"]), [YT.slice(1), []]);
  assert.equal(await scripts(["youtube.com", "youtube-nocookie.com", "youtubekids.com"]), undefined);
  assert.deepEqual(await scripts([]), [YT, []]);
});

test("the way to a site by its address of numbers is one that browsers take", async () => {
  await change({off: ["[::1]", "192.0.2.1"]});
  assert.deepEqual(browser.scripts().find(({id}) => id === "counter").excludeMatches, ["*://*.192.0.2.1/*", "*://[::1]/*"]);
});

const refuse = async (tabId, url) => {
  browser.calls.tabs = {[tabId]: {id: tabId, url: "https://search.example/"}};
  chrome.webRequest.onErrorOccurred.fire({tabId, frameId: 0, type: "main_frame", url, error: "net::ERR_BLOCKED_BY_CLIENT"});
  await settled();
  const [, address = ""] = browser.calls.updated || [];
  delete browser.calls.updated;
  return address.split("?")[1];
};

test("the page that explains a refusal opens the site only once the browser lets it", async () => {
  const url = "https://www.bad.example/login?secret=1", ref = await refuse(5, url);
  await startWorker(browser);
  const page = await openPage("blocked", `?${ref}`, {id: 5});
  assert.equal(page.at("site").textContent, "www.bad.example");
  const allow = chrome.declarativeNetRequest.updateSessionRules;
  chrome.declarativeNetRequest.updateSessionRules = async () => { throw new Error("Internal error."); };
  await page.act("on");
  assert.deepEqual([page.went, /Internal error/.test(page.at("failed").textContent)], [[], true]);
  chrome.declarativeNetRequest.updateSessionRules = allow;
  await page.act("on");
  assert.deepEqual([page.went, browser.rules.session.length], [[url], 1]);
});

test("a reference goes with its tab and with time, and another tab cannot use it", async () => {
  const ref = await refuse(5, "https://bad.example/"), now = Date.now;
  const ask = tab => send({type: "refused", ref}, {url: "chrome-extension://plugin/blocked.html", tab: {id: tab}});
  assert.deepEqual([(await ask(5)).url, await ask(6)], ["https://bad.example/", undefined]);
  Date.now = () => now() + 3700000;
  assert.equal(await ask(5), undefined);
  Date.now = now;
  const next = await refuse(5, "https://bad.example/");
  assert.notEqual(next, ref);
  chrome.tabs.onRemoved.fire(5);
  await settled();
  assert.deepEqual(browser.session.refused, {});
  const page = await openPage("blocked", `?${next}`, {id: 5});
  assert.deepEqual([page.at("on").disabled, page.at("site").textContent], [true, "This page is too old"]);
});

test("the list that closes a site is named only where its rules come to that", async () => {
  const release = rules => Object.assign(browser.store, {release: {version: "20270101T000000Z", base: "b1", lists: {rulesets: []}, groups: []}, releaseRules: rules});
  const allow = {priority: 1, action: {type: "allow"}};
  assert.ok(await refuse(5, "https://bad.example/"));
  release({"malware-1": {disable: [], add: [{...allow, condition: {requestDomains: ["bad.example"], excludedRequestDomains: ["still.bad.example"]}}]}});
  assert.equal(await refuse(5, "https://bad.example/"), undefined, "a release lifted it");
  assert.ok(await refuse(5, "https://still.bad.example/"));
  release({"malware-1": {disable: [1], add: []}});
  assert.equal(await refuse(5, "https://bad.example/"), undefined, "a release took the rule away");
  release({});
  browser.store.own = {text: "", rules: [{...allow, priority: 4, condition: {requestDomains: ["worse.example"]}}], table};
  assert.equal(await refuse(5, "https://worse.example/"), undefined, "a person's own filter allows it");
});

test("a site that left one list is closed only while another that has it is on, and that one is named", async () => {
  const {declarative_net_request: {rule_resources: sets}, ...manifest} = chrome.runtime.getManifest(), rule = {priority: 1, action: {type: "allow"}, condition: {requestDomains: ["bad.example"]}};
  FILES["rules/adult-1"] = names("bad.example");
  chrome.runtime.getManifest = () => ({...manifest, declarative_net_request: {rule_resources: [...sets, {id: "adult-1", enabled: false}]}});
  await startWorker(browser);
  Object.assign(browser.store, {
    release: {version: "20270101T000000Z", base: "b1", lists: {rulesets: []}, groups: []}, releaseCosmetic: table, releasePopups: [], shape: null,
    releaseRules: {"malware-1": {disable: [], add: [], lift: {rule, still: {adult: ["bad.example"]}}}}
  });
  const listFor = async ref => (await send({type: "refused", ref}, {url: "chrome-extension://plugin/blocked.html", tab: {id: 5}}))?.list;
  await change({lists: {cookies: true}});
  assert.deepEqual(browser.rules.dynamic, [{...rule, id: 1000}]);
  assert.equal(await refuse(5, "https://bad.example/"), undefined, "no list that is on closes it");
  await change({lists: {adult: true}});
  assert.deepEqual(browser.rules.dynamic, []);
  assert.equal(await listFor(await refuse(5, "https://bad.example/")), "adult");
  await change({lists: {adult: false}});
  assert.deepEqual(browser.rules.dynamic, [{...rule, id: 1000}]);
  await change({lists: {malware: false}});
  assert.deepEqual(browser.rules.dynamic, [], "a list that is off lifts nothing");
});

test("the page that explains comes too where Chromium tried an http address with https first, and leads to the address that was asked for", async () => {
  const tab = {id: 5, url: undefined, pendingUrl: "http://www.bad.example/a"};
  browser.calls.tabs = {5: tab};
  chrome.tabs.get = async () => ({...tab});
  chrome.webRequest.onErrorOccurred.fire({tabId: 5, frameId: 0, type: "main_frame", url: "https://www.bad.example/a", error: "net::ERR_BLOCKED_BY_CLIENT"});
  /* What the browser does meanwhile: its own page of the refusal comes. */
  Object.assign(tab, {url: "http://www.bad.example/a", pendingUrl: undefined});
  await settled();
  const [, address = ""] = browser.calls.updated || [];
  assert.match(address, /blocked\.html\?/);
  assert.equal((await send({type: "refused", ref: address.split("?")[1]}, {url: address, tab: {id: 5}})).url, "http://www.bad.example/a");
});
