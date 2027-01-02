/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {test} from "node:test";
import {CosmeticTables} from "../src/lib/tables.js";
import {separate} from "../tools/cosmetic.mjs";
import {namesIn} from "../src/lib/names.js";
import {parseLine} from "../src/lib/filters.js";
import {fakeBrowser} from "./browser.mjs";

const tables = new CosmeticTables();
["##.adbox", "news.example##.promo"].forEach(line => tables.add(parseLine(line)));
const browser = fakeBrowser({cosmetic: separate(JSON.parse(JSON.stringify(tables))), popups: ["pop.example"], base: {base: "b1", groups: []}, update: {url: "", key: ""},
  "rules/malware-1": [{action: {type: "block"}, condition: {requestDomains: ["bad.example"]}}], "rules/malware-2": [{action: {type: "block"}, condition: {requestDomains: ["worse.example"]}}]});
await import("../src/background.js");

const settled = () => new Promise(done => setTimeout(done, 20));
const send = (message, sender) => new Promise(done => {
  const [kept] = chrome.runtime.onMessage.fire(message, sender, done);
  if (!kept)
    done("refused");
});
const own = {url: "chrome-extension://plugin/popup.html"};
const frame = (url, id = 1) => ({url, origin: new URL(url).origin, frameId: 0, tab: {id, url}});
const page = url => send({type: "page", url, host: new URL(url).hostname}, frame(url));

test("the scripts that go ahead of a page's own are registered at the start", async () => {
  chrome.runtime.onInstalled.fire({reason: "install"});
  await settled();
  assert.deepEqual(browser.scripts().map(({id, world, runAt}) => [id, world, runAt]), ["youtube", "counter"].map(id => [id, "MAIN", "document_start"]));
  const {js, matches, allFrames, matchOriginAsFallback, persistAcrossSessions} = browser.scripts()[1];
  assert.deepEqual([js, matches, allFrames, matchOriginAsFallback, persistAcrossSessions], [["counter.js", "counters.js"], ["http://*/*", "https://*/*"], true, true, true]);
  assert.equal(browser.scripts().flatMap(script => script.matches).length, 5, "a browser keeps every name it is given in each of its processes");
  assert.equal(browser.calls.registered, 2, "one call for YouTube, one for the counter-scripts");
  assert.equal(browser.calls.alarm, undefined, "no server is asked without an update address");
});

test("an install opens a page of the package, an update opens none", async () => {
  browser.calls.opened = [];
  chrome.runtime.onInstalled.fire({reason: "install"});
  chrome.runtime.onInstalled.fire({reason: "update"});
  await settled();
  assert.deepEqual(browser.calls.opened, ["chrome-extension://plugin/welcome.html"]);
});

test("a removal has a page only with the person's yes and, in Firefox, its consent to technical data", async () => {
  browser.calls.consent = ["technicalAndInteraction"];
  chrome.permissions.onAdded.fire();
  await settled();
  assert.equal(browser.calls.goodbye, "");
  await send({type: "share", share: true}, own);
  assert.equal(browser.calls.goodbye, "https://adblock.titer.network/goodbye?v=0");
  browser.calls.consent = ["none"];
  chrome.permissions.onRemoved.fire();
  await settled();
  assert.equal(browser.calls.goodbye, "");
  browser.calls.consent = ["technicalAndInteraction"];
  chrome.permissions.onAdded.fire();
  await settled();
  assert.equal(browser.calls.goodbye, "https://adblock.titer.network/goodbye?v=0");
  await send({type: "share", share: false}, own);
});

test("a page gets its style sheet in its own frame, out of the page's reach", async () => {
  assert.deepEqual(await page("https://news.example/"), {steps: [], generic: true, names: []});
  const {origin, target, css} = browser.calls.css.at(-1);
  assert.deepEqual([origin, target, css], ["USER", {tabId: 1, frameIds: [0]}, ".promo{display:none!important}\n"]);
});

test("a page loaded ahead of time is told from the one on show", async () => {
  const url = "https://news.example/next";
  await send({type: "page", url, host: "news.example"}, {...frame(url), documentId: "d2"});
  assert.deepEqual(browser.calls.css.at(-1).target, {tabId: 1, documentIds: ["d2"]});
});

