/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {beforeEach, mock, test} from "node:test";
import {fakeBrowser} from "./browser.mjs";

const browser = fakeBrowser({base: {base: "b1", groups: []}, update: {url: "", key: ""}, cosmetic: {}, popups: []});
const packaged = globalThis.fetch;
let reports = [], status = 204, hold = null;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith("https://"))
    return packaged(url);
  reports.push([url, JSON.parse(options.body), options.credentials]);
  if (hold)
    await new Promise((done, stop) => {
      hold.push(done);
      options.signal.addEventListener("abort", () => { aborted++; stop(options.signal.reason); });
    });
  return new Response(null, {status});
};
mock.timers.enable({apis: ["Date", "setTimeout"], now: new Date(2026, 11, 28, 12)});
await import("../src/background.js");
const {readCounts, report} = await import("../src/lib/counts.js");

let aborted = 0;
const own = {url: "chrome-extension://plugin/options.html"};
const send = message => new Promise(done => chrome.runtime.onMessage.fire(message, own, done));
const rest = async () => {
  for (let i = 0; i < 50; i++)
    await Promise.resolve();
};
async function block(times, error = "net::ERR_BLOCKED_BY_CLIENT") {
  for (let i = 0; i < times; i++)
    chrome.webRequest.onErrorOccurred.fire({tabId: -1, frameId: 0, type: "script", url: `https://ads.example/${i}`, error});
  mock.timers.tick(2000);
  await rest();
}

beforeEach(() => {
  Object.keys(browser.store).forEach(name => delete browser.store[name]);
  delete browser.calls.consent;
  browser.calls.opened = [];
  browser.calls.tabs = Object.fromEntries([1, 3, 4].map(id => [id, {id, incognito: false}]));
  delete browser.calls.windows;
  hold = null;
  reports = [];
  status = 204;
  mock.timers.setTime(new Date(2026, 11, 28, 12).getTime());
});

test("every blocked request is counted, other failures are not, and a new day starts at none", async () => {
  await block(3);
  await block(2, "net::ERR_TIMED_OUT");
  assert.deepEqual(await readCounts(), {today: 3, total: 3, since: "2026-12-28"});
  mock.timers.setTime(new Date(2026, 11, 29, 0, 1).getTime());
  assert.deepEqual(await readCounts(), {today: 0, total: 3, since: "2026-12-28"});
  await block(1);
  assert.deepEqual(await readCounts(), {today: 1, total: 4, since: "2026-12-28"});
});

test("a request that Firefox makes ahead of time and again counts once, in another frame it counts", async () => {
  for (const frameId of [0, 0, 3])
    chrome.webRequest.onErrorOccurred.fire({tabId: 1, frameId, type: "script", url: "https://ads.example/a.js", error: "NS_ERROR_ABORT"});
  await block(1);
  assert.equal((await readCounts()).total, 3);
});

test("after an install and after an update nothing is sent and no page of titer opens at a removal, until a person switches it on", async () => {
  chrome.runtime.onInstalled.fire({reason: "install"});
  await block(5);
  await report();
  assert.deepEqual([browser.calls.opened, browser.calls.goodbye, reports], [["chrome-extension://plugin/welcome.html"], "", []]);
  assert.equal((await send({type: "state"})).sharing, false);
  await send({type: "share", share: true});
  await block(2);
  await report();
  assert.equal(browser.calls.goodbye, "https://adblock.titer.network/goodbye?v=0");
  assert.deepEqual(reports, [["https://adblock.titer.network/report", {version: "0", blocked: 2}, "omit"]], "what was blocked before the yes is not in it");
  await send({type: "share", share: false});
  assert.equal(browser.calls.goodbye, "");
});

test("the old default is no yes: an update ends what it sent, while an answer that was given stays", async () => {
  const updated = async stored => {
    Object.keys(browser.store).forEach(name => delete browser.store[name]);
    Object.assign(browser.store, stored, {counts: {day: "2026-12-28", today: 9, total: 9, unsent: 9, sent: "", since: "2026-12-20"}});
    browser.calls.goodbye = "https://adblock.titer.network/goodbye?v=0";
    reports = [];
    chrome.runtime.onInstalled.fire({reason: "update"});
    await rest();
    await report();
    return [(await send({type: "state"})).sharing, browser.calls.goodbye !== "", reports.length, (await readCounts()).total];
  };
  assert.deepEqual(await updated({}), [false, false, 0, 9]);
  assert.deepEqual(await updated({settings: {share: null}}), [false, false, 0, 9], "as versions up to 0.5.2 kept it");
  assert.deepEqual(await updated({share: false}), [false, false, 0, 9]);
  assert.deepEqual(await updated({settings: {share: true}}), [true, true, 1, 9]);
  assert.deepEqual(await updated({share: true}), [true, true, 1, 9]);
});

