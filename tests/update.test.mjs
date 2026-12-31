/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {createHash, generateKeyPairSync, sign} from "node:crypto";
import {existsSync, readFileSync} from "node:fs";
import {test} from "node:test";
import {fakeBrowser} from "./browser.mjs";

const {BUILD = "build/plugin"} = process.env;
const {publicKey, privateKey} = generateKeyPairSync("ed25519");
const raw = publicKey.export({type: "spki", format: "der"}).subarray(-32);
const number = createHash("sha256").update(raw).digest().subarray(0, 8);
const signify = bytes => `untrusted comment: test\n${Buffer.concat([Buffer.from("Ed"), number, bytes]).toString("base64")}\n`;
const key = signify(raw);

const rule = {priority: 1, action: {type: "block"}, condition: {requestDomains: ["new.example"]}};
const release = (change = {}) => ({
  rules: {base: "b1", lists: {ads: {disable: [3], add: [rule, {...rule, condition: {regexFilter: "x".repeat(60)}},
    {...rule, condition: {urlFilter: "/x.js", responseHeaders: [{header: "x-ads"}]}}]}}},
  cosmetic: {selectors: [".new"], broad: [0], generic: {}, hosts: {}, lifted: {}, pages: [], groups: {}},
  popups: [], youtube: {members: ["newAds"]}, lists: {rulesets: [{id: "ads", filters: 1, lists: [{title: "Ads", date: "2026-12-29"}]}]}, ...change
});