test("a page cannot read or change settings", async () => {
  assert.equal(await send({type: "state"}, frame("https://news.example/")), "refused");
  assert.equal(await send({type: "change", settings: {off: ["x"]}}, frame("https://news.example/")), "refused");
  assert.equal(await send({type: "constructor"}, own), "refused");
});

test("a site can be switched off, with everything the plugin does there", async () => {
  const {settings} = await send({type: "state"}, own);
  await send({type: "change", settings: {...settings, off: ["news.example", "youtube.com"], lists: {...settings.lists, privacy: false}}}, own);
  assert.deepEqual(await page("https://www.news.example/"), {off: true});
  assert.deepEqual([...browser.rules.enabled], ["ads", "regional", "detection", "malware-1", "malware-2"]);
  assert.deepEqual(browser.rules.dynamic.map(({action, condition}) => [action.type, condition.requestDomains]),
    [["allowAllRequests", ["news.example", "youtube.com"]]]);
  assert.deepEqual(browser.scripts().map(({id, matches, excludeMatches}) => [id, matches.length, excludeMatches]),
    [["youtube", 2, undefined], ["counter", 2, ["*://*.news.example/*", "*://*.youtube.com/*"]]], "YouTube's other two sites are sites of their own");
  await send({type: "change", settings: {...settings, lists: {...settings.lists, detection: false}}}, own);
  assert.deepEqual(browser.scripts().map(({id}) => id), ["youtube"]);
  await send({type: "change", settings}, own);
  assert.deepEqual([browser.rules.dynamic.length, browser.scripts().length, browser.rules.enabled.size], [0, 2, 6]);
});

test("a restart leaves the scripts in place", async () => {
  const before = browser.scripts();
  chrome.runtime.onStartup.fire();
  await settled();
  assert.ok(browser.scripts().every((script, at) => script === before[at]));
});

test("the page is told what was blocked, the parent for a frame", async () => {
  const blocked = {tabId: 4, frameId: 9, parentFrameId: 2, url: "https://ads.example/f", error: "net::ERR_BLOCKED_BY_CLIENT"};
  chrome.webRequest.onErrorOccurred.fire({...blocked, type: "sub_frame"});
  chrome.webRequest.onErrorOccurred.fire({...blocked, type: "image"});
  chrome.webRequest.onErrorOccurred.fire({...blocked, type: "image", error: "net::ERR_TIMED_OUT"});
  assert.deepEqual(browser.calls.sent.map(([tab, message, {frameId}]) => [tab, message.type, frameId]), [[4, "blocked", 2], [4, "blocked", 9]]);
});

test("a tab an ad opened is closed, others stay", async () => {
  browser.calls.tabs = {1: {url: "https://news.example/"}, 2: {url: "https://www.pop.example/"}, 10: {pendingUrl: "https://go.pop.example/x"}, 11: {url: "https://pop.example/"}};
  chrome.tabs.onCreated.fire({id: 10, openerTabId: 1, pendingUrl: "https://go.pop.example/x"});
  chrome.tabs.onCreated.fire({id: 11, openerTabId: 1, pendingUrl: "about:blank"});
  chrome.tabs.onUpdated.fire(11, {url: "https://pop.example/"});
  chrome.tabs.onCreated.fire({id: 12, openerTabId: 1, pendingUrl: "https://shop.example/"});
  chrome.tabs.onCreated.fire({id: 13, pendingUrl: "https://pop.example/"});
  chrome.tabs.onCreated.fire({id: 14, openerTabId: 2, pendingUrl: "https://pop.example/"});
  await settled();
  assert.deepEqual(browser.calls.removed.sort(), [10, 11]);
});

test("a tab that a person opened is not taken for an ad's, though Chrome names the one before it as its opener", async () => {
  browser.calls.tabs = {1: {url: "https://news.example/"}};
  browser.calls.removed = [];
  for (const [id, pendingUrl] of [[15, "chrome://newtab/"], [16, "chrome://new-tab-page/"], [17, "about:newtab"], [18, "vivaldi://newtab/"]]) {
    chrome.tabs.onCreated.fire({id, openerTabId: 1, pendingUrl});
    chrome.tabs.onUpdated.fire(id, {url: "https://pop.example/"});
  }
  await settled();
  assert.deepEqual(browser.calls.removed, []);
});

