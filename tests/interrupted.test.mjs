/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * An update of the lists that fails or is cut off at any point, and a server that does not behave.
 */
import assert from "node:assert/strict";
import {createHash, generateKeyPairSync, sign} from "node:crypto";
import {beforeEach, test} from "node:test";
import {fakeBrowser} from "./browser.mjs";
import {openPage, send, settled, startWorker} from "./worker.mjs";

const {publicKey, privateKey} = generateKeyPairSync("ed25519"), raw = publicKey.export({type: "spki", format: "der"}).subarray(-32);
const signify = bytes => `untrusted comment: test\n${Buffer.concat([Buffer.from("Ed"), createHash("sha256").update(raw).digest().subarray(0, 8), bytes]).toString("base64")}\n`;
const block = (name, more) => ({priority: 1, action: {type: "block"}, condition: {requestDomains: [name], ...more}});
const table = selector => ({selectors: [selector], broad: [0], generic: {}, hosts: {}, lifted: {}, pages: []});
const FILES = {
  base: {base: "b1", groups: []}, lists: {rulesets: [{id: "ads", filters: 1, lists: [{title: "Ads", date: new Date().toISOString().slice(0, 10)}]}]}, update: {url: "https://lists.example/current", key: signify(raw)}, youtube: {members: ["oldAds"]}, cosmetic: table(".packaged"), popups: [], other: {},
  "rules/ads": [1, 2, 3, 4].map(id => ({...block(`old${id}.example`), id})), "rules/privacy": [1, 2].map(id => ({...block(`track${id}.example`), id}))
};
const FIRST = "20270101T000000Z", SECOND = "20270102T000000Z";
const contents = (name, off, more) => ({
  rules: {base: "b1", lists: {ads: {disable: [off], add: [block(`${name}.example`)]}, privacy: {disable: [off === 1 ? 2 : 1], add: [block(`${name}-too.example`)]}}},
  cosmetic: {...table(`.${name}`), groups: {}}, popups: [`${name}.example`], youtube: {members: [name]}, lists: {rulesets: [{id: "ads", filters: 1, lists: [{title: "Ads", date: "2026-12-29"}]}]}, ...more
});

function made(version, content) {
  const files = {}, manifest = {format: 1, version, files: {}};
  for (const [name, value] of Object.entries(content)) {
    const bytes = Buffer.from(JSON.stringify(value));
    files[`browser/${name}.json`] = bytes;
    manifest.files[`browser/${name}.json`] = {bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")};
  }
  files["manifest.json"] = Buffer.from(JSON.stringify(manifest));
  files["manifest.json.sig"] = Buffer.from(signify(sign(null, files["manifest.json"], privateKey)));
  return files;
}

let browser, packaged;

/* `answer` may give another response for a name than the file. */
function serve(files, answer = () => undefined) {
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith("https:"))
      return packaged(url);
    const name = String(url).replace("https://lists.example/current/b1/", "");
    return await answer(name, options) || (name in files ? new Response(files[name]) : new Response("", {status: 404}));
  };
}

async function begin() {
  browser = fakeBrowser(FILES);
  packaged = globalThis.fetch;
  serve({});
  await startWorker(browser);
  chrome.runtime.onInstalled.fire({reason: "install"});
  await settled();
}

const update = () => send({type: "update"}), state = () => send({type: "state"});
const css = async () => {
  browser.calls.css = [];
  await send({type: "page", url: "https://news.example/", host: "news.example"}, {url: "https://news.example/", frameId: 0, tab: {id: 1, url: "https://news.example/", incognito: false}});
  return browser.calls.css.map(call => call.css).join("");
};

/* All that a release is, as the browser and the pages have it. */
const doing = async () => structuredClone({
  dynamic: browser.rules.dynamic, off: Object.fromEntries(["ads", "privacy"].map(id => [id, [...browser.rules.disabled[id] || []].sort()])),
  scripts: browser.scripts().map(script => ({...script})).sort((one, other) => one.id < other.id ? -1 : 1), css: await css(), shape: browser.store.shape, release: (await state()).lists.release
});

beforeEach(begin);

test("an update cut off at any point leaves the release before it or the new one, never something between", async () => {
  serve(made(FIRST, contents("first", 3)));
  await update();
  const before = await doing();
  serve(made(SECOND, contents("second", 4)));
  await update();
  const after = await doing();
  assert.equal(before.dynamic.length, after.dynamic.length, "as many rules, but others");
  assert.deepEqual([before.release, after.release], [FIRST, SECOND]);
  for (let last = 0, stopped = "-"; stopped; last++) {
    await begin();
    serve(made(FIRST, contents("first", 3)));
    await update();
    let at = 0, tell;
    stopped = "";
    const cut = new Promise(done => { tell = done; });
    browser.calls.fault = (name, stage) => {
      if (!stopped && at++ !== last)
        return undefined;
      stopped ||= `${stage} ${name}, change ${last}`;
      tell();
      return new Promise(() => null);
    };
    serve(made(SECOND, contents("second", 4)));
    await Promise.race([update(), cut]);
    await settled(25);
    delete browser.calls.fault;
    serve({});
    await startWorker(browser);
    const now = await doing();
    assert.deepEqual(now, now.release === FIRST ? before : after, stopped);
    assert.ok((await state()).protection.ok, stopped);
    if (!stopped)
      assert.ok(last > 8, `${last} steps`);
  }
});