function served(content, {version = "20270101T000000Z", spoil = files => files} = {}) {
  const files = {}, manifest = {format: 1, version, files: {}};
  for (const [name, value] of Object.entries(content)) {
    const bytes = Buffer.from(JSON.stringify(value));
    files[`browser/${name}.json`] = bytes;
    manifest.files[`browser/${name}.json`] = {bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")};
  }
  files["manifest.json"] = Buffer.from(JSON.stringify(manifest));
  files["manifest.json.sig"] = Buffer.from(signify(sign(null, files["manifest.json"], privateKey)));
  return spoil(files);
}

const browser = fakeBrowser({base: {base: "b1", groups: []}, lists: {rulesets: [{id: "ads", filters: 1, lists: [{title: "Ads", date: new Date().toISOString().slice(0, 10)}]}]}, update: {url: "https://lists.example/current", key}, youtube: {members: ["oldAds"]}, other: {}, "rules/ads": [{...rule, id: 3, condition: {urlFilter: "/old/"}}]});
const {checkContents, isSoundEntry, isSoundRule} = await import("../src/lib/safe.js");
const {settle} = await import("../src/lib/apply.js");
const {storedRelease, tablesFor} = await import("../src/lib/stored.js");
const {checkForUpdate, fetchRelease, listState} = await import("../src/lib/update.js");
const packaged = globalThis.fetch;

function serve(files) {
  globalThis.fetch = async url => {
    const name = String(url).replace("https://lists.example/current/b1/", "");
    return name in files ? new Response(files[name]) : packaged(url);
  };
}

test("a signed release is taken in: old rules off, new ones on", async () => {
  serve(served(release()));
  assert.equal((await checkForUpdate()).version, "20270101T000000Z");
  assert.deepEqual(browser.rules.disabled.ads, [3]);
  assert.deepEqual(browser.rules.dynamic, [{...rule, id: 1000}], "a regular expression the browser refuses and a rule for an answer's headers are left out");
  assert.deepEqual(browser.scripts().map(({id}) => id), ["youtube", "youtube-shape", "counter"]);
});

test("an older release does not replace a newer one", async () => {
  serve(served(release({popups: ["old.example"]}), {version: "20260101T000000Z"}));
  await checkForUpdate();
  assert.deepEqual((await tablesFor([])).popups, []);
});

test("of a release that is there already only the manifest is asked for", async () => {
  const files = served(release()), asked = [];
  serve(new Proxy(files, {has: (all, name) => { asked.push(name); return name in all; }}));
  await checkForUpdate();
  assert.deepEqual(asked.filter(name => /^(?:manifest|browser)/.test(name)), ["manifest.json", "manifest.json.sig"]);
});

test("no release for this version yet is no failure; one that is gone, or a server that is away, is one", async () => {
  globalThis.fetch = async url => String(url).startsWith("https:") ? new Response("", {status: 404}) : packaged(url);
  await assert.rejects(checkForUpdate(), /404/);
  const {release: stored} = browser.store;
  delete browser.store.release;
  assert.equal((await checkForUpdate()).version, undefined);
  assert.ok((await listState()).checked > 0);
  browser.store.release = stored;
  globalThis.fetch = async url => String(url).startsWith("https:") ? Promise.reject(new TypeError("no network")) : packaged(url);
  await assert.rejects(checkForUpdate(), /no network/);
  const signals = [];
  globalThis.fetch = async (url, options) => String(url).startsWith("https:") ? (signals.push(options.signal), new Response("", {status: 404})) : packaged(url);
  await assert.rejects(checkForUpdate(), /404/);
  assert.ok(signals.length && signals.every(signal => signal instanceof AbortSignal));
});

test("a description of YouTube's answers that is the packaged one needs no script of its own", async () => {
  serve(served(release({youtube: {members: ["oldAds"]}}), {version: "20270102T000000Z"}));
  await checkForUpdate();
  assert.deepEqual([browser.store.shape, browser.scripts().map(({id}) => id)], [null, ["youtube", "counter"]]);
});

test("a release that the browser does not take leaves everything as it was", async () => {
  const before = structuredClone(browser.rules);
  browser.calls.limit = 1;
  serve(served(release({rules: {base: "b1", lists: {ads: {disable: [4], add: [rule, rule]}}}}), {version: "20270103T000000Z"}));
  await assert.rejects(checkForUpdate(), /too many/);
  browser.calls.limit = 5000;
  assert.deepEqual(browser.rules, before);
  assert.equal((await storedRelease()).version, "20270102T000000Z");
});

test("a release for other packaged lists is dropped", async () => {
  browser.store.release.base = "b0";
  assert.equal(await storedRelease(), undefined);
  assert.ok(!("shape" in browser.store));
  await settle();
  assert.deepEqual([browser.rules.dynamic, browser.rules.disabled.ads], [[], []]);
});

test("a signed stand-in or shortened address is taken in", async () => {
  const add = [{extensionPath: "/stand-ins/noop.js"}, {transform: {queryTransform: {removeParams: ["ref"]}}}].map(redirect => ({...rule, action: {type: "redirect", redirect}}));
  const files = served(release({rules: {base: "b1", lists: {ads: {disable: [], add}}}}));
  assert.ok(await fetchRelease({url: ".", key}, async url => new Uint8Array(files[url.slice(2)])));
});

const refuses = (name, files, message) => test(name, async () => {
  const load = async url => new Uint8Array(files[url.slice(2)]);
  await assert.rejects(fetchRelease({url: ".", key}, load), message);
});

refuses("a changed file is refused", served(release(), {spoil: files => ({...files, "browser/popups.json": Buffer.from("[1]")})}), /differs/);
refuses("a changed manifest is refused",
  served(release(), {spoil: files => ({...files, "manifest.json": Buffer.from(`${files["manifest.json"]} `)})}), /signature does not match/);
refuses("another key's signature is refused", served(release(), {spoil: files => {
  const blob = Buffer.from(files["manifest.json.sig"].toString().split("\n")[1], "base64");
  blob[3] ^= 1;
  return {...files, "manifest.json.sig": Buffer.from(`untrusted comment: x\n${blob.toString("base64")}\n`)};
}}), /another key/);
for (const action of [{type: "redirect", redirect: {url: "https://elsewhere.example/"}},
  {type: "redirect", redirect: {extensionPath: "/popup.html"}}, {type: "redirect", redirect: {transform: {host: "elsewhere.example"}}},
  {type: "modifyHeaders", responseHeaders: [{header: "content-security-policy", operation: "remove"}]},
  {type: "redirect", redirect: {url: "data:text/javascript,1"}},
  {type: "redirect", redirect: {extensionPath: "/stand-ins/noop.js", url: "https://elsewhere.example/"}},
  {type: "modifyHeaders", responseHeaders: [{header: "content-security-policy", operation: "append", value: "script-src 'self'; report-uri https://elsewhere.example/"}]},
  {type: "modifyHeaders", requestHeaders: [{header: "cookie", operation: "remove"}]}]) {
  const rules = {base: "b1", lists: {ads: {disable: [], add: [{...rule, action}]}}};
  refuses(`a signed ${JSON.stringify(action.redirect || action.type)} beyond blocking is refused`, served(release({rules})), /does more|form that is not known/);
}
for (const selectors of [[".a}*{background:url(//x.example)"], ['[a="\\""]}*{background:url(//x.example)}[b=""]'], [".a\n{}"], ["@\\69mport \"//x.example\";a"], ["--> @\\69mport \"//x.example\";a"], ["@media print"],
  ...["image-set(\"//x.example\" 1x)", "\\75rl(//x.example)", "url(//x.example)"].map(value => [{style: `background:${value}`, steps: [{css: ".a"}]}])])
  refuses(`a signed ${JSON.stringify(selectors)} is refused`, served(release({cosmetic: {...release().cosmetic, selectors}})), /more than itself/);

test("the selectors and styles of the build are all taken in", {skip: !existsSync(BUILD) && "no build"}, () => {
  const cosmetic = {...JSON.parse(readFileSync(`${BUILD}/chrome/data/cosmetic.json`, "utf8")), groups: {}};
  assert.ok(cosmetic.selectors.every(isSoundEntry));
  for (const id of ["ads", "privacy", "regional", "detection"])
    assert.ok(JSON.parse(readFileSync(`${BUILD}/chrome/rules/${id}.json`, "utf8")).every(isSoundRule), id);
  checkContents({...release(), cosmetic});
});

const entry = (step, more) => ({steps: [{css: ".a"}, ...step ? [step] : []], ...more});
const deep = Array.from({length: 9}).reduce(inner => ({has: [inner]}), {css: ".a"});
const cosmetic = more => ({cosmetic: {...release().cosmetic, ...more}});
const added = more => ({rules: {base: "b1", lists: {ads: {disable: [], add: [{...rule, ...more}]}}}});
const lifting = {...rule, action: {type: "allow"}}, lifted = lift => ({rules: {base: "b1", lists: {"malware-1": {disable: [], add: [], lift}}}});
for (const [name, change] of Object.entries({
  "a page exception that is nothing": cosmetic({pages: [null]}), "a page exception without a pattern": cosmetic({pages: [{all: true}]}),
  "a selector that is not there": cosmetic({broad: [5]}), "a name for a selector that is not there": cosmetic({hosts: {"a.example": [1]}}),
  "a table without a part": cosmetic({generic: undefined}), "a group that is none": cosmetic({groups: {cookies: null}}),
  "steps without end": cosmetic({selectors: [entry(deep)]}), "a step that is not known": cosmetic({selectors: [entry({run: "x"})]}), "a step without a kind": cosmetic({selectors: [entry({})]}),
  "an expression that takes for ever": cosmetic({selectors: [entry({text: "/(a+)+$/"})]}), "a repeat deep in a repeat": cosmetic({selectors: [entry({text: "/(((a+)))+$/"})]}), "a choice in a repeat": cosmetic({selectors: [entry({text: "/(a|aa)+$/"})]}),
  "a part that may be missing in a repeat": cosmetic({selectors: [entry({text: "/(aa?)+$/"})]}), "a repeat within a counted one": cosmetic({selectors: [entry({text: "/(a+){20}$/"})]}),
  "an exception for all pages": added({action: {type: "allowAllRequests"}, condition: {resourceTypes: ["main_frame", "sub_frame"]}}), "an exception for every address": added({action: {type: "allow"}, condition: {urlFilter: "*"}}),
  ...Object.fromEntries(["tt", "ht", "://", "/", "|http", "^", ":*/"].map(urlFilter => [`an exception for ${urlFilter}`, added({action: {type: "allow"}, condition: {urlFilter}})])),
  "an exception for every expression": added({action: {type: "allowAllRequests"}, condition: {regexFilter: "^https?:", resourceTypes: ["main_frame"]}}),
  "a change of what a person asks YouTube for": {youtube: {variants: [[["target", "videoId", "x"]]]}}, "a player that is all of YouTube's page": {youtube: {player: "ytd-app"}}, "a button that is none of an ad": {youtube: {skip_buttons: ".ytp-skip-ad-button,#subscribe-button button"}}, "a change of who asks": {youtube: {variants: [[["context", "user", "x"]]]}},
  "an expression that is none": cosmetic({selectors: [entry({text: "/(/"})]}),
  "a walk that leaves its rule": cosmetic({selectors: [entry({from: "> a}*{color:red"})]}),
  "a frame's sandbox taken off": cosmetic({selectors: [entry(null, {attribute: "sandbox"})]}), "a sandbox taken off by an expression": cosmetic({selectors: [entry(null, {attribute: "/^sand/"})]}),
  "a deed that is not known": cosmetic({selectors: [entry(null, {html: "x"})]}),
  "a rule above the plugin's own": added({priority: 100}), "a rule for every request": added({condition: {}}), "a rule with a condition that is not known": added({condition: {urlFilter: "a", tabIds: [1]}}),
  "a rule for a name that is none": added({condition: {requestDomains: ["$domain=a.example"]}}), "a rule with something beside": added({action: {type: "allow", redirect: {url: "https://x.example/"}}}),
  "a lifting rule that blocks": lifted({rule, still: {}}), "a lifting rule for an address": lifted({rule: {...lifting, condition: {urlFilter: "||a.example^"}}, still: {}}),
  "a lifting rule without lists": lifted({rule: lifting}), "a list that still has a name that is none": lifted({rule: lifting, still: {adult: ["$a"]}}), "a lifting rule with something beside": lifted({rule: lifting, still: {}, more: 1}),
  "a number of a rule that is none": {rules: {base: "b1", lists: {ads: {disable: ["3"], add: []}}}}, "rules without a list": {rules: {base: "b1", lists: {ads: null}}},
  "a site that opens tabs and has no name": {popups: [{}]}, "an answer of YouTube that is no expression": {youtube: {answers: "("}}, "a member that is a prototype": {youtube: {variants: [[["__proto__", "x", 1]]]}},
  "lists without titles": {lists: {rulesets: [{id: "ads", filters: 1, lists: [null]}]}}
}))
  refuses(`${name} is refused`, served(release(change)), /./);

test("a rule that lifts names is taken in with the lists that still have them", () => {
  checkContents({...release(), ...lifted({rule: lifting, still: {adult: ["new.example"]}})});
});

test("what the lists of today take off elements is taken in", () => {
  for (const names of ["style", "onclick", "data-link-out", "/^data-ct/", "/href|target/", "expanded-composer-enabled", "href|target"])
    assert.ok(isSoundEntry(entry(null, {attribute: names})), names);
});

for (const [name, change] of Object.entries({form: {format: 2}, version: {version: "tomorrow"}, size: {files: {}}, sum: null}))
  test(`a signed manifest with a wrong ${name} is refused before any file is asked for`, async () => {
    const files = served(release()), manifest = JSON.parse(files["manifest.json"]), asked = [];
    if (change)
      Object.assign(manifest, change);
    else
      Object.values(manifest.files).forEach(stated => { stated.bytes = 15 << 20; });
    files["manifest.json"] = Buffer.from(JSON.stringify(manifest));
    files["manifest.json.sig"] = Buffer.from(signify(sign(null, files["manifest.json"], privateKey)));
    await assert.rejects(fetchRelease({url: ".", key}, async url => (asked.push(url), new Uint8Array(files[url.slice(2)]))), {kind: "refused"});
    assert.equal(asked.length, 2);
  });

test("lists that no newer ones came for in two weeks are called old, whatever the server says", async () => {
  const {isOld} = await import("../src/lib/update.js"), now = Date.UTC(2027, 0, 20);
  assert.deepEqual(["20270119T000000Z", "20270107T000000Z", "20270105T000000Z", undefined].map(version => isOld(version, now)), [false, false, true, false]);
});

test("the packaged description of YouTube is one that a release may bring", () => {
  const youtube = JSON.parse(readFileSync(new URL("../shapes/youtube.json", import.meta.url), "utf8"));
  checkContents({...release(), youtube});
});

test("a release of no day, or of one far ahead, is refused", async () => {
  const {checkManifest} = await import("../src/lib/safe.js"), stated = version => ({format: 1, version, files: {}});
  for (const version of ["20261399T000000Z", "20991231T235959Z", new Date(Date.now() + 9 * 86400000).toISOString().replace(/[-:]|\.\d+/g, "")])
    assert.throws(() => checkManifest(stated(version), []), /still to come/, version);
  checkManifest(stated(new Date(Date.now() + 86400000).toISOString().replace(/[-:]|\.\d+/g, "")), []);
});