test("a counter-script that the browser refuses leaves YouTube's in place, and the next start tries again", async () => {
  const {settle} = await import("../src/lib/apply.js");
  const all = browser.scripts().map(({id}) => id);
  await chrome.scripting.unregisterContentScripts({ids: all});
  browser.calls.refused = "counter";
  await assert.rejects(settle());
  assert.deepEqual(browser.scripts().map(({id}) => id), ["youtube"]);
  delete browser.calls.refused;
  await settle();
  assert.deepEqual(browser.scripts().map(({id}) => id), all);
});

test("the many counter-scripts of an older version give way to the one", async () => {
  const {settle} = await import("../src/lib/apply.js");
  await chrome.scripting.registerContentScripts(Array.from({length: 65}, (_, at) => ({id: `counter-${at}`, matches: [`*://*.site${at}.example/*`], js: ["counter.js", `counters/${at}.js`]})));
  await settle();
  assert.deepEqual(browser.scripts().map(({id}) => id), ["youtube", "counter"]);
});

test("two switches changed at once are both kept", async () => {
  const {settings: {lists: before}} = await send({type: "state"}, own);
  await Promise.all([{privacy: false}, {cookies: true}].map(lists => send({type: "change", settings: {lists}}, own)));
  assert.deepEqual((await send({type: "state"}, own)).settings.lists, {...before, privacy: false, cookies: true});
  await send({type: "change", settings: {lists: before}}, own);
});

test("changes made at the same time are carried out one after the other", async () => {
  browser.calls.wait = () => new Promise(done => setTimeout(done, Math.random() * 4));
  const answers = await Promise.all([["a.example"], ["b.example"], ["c.example"], []].map(off => send({type: "change", settings: {off}}, own)));
  delete browser.calls.wait;
  assert.deepEqual(answers, [undefined, undefined, undefined, undefined]);
  assert.deepEqual(browser.scripts().map(({excludeMatches}) => excludeMatches), [undefined, undefined]);
});

test("one changed setting leaves the others, and a wrong name of a site stops nothing", async () => {
  await send({type: "change", settings: {titer: "http://192.0.2.1:8080"}}, own);
  await send({type: "change", settings: {off: ["news.example", "*.shop.example"]}}, own);
  const {settings} = await send({type: "state"}, own);
  assert.equal(settings.titer, "http://192.0.2.1:8080");
  assert.deepEqual(browser.scripts().at(-1).excludeMatches, ["*://*.news.example/*"]);
  assert.deepEqual(namesIn("*.a.example, https://b.example/x\nb.example;.c.example a_b.example ***"), ["a.example", "b.example", "c.example", "a_b.example"]);
});