test("the blocked requests are counted for the person alike, whether the numbers are sent or not", async () => {
  await block(3);
  await send({type: "share", share: true});
  await block(3);
  assert.deepEqual(await readCounts(), {today: 6, total: 6, since: "2026-12-28"});
});

test("a no is kept, and the switch in the settings stops what was allowed", async () => {
  await send({type: "share", share: false});
  await report();
  await send({type: "share", share: true});
  await block(4);
  await send({type: "share", share: false});
  await report();
  await send({type: "share", share: true});
  await report();
  assert.deepEqual(reports.map(([, body]) => body.blocked), [0]);
});

test("in Firefox its own answer alone is not enough, and without it the switch is not either", async () => {
  browser.calls.consent = ["technicalAndInteraction"];
  await report();
  assert.equal((await send({type: "state"})).sharing, false, "the box may have been ticked at the install by itself");
  await send({type: "share", share: true});
  browser.calls.consent = ["none"];
  await report();
  assert.deepEqual([(await send({type: "state"})).sharing, reports.length], [false, 0]);
  browser.calls.consent = ["technicalAndInteraction"];
  await report();
  assert.equal(reports.length, 1);
  await send({type: "share", share: false});
  mock.timers.setTime(new Date(2026, 11, 29, 12).getTime());
  await report();
  assert.equal(reports.length, 1);
});

test("one report a day, and one that did not arrive is made again with the whole number", async () => {
  await send({type: "share", share: true});
  await block(2);
  status = 503;
  await report();
  await block(1);
  status = 204;
  await report();
  await block(7);
  await report();
  mock.timers.setTime(new Date(2026, 11, 29, 12).getTime());
  await report();
  assert.deepEqual(reports.map(([, body]) => body.blocked), [2, 3, 7]);
});

const blocked = (tabId, url) => chrome.webRequest.onErrorOccurred.fire({tabId, frameId: 0, type: "script", url, error: "net::ERR_BLOCKED_BY_CLIENT"});
const asked = (tabId, more) => chrome.webRequest.onBeforeRequest.fire({tabId, frameId: 0, type: "main_frame", url: "https://any.example/", timeStamp: Date.now() + 1, ...more});
const arrived = (tabId, host, more) => chrome.runtime.onMessage.fire({type: "page", url: `https://${host}/`, host},
  {url: `https://${host}/`, frameId: 0, tab: {id: tabId, url: `https://${host}/`}, ...more}, () => null);
const listed = tabId => send({type: "blocked", tabId});