test("an update that fails at any call leaves the release before it, and personal rules and sites", async () => {
  serve(made(FIRST, contents("first", 3)));
  await update();
  await send({type: "own", own: {text: "a", rules: [{...block("mine.example"), priority: 2}], table: {...table(".mine"), never: []}}});
  await send({type: "change", settings: {off: ["quiet.example"], signal: true}});
  const before = await doing(), {settings} = await state();
  serve(made(SECOND, contents("second", 4)));
  for (let last = 0, failed = true; failed; last++) {
    let at = 0;
    failed = false;
    browser.calls.fault = (name, stage) => {
      if (["store", "remove"].includes(name) || at++ !== last)
        return;
      failed = true;
      throw new Error(`Internal error ${stage} ${name}.`);
    };
    const answer = await update();
    delete browser.calls.fault;
    if (!failed)
      return assert.equal(answer.version, SECOND);
    assert.deepEqual([answer.kind, /Internal error/.test(answer.error)], ["browser", true]);
    assert.deepEqual([await doing(), (await state()).settings, (await state()).protection.ok], [before, settings, true], answer.error);
  }
  return undefined;
});

test("rules that were changed behind the plugin's back are put right at the next start", async () => {
  serve(made(FIRST, contents("first", 3)));
  await update();
  const before = await doing();
  browser.rules.dynamic = browser.rules.dynamic.map(rule => ({...rule, condition: {requestDomains: ["wrong.example"]}}));
  browser.rules.disabled.ads = [1, 2];
  chrome.runtime.onStartup.fire();
  await settled();
  assert.deepEqual(await doing(), before);
});

test("a start changes nothing where everything is in place", async () => {
  serve(made(FIRST, contents("first", 3)));
  await update();
  const calls = [];
  browser.calls.fault = name => { calls.push(name); };
  chrome.runtime.onStartup.fire();
  await settled();
  assert.deepEqual(calls.filter(name => !["store", "remove"].includes(name)), []);
});

test("a packaged rule stays where the browser cannot take the one that replaces it, a rule that only goes is off", async () => {
  const replaced = {...contents("first", 3)};
  replaced.rules.lists.ads = {disable: [1, 3], add: [block("old1.example", {responseHeaders: [{header: "x-ads"}]}), block("fine.example")]};
  serve(made(FIRST, replaced));
  await update();
  assert.deepEqual(browser.rules.disabled.ads, [3]);
  assert.deepEqual(browser.rules.dynamic.map(({condition}) => condition.requestDomains[0]), ["fine.example", "first-too.example"]);
});

test("a packaged rule stays too where what replaces it looks otherwise, and what was left out is told", async () => {
  const headers = {responseHeaders: [{header: "x-ads"}]}, on = (id, condition, type = "block") => ({id, priority: 2, action: {type}, condition});
  const old = [on(1, {urlFilter: "/old.js"}), on(2, {urlFilter: "/other/path"}), on(3, {urlFilter: "||ads.example/a/"}), on(4, {urlFilter: "||ads.example/b/"}, "allow"),
    on(5, {requestDomains: ["shop.example"], resourceTypes: ["script"]}), on(6, {regexFilter: "^banner[0-9]+x"}), on(7, {regexFilter: "track(er)?"})];
  const cases = [
    [{urlFilter: "/new.js", ...headers}, [2, 3, 4, 5, 6, 7]], [{regexFilter: `^https:\\/\\/ads\\.example\\/${"x".repeat(50)}`}, [1, 2, 4, 5, 6, 7]],
    [{urlFilter: "||shop.example/x^", ...headers}, [1, 2, 3, 4, 6, 7]], [{urlFilter: "/unlike-all-others^", ...headers}, [1, 2, 3, 4, 5, 6, 7]],
    [{regexFilter: `^banner[0-9]+${"y".repeat(50)}`}, [1, 2, 3, 4, 5, 7]]
  ];
  for (const [at, [condition, off]] of cases.entries()) {
    browser = fakeBrowser({...FILES, "rules/ads": old});
    packaged = globalThis.fetch;
    await startWorker(browser);
    const next = contents("first", 3);
    next.rules.lists = {ads: {disable: [1, 2, 3, 4, 5, 6, 7], add: [{priority: 2, action: {type: "block"}, condition}]}};
    serve(made(FIRST, next));
    await update();
    assert.deepEqual([browser.rules.disabled.ads, browser.rules.dynamic, (await state()).lists.unused], [off, [], 1], `case ${at}`);
  }
  await send({type: "change", settings: {lists: {ads: false}}});
  assert.equal((await state()).lists.unused, 0, "nothing is missing of a list that is off");
});