test("what a person hides stays hidden on that site and below it, until it is shown again", async () => {
  const css = async url => { browser.calls.css = []; await page(url); return browser.calls.css.map(call => call.css).join(""); };
  assert.equal(await send({type: "pick", tabId: 3}, own), null);
  assert.deepEqual(browser.calls.executed, {target: {tabId: 3}, files: ["picker.js"]});
  assert.equal(await send({type: "hide", selector: "#bar"}, frame("https://www.site.example/a")), undefined);
  assert.equal(browser.calls.css.at(-1).css, "#bar{display:none!important}\n");
  assert.match(await css("https://m.site.example/"), /#bar\{display:none/);
  assert.doesNotMatch(await css("https://news2.example/"), /#bar/);
  for (const selector of ["a{color:red}b", " ", null, "a:not(", "a[b", "a)", "a\\", "a".repeat(1001)])
    assert.match((await send({type: "hide", selector}, frame("https://www.site.example/"))).error, /not a selector/);
  assert.match((await send({type: "hide", selector: "p"}, {...frame("https://www.site.example/"), frameId: 2})).error, /not a selector/);
  assert.deepEqual((await send({type: "state"}, own)).settings.hidden, {"site.example": ["#bar"]});
  assert.equal(await send({type: "unhide", site: "site.example"}, frame("https://www.site.example/")), "refused");
  await send({type: "unhide", site: "site.example"}, own);
  assert.deepEqual((await send({type: "state"}, own)).settings.hidden, {});
});

test("a list that finds no room is switched off again with a word on it, and the others stay", async () => {
  browser.calls.full = "french";
  const {settings} = await send({type: "state"}, own);
  assert.match((await send({type: "change", settings: {lists: {...settings.lists, french: true, cookies: true}}}, own)).error, /no room.*french/);
  const {lists} = (await send({type: "state"}, own)).settings;
  assert.deepEqual([lists.french, lists.cookies, browser.rules.enabled.has("cookies"), browser.rules.enabled.has("ads")], [false, true, true, true]);
});

test("a settings file whose lists do not all fit is taken in, and the word on it says so", async () => {
  const {settings} = await send({type: "state"}, own);
  const {convertOwn} = await import("../src/lib/own.js"), empty = {text: "", ...await convertOwn("")};
  const {error} = await send({type: "load", own: empty, settings: {...settings, off: ["quiet.example"], lists: {...settings.lists, french: true}}}, own);
  assert.match(error, /^The settings were loaded.*no room.*french/);
  assert.deepEqual((await send({type: "state"}, own)).settings.off, ["quiet.example"]);
  await change({off: []});
});

test("at a start too, a list without room does not stay switched on in the settings", async () => {
  browser.rules.enabled.delete("french");
  const {settings} = await send({type: "state"}, own);
  browser.store.settings = {...settings, lists: {...settings.lists, french: true}};
  chrome.runtime.onStartup.fire();
  await settled();
  assert.equal((await send({type: "state"}, own)).settings.lists.french, false);
  assert.ok(browser.rules.enabled.has("ads"));
});

const change = settings => send({type: "change", settings}, own);

test("a pause lifts everything everywhere and leaves the switches as they are", async () => {
  await change({off: [], paused: true});
  assert.deepEqual(await page("https://news.example/"), {off: true});
  assert.deepEqual(browser.rules.dynamic.map(({id, action, condition}) => [id, action.type, Object.keys(condition).join() === "excludedResourceTypes" && !condition.excludedResourceTypes.includes("main_frame")]), [[1, "allow", true]]);
  assert.deepEqual(browser.scripts(), []);
  browser.calls.removed = [];
  chrome.tabs.onCreated.fire({id: 20, openerTabId: 1, pendingUrl: "https://pop.example/"});
  await settled();
  assert.deepEqual(browser.calls.removed, []);
  await change({paused: false});
  assert.deepEqual([browser.rules.dynamic, browser.scripts().length], [[], 2]);
});

test("a site that is switched off is so for its own background worker, whose requests belong to no page", async () => {
  await change({off: ["quiet.example"]});
  const [{priority, action, condition}, ...more] = browser.rules.session;
  assert.deepEqual([priority, action, condition.initiatorDomains, condition.tabIds, more], [100, {type: "allow"}, ["quiet.example"], [-1], []]);
  browser.rules.session = [];
  const {settle} = await import("../src/lib/apply.js");
  await settle();
  assert.equal(browser.rules.session.length, 1, "the browser forgets it when it closes");
  await change({off: []});
  assert.deepEqual(browser.rules.session, []);
});

test("a page loaded ahead of time is judged by its own address, not by that of the page on show", async () => {
  await change({off: ["quiet.example"]});
  const early = (url, shown) => send({type: "page", url, host: new URL(url).hostname}, {url, frameId: 7, documentLifecycle: "prerender", tab: {id: 1, url: shown}});
  assert.deepEqual(await early("https://quiet.example/", "https://news.example/"), {off: true});
  assert.equal((await early("https://news.example/", "https://quiet.example/")).off, undefined);
  await change({off: []});
});

test("the signal and the fingerprint script are there only while they are switched on", async () => {
  await change({signal: true, noise: true, off: ["quiet.example"]});
  const [, signal] = browser.rules.dynamic;
  assert.deepEqual(signal.action, {type: "modifyHeaders", requestHeaders: [{header: "sec-gpc", operation: "set", value: "1"}]});
  assert.equal(signal.priority, 99, "above the exceptions of the lists, which would drop it");
  for (const name of ["noise", "signal"]) {
    const {js, world, runAt, excludeMatches} = browser.scripts().find(({id}) => id === name);
    assert.deepEqual([js, world, runAt, excludeMatches.includes("*://*.quiet.example/*"), excludeMatches.includes("*://*.hcaptcha.com/*")], [[`${name}.js`], "MAIN", "document_start", true, name === "noise"]);
  }
  await change({signal: false, noise: false, off: []});
  assert.deepEqual([browser.rules.dynamic, browser.scripts().some(({id}) => ["noise", "signal"].includes(id))], [[], false]);
});

const table = {selectors: [".mine"], broad: [], generic: {}, hosts: {"mine.example": [0]}, lifted: {}, pages: [], never: []};
const block = name => ({priority: 2, action: {type: "block"}, condition: {requestDomains: [name]}});

test("own filters are at work at once, and those the browser refuses leave the ones before", async () => {
  assert.equal(await send({type: "own", own: {text: "a", rules: [block("x.example")], table}}, own), undefined);
  assert.deepEqual(browser.rules.dynamic, [{...block("x.example"), id: 10}]);
  await page("https://mine.example/");
  assert.match(browser.calls.css.at(-1).css, /\.mine/);
  assert.equal((await send({type: "state"}, own)).own, "a");
  const far = {...block("x.example"), action: {type: "redirect", redirect: {url: "https://elsewhere.example/"}}};
  assert.match((await send({type: "own", own: {text: "b", rules: [far], table}}, own)).error, /does more/);
  browser.calls.limit = 1;
  assert.match((await send({type: "own", own: {text: "c", rules: [block("y.example"), block("z.example")], table}}, own)).error, /too many/);
  browser.calls.limit = 5000;
  assert.deepEqual([(await send({type: "state"}, own)).own, browser.rules.dynamic], ["a", [{...block("x.example"), id: 10}]]);
  assert.equal(await send({type: "own", own: {text: "d", rules: [], table}}, frame("https://news.example/")), "refused");
  await send({type: "own", own: {text: "", rules: [], table: {...table, selectors: [], hosts: {}}}}, own);
  assert.deepEqual(browser.rules.dynamic, []);
});

test("the menu and the keyboard switch a site over", async () => {
  const off = async () => (await send({type: "state"}, own)).settings.off;
  await send({type: "switchSite", url: "https://www.a.example/x"}, own);
  assert.deepEqual(await off(), ["a.example"]);
  await send({type: "switchSite", url: "https://m.a.example/x"}, own);
  assert.deepEqual(await off(), []);
  await send({type: "switchSite", url: "chrome://settings/"}, own);
  assert.deepEqual(await off(), []);
  chrome.commands.onCommand.fire("switch-site", {id: 7, url: "https://b.example/"});
  await settled();
  assert.deepEqual([await off(), browser.calls.reloaded], [["b.example"], 7]);
  chrome.contextMenus.onClicked.fire({}, {id: 8});
  await settled();
  assert.deepEqual(browser.calls.executed.target, {tabId: 8});
  await change({off: []});
});

test("a site closed by a list of names is explained, and can be opened until the browser closes", async () => {
  const refused = (url, more) => chrome.webRequest.onErrorOccurred.fire({tabId: 5, frameId: 0, type: "main_frame", url, error: "net::ERR_BLOCKED_BY_CLIENT", ...more});
  browser.calls.tabs = {5: {url: "https://search.example/"}};
  refused("https://www.worse.example/login?a=1");
  await settled();
  const [id, address] = browser.calls.updated, ref = address.split("?")[1], here = {...own, url: address, tab: {id: 5}};
  assert.deepEqual([id, address.split("?")[0], /^[0-9a-f-]{36}$/.test(ref)], [5, "chrome-extension://plugin/blocked.html", true], "the address names no site");
  assert.deepEqual(await send({type: "refused", ref}, here), {list: "malware", url: "https://www.worse.example/login?a=1"});
  delete browser.calls.updated;
  browser.calls.tabs = {5: {url: address}};
  browser.calls.back = [];
  refused("https://www.worse.example/login?a=1");
  await settled();
  assert.deepEqual([browser.calls.back, browser.calls.updated], [[5], undefined], "Back from the explanation leads out");
  delete browser.calls.back;
  refused("https://www.worse.example/login?a=1");
  await settled();
  assert.equal(browser.calls.updated[1], address, "where there is no page before, it is explained again");
  delete browser.calls.updated;
  refused("https://by-another-plugin.example/");
  refused("https://bad.example/", {tabId: -1});
  refused("https://bad.example/", {frameId: 9, documentLifecycle: "prerender"});
  await settled();
  assert.equal(browser.calls.updated, undefined, "a page loaded ahead of time leaves the open one alone");
  refused("https://bad.example/");
  browser.calls.tabs = {5: {url: "https://search.example/", pendingUrl: "https://elsewhere.example/"}};
  await settled();
  assert.equal(browser.calls.updated, undefined, "nor is a person called back who has gone on");
  browser.calls.tabs = {5: {url: "https://www.worse.example/login"}};
  for (const [message, sender] of [[{}, here], [{ref: "x"}, here], [{ref: "constructor"}, here], [{url: "https://www.worse.example/"}, here], [{ref}, {...here, tab: {id: 6}}], [{ref}, own]])
    assert.match((await send({type: "openAnyway", ...message}, sender)).error, /too old/);
  assert.deepEqual(browser.rules.session, []);
  for (let times = 0; times < 2; times++)
    assert.deepEqual(await send({type: "openAnyway", ref}, here), {url: "https://www.worse.example/login?a=1"});
  assert.ok(browser.rules.session.every(rule => rule.id > 100), "not a number of the plugin's other rules");
  assert.deepEqual(browser.rules.session.map(({priority, action, condition}) => [priority, action.type, condition.requestDomains]), [[1, "allow", ["www.worse.example"]]]);
  refused("https://www.worse.example/login", {error: "NS_ERROR_ABORT"});
  await settled();
  assert.equal(browser.calls.updated, undefined, "opened anyway, another reason to fail is not explained as the list");
  assert.equal(await send({type: "openAnyway", ref}, frame("https://bad.example/")), "refused");
  browser.calls.tabs = {5: {url: "https://search.example/", incognito: true}};
  refused("https://bad.example/");
  await settled();
  assert.equal(browser.calls.updated, undefined, "Chrome shows no page of a plugin in a private window");
});

test("the menu learns that a person took the access to the sites away", async () => {
  const access = async () => (await new Promise(done => chrome.runtime.onMessage.fire({type: "state"}, {url: "chrome-extension://plugin/popup.html"}, done))).access;
  assert.equal(await access(), true);
  browser.calls.noAccess = true;
  assert.equal(await access(), false);
  delete browser.calls.noAccess;
});

test("a no takes the page after a removal back even when nothing can be written", async () => {
  await send({type: "share", share: true}, own);
  const goodbyes = [], {set} = chrome.storage.local, before = chrome.runtime.setUninstallURL;
  chrome.runtime.setUninstallURL = async url => { goodbyes.push(url); };
  chrome.storage.local.set = async () => { throw new Error("disk full"); };
  assert.match((await send({type: "share", share: false}, own)).error, /disk full/);
  Object.assign(chrome.storage.local, {set});
  assert.equal(goodbyes[0], "");
  await send({type: "share", share: false}, own);
  assert.equal(goodbyes.at(-1), "");
  chrome.runtime.setUninstallURL = before;
});

test("a tab that went on to another page while the lists were asked is not closed", async () => {
  browser.calls.tabs = {1: {id: 1, url: "https://news.example/"}, 40: {id: 40, url: "https://pop.example/"}, 41: {id: 41, url: "https://shop.example/"}};
  chrome.tabs.onCreated.fire({id: 40, openerTabId: 1, pendingUrl: "https://pop.example/"});
  chrome.tabs.onCreated.fire({id: 41, openerTabId: 1, pendingUrl: "https://pop.example/"});
  await settled();
  assert.deepEqual([browser.calls.removed.includes(40), browser.calls.removed.includes(41)], [true, false]);
});

test("a page that is still open after blocking was switched off gets no more style sheets", async () => {
  const names = () => send({type: "names", names: [".ad-late"]}, frame("https://www.site.example/")), {length} = browser.calls.css;
  await change({paused: true});
  assert.equal(await names(), undefined);
  assert.equal(browser.calls.css.length, length);
  await change({paused: false});
});