test("the menu learns what was blocked on the page in its tab, and a new page starts at none", async () => {
  asked(3);
  arrived(3, "news.example");
  blocked(3, "https://ads.example/1");
  blocked(3, "https://ads.example/1");
  blocked(3, "https://ads.example/2");
  blocked(4, "https://other.example/1");
  assert.deepEqual(await listed(3), [["ads.example", 2]]);
  blocked(3, "https://stats.example/1");
  chrome.tabs.onUpdated.fire(3, {status: "loading"});
  arrived(3, "frame.example", {frameId: 5});
  asked(3, {documentLifecycle: "prerender", frameId: 7});
  arrived(3, "soon.example", {documentLifecycle: "prerender"});
  const all = [["ads.example", 2], ["stats.example", 1]];
  assert.deepEqual(await listed(3), all, "neither a frame nor a page loaded ahead of time empties it");
  asked(3);
  assert.deepEqual(await listed(3), all, "a link that turns into a download leaves the page");
  asked(3);
  blocked(3, "https://early.example/1");
  chrome.tabs.onUpdated.fire(3, {url: "https://next.example/"});
  arrived(3, "next.example");
  assert.deepEqual(await listed(3), [["early.example", 1]], "what was blocked before the page told that it is there");
  chrome.tabs.onUpdated.fire(3, {url: "https://worker.example/"});
  assert.deepEqual(await listed(3), [], "a page without a request, from a site's own worker or kept by the browser");
  asked(3);
  arrived(3, "worker.example");
  blocked(3, "https://ads.example/3");
  asked(3);
  arrived(3, "worker.example");
  assert.deepEqual(await listed(3), [], "the same page loaded again");
  blocked(3, "https://ads.example/3");
  assert.deepEqual(await listed(3), [["ads.example", 1]], "with the same ad");
  for (let i = 0; i < 3; i++) {
    mock.timers.tick(3000);
    const timeStamp = Date.now() - 5;
    arrived(3, "worker.example");
    asked(3, {timeStamp});
    blocked(3, "https://ads.example/3");
    assert.deepEqual(await listed(3), [["ads.example", 1]], "Firefox tells of a quick page before it tells of its request");
  }
  mock.timers.tick(2000);
  await rest();
  const kept = async () => (await chrome.storage.session.get("pages")).pages.map(([tabId, page]) => [tabId, page]);
  assert.deepEqual((await kept()).find(([tabId]) => tabId === 4), [4, {names: [["other.example", 1]]}]);
  chrome.tabs.onRemoved.fire(4);
  await rest();
  mock.timers.tick(2000);
  await rest();
  assert.deepEqual([await listed(4), (await kept()).some(([tabId]) => tabId === 4)], [[], false]);
  assert.ok(!JSON.stringify(browser.store).includes("ads.example"), "names are kept for this run of the browser only");
});

test("a worker that was stopped goes on with what it had kept", async () => {
  await chrome.storage.session.set({pages: [[8, {names: [["ads.example", 2]], next: [["b.example", 1]]}]]});
  const {blockedIn, blockedOn, pageArrived} = await import("../src/lib/tabs.js?again");
  blockedIn(8, "b.example");
  assert.deepEqual(await blockedOn(8), [["ads.example", 2], ["b.example", 2]]);
  pageArrived(8, "c.example");
  assert.deepEqual(await blockedOn(8), [["b.example", 2]]);
});

test("what was blocked while sharing was off is not reported, though it is counted a moment later", async () => {
  await send({type: "share", share: false});
  for (let at = 0; at < 3; at++)
    blocked(-1, `https://ads.example/${at}`);
  await send({type: "share", share: true});
  blocked(-1, "https://ads.example/after");
  mock.timers.tick(2000);
  await rest();
  await report();
  assert.deepEqual([reports.map(([, body]) => body.blocked), (await readCounts()).total], [[1], 4]);
});

test("the same holds for the consent that Firefox keeps itself", async () => {
  await send({type: "share", share: true});
  browser.calls.consent = ["none"];
  await rest();
  blocked(-1, "https://ads.example/1");
  browser.calls.consent = ["technicalAndInteraction"];
  chrome.permissions.onAdded.fire({permissions: [], origins: [], data_collection: ["technicalAndInteraction"]});
  blocked(-1, "https://ads.example/2");
  mock.timers.tick(2000);
  await rest();
  await report();
  assert.deepEqual([reports.map(([, body]) => body.blocked), (await readCounts()).total], [[1], 2]);
});

test("a no stops a report on its way, and nothing of it comes later", async () => {
  await send({type: "share", share: true});
  await block(5);
  hold = [];
  aborted = 0;
  const sent = report().catch(error => error.name);
  await rest();
  assert.deepEqual(await readCounts(), {today: 5, total: 5, since: "2026-12-28"}, "the numbers do not wait for the server");
  await send({type: "share", share: false});
  assert.deepEqual([await sent, aborted], ["AbortError", 1]);
  hold = null;
  await report();
  await send({type: "share", share: true});
  await report();
  assert.deepEqual(reports.map(([, body]) => body.blocked), [5, 0]);
});

test("what is blocked during a report is in the next one", async () => {
  await send({type: "share", share: true});
  await block(5);
  hold = [];
  const sent = report();
  await rest();
  await block(2);
  hold.forEach(done => done());
  await sent;
  hold = null;
  mock.timers.setTime(new Date(2026, 11, 29, 12).getTime());
  await report();
  assert.deepEqual(reports.map(([, body]) => body.blocked), [5, 2]);
});