test("a rule that only the other browser has is not switched off here", async () => {
  browser = fakeBrowser({...FILES, other: {ads: [{...block("elsewhere.example"), id: 9}]}});
  packaged = globalThis.fetch;
  await startWorker(browser);
  const next = contents("first", 3);
  next.rules.lists = {ads: {disable: [2, 9], add: []}};
  serve(made(FIRST, next));
  await update();
  assert.deepEqual(browser.rules.disabled.ads, [2]);
});

test("a switch does not wait for a slow server, and what it changed holds when the lists come", async () => {
  let go;
  const files = made(FIRST, contents("first", 3));
  serve(files, name => name === "browser/lists.json" ? new Promise(done => { go = () => done(new Response(files[name])); }) : undefined);
  const updated = update();
  await settled();
  const answer = await Promise.race([send({type: "change", settings: {off: ["a.example"], lists: {privacy: false}}}), settled(200).then(() => "waits")]);
  assert.equal(answer, undefined);
  assert.equal(await Promise.race([send({type: "share", share: false}), settled(200).then(() => "waits")]), undefined);
  go();
  assert.equal((await updated).version, FIRST);
  assert.deepEqual(browser.rules.dynamic.map(({id, condition}) => [id, condition.requestDomains]), [[1, ["a.example"]], [1000, ["first.example"]]]);
  assert.equal((await state()).sharing, false);
});

test("only a release that is not there yet is no failure; each other fault has its name, and the last success stays known", async () => {
  assert.equal((await update()).error, undefined);
  const {checked} = (await state()).lists, good = made(FIRST, contents("first", 3));
  const without = name => Object.fromEntries(Object.entries(good).filter(([key]) => key !== name));
  for (const [kind, files, answer] of [["incomplete", without("manifest.json.sig")], ["incomplete", without("browser/popups.json")],
    ["base", made(FIRST, contents("first", 3, {rules: {base: "b2", lists: {}}}))], ["refused", {...good, "browser/popups.json": Buffer.from("[1]")}],
    ["away", good, () => new Response("", {status: 503})], ["away", good, () => Promise.reject(new TypeError("no network"))]]) {
    serve(files, answer);
    assert.equal((await update()).kind, kind);
    const {lists} = await state();
    assert.deepEqual([lists.failed.kind, lists.checked, lists.release], [kind, checked, undefined]);
    assert.ok(lists.tried >= checked);
  }
  serve(good);
  await update();
  const {lists} = await state();
  assert.deepEqual([lists.failed, lists.release, lists.updated > 0], [undefined, FIRST, true]);
});

test("a server that sends more than it said is cut off, not read to the end", async () => {
  let sent = 0, stopped = false;
  serve(made(FIRST, contents("first", 3)), name => name === "browser/rules.json" ? new Response(new ReadableStream({
    pull: source => { sent += 1 << 16; source.enqueue(new Uint8Array(1 << 16)); if (sent > 1 << 26) source.close(); }, cancel: () => { stopped = true; }
  })) : undefined);
  assert.deepEqual([(await update()).kind, stopped, sent < 1 << 20], ["refused", true, true]);
});

test("two looks at once are one", async () => {
  let asked = 0;
  serve(made(FIRST, contents("first", 3)), name => { asked += name === "manifest.json" ? 1 : 0; });
  await Promise.all([update(), update()]);
  assert.equal(asked, 1);
});

test("the settings page tells a failure from success", async () => {
  FILES.lists = {rulesets: [{id: "ads", filters: 1, lists: [{title: "Ads", date: "2026-12-01"}]}], leftOut: 0};
  chrome.permissions.request = async () => true;
  chrome.runtime.id = "x";
  chrome.storage.onChanged = {addListener: () => null};
  const page = await openPage("options");
  assert.equal(page.at("problem").hidden, true);
  serve(made(FIRST, contents("first", 3)), name => name === "manifest.json.sig" ? new Response("", {status: 404}) : undefined);
  await page.act("update");
  assert.match(page.at("update-state").textContent, /not complete.*go on working/);
  browser.calls.fault = (name, stage) => {
    if (name === "dynamic" && stage === "before")
      throw new Error("Internal error.");
  };
  page.at("off").value = "a.example";
  await page.act("off", "change");
  assert.deepEqual([page.at("off").value, page.at("saved").textContent], ["a.example", "Internal error."], "what was typed is not taken away");
  delete browser.calls.fault;
});