test("a private window leaves nothing in the numbers", async () => {
  browser.calls.tabs = {21: {id: 21, incognito: true}, 23: {id: 23, incognito: false}};
  blocked(21, "https://ads.example/1");
  blocked(23, "https://ads.example/2");
  chrome.webRequest.onErrorOccurred.fire({tabId: -1, incognito: true, frameId: 0, type: "script", url: "https://ads.example/3", error: "NS_ERROR_ABORT"});
  chrome.tabs.onCreated.fire({id: 9, incognito: true});
  blocked(9, "https://ads.example/4");
  blocked(77, "https://ads.example/of-a-tab-that-is-gone");
  await block(0);
  assert.equal((await readCounts()).total, 1);
  browser.calls.windows = [{incognito: true}];
  await block(2);
  assert.equal((await readCounts()).total, 1, "of a worker's request Chrome does not say whether it is private");
  chrome.webRequest.onErrorOccurred.fire({tabId: -1, frameId: 0, type: "script", url: "https://ads.example/worker", error: "net::ERR_BLOCKED_BY_CLIENT"});
  browser.calls.windows = [{incognito: false}];
  await block(0);
  assert.equal((await readCounts()).total, 1, "the window was open when it was blocked");
  await block(2);
  assert.equal((await readCounts()).total, 3);
  assert.ok(!JSON.stringify(browser.store).includes("ads.example"));
});

test("in a pause, and on a site where blocking is off, other plugins' work is not counted", async () => {
  await send({type: "change", settings: {paused: true}});
  await block(2);
  assert.equal((await readCounts()).total, 0);
  await send({type: "change", settings: {paused: false, off: ["news.example"]}});
  asked(3);
  arrived(3, "www.news.example");
  await rest();
  blocked(3, "https://ads.example/1");
  asked(4);
  arrived(4, "other.example");
  await rest();
  blocked(4, "https://ads.example/2");
  await block(0);
  assert.equal((await readCounts()).total, 1);
  await send({type: "change", settings: {off: []}});
});

test("a page with very many names keeps its sum over a restart of the worker", async () => {
  const {blockedIn, blockedOn, pageArrived} = await import("../src/lib/tabs.js?many");
  await pageArrived(8, "a.example");
  for (let at = 0; at < 260; at++)
    await blockedIn(8, `n${at}.example`);
  mock.timers.tick(1000);
  await rest();
  const {pages} = await chrome.storage.session.get("pages");
  assert.ok(pages.find(([id]) => id === 8)[1].names.length <= 201);
  const later = await import("../src/lib/tabs.js?later");
  for (const {blockedOn: listOf} of [{blockedOn}, later])
    assert.equal((await listOf(8)).reduce((sum, [, count]) => sum + count, 0), 260);
});

test("a report leaves without the address of the plugin, which is another one in every Firefox", async () => {
  await send({type: "share", share: true});
  hold = [];
  const sent = report();
  await rest();
  const [{action, condition, priority}, ...more] = browser.rules.session;
  assert.ok(priority > 100, "above a pause, whose rule would let the request go as it is");
  assert.deepEqual([more, action], [[], {type: "modifyHeaders", requestHeaders: [{header: "origin", operation: "remove"}]}]);
  assert.deepEqual([condition.urlFilter, condition.tabIds], ["|https://adblock.titer.network/report|", [-1]]);
  hold.forEach(done => done());
  await sent;
  assert.deepEqual([reports.length, browser.rules.session], [1, []]);
});

test("where the browser does not take the address off, nothing is sent", async () => {
  await send({type: "share", share: true});
  browser.calls.noSession = true;
  await assert.rejects(report(), /no session rules/);
  delete browser.calls.noSession;
  assert.deepEqual(reports, []);
  await report();
  assert.equal(reports.length, 1);
});

test("only the latest tabs are kept, and of each only so many names", async () => {
  const {blockedIn, blockedOn, pageArrived} = await import("../src/lib/tabs.js?few");
  for (let id = 100; id < 145; id++)
    await pageArrived(id, "a.example");
  await blockedIn(100, "old.example");
  await blockedIn(144, "new.example");
  mock.timers.tick(1000);
  await rest();
  assert.deepEqual([await blockedOn(100), await blockedOn(144)], [[], [["new.example", 1]]]);
});
