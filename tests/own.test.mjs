/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * What a person adds and takes along: own filters, the settings file, and what the menu tells about a page.
 */
import assert from "node:assert/strict";
import {test} from "node:test";
import {Cosmetic, scoped} from "../src/lib/cosmetic.js";
import {fakeBrowser} from "./browser.mjs";

fakeBrowser({});
const {convertOwn, MAX_RULES} = await import("../src/lib/own.js");
const {fromFile, toFile, MAX_SIZE} = await import("../src/lib/backup.js");
const {MAX_HIDDEN, MAX_OFF, MAX_SELECTOR, MAX_SITES} = await import("../src/lib/settings.js");
const {byCompany} = await import("../src/lib/companies.js");

test("own filters become the rules and the table that lists become", async () => {
  const {rules, table, refused} = await convertOwn("! mine\n||ads.example^\n||more.example^\n@@||ads.example/player.js\n||fonts.example^$font,domain=news.example\nnews.example##.promo\n##.adbox\n@@||calm.example^$elemhide\n");
  assert.deepEqual(refused, []);
  assert.deepEqual(rules.map(({priority, action, condition}) => [priority, action.type, condition]), [
    [2, "block", {requestDomains: ["fonts.example"], initiatorDomains: ["news.example"], resourceTypes: ["font"]}],
    [2, "block", {requestDomains: ["ads.example", "more.example"]}],
    [4, "allow", {urlFilter: "||ads.example/player.js"}]
  ]);
  const own = new Cosmetic([table]);
  assert.match(own.forPage("https://news.example/", "news.example").css, /\.promo/);
  assert.match(own.forPage("https://other.example/", "other.example").css, /^\.adbox\{/, "a page is not asked for the class first");
  assert.equal(own.forPage("https://calm.example/", "calm.example").css, "");
});

test("an own exception for a page holds for every list and every switch", async () => {
  const {table} = await convertOwn("@@||calm.example^$elemhide");
  const list = {selectors: [".adbox"], broad: [0], generic: {}, hosts: {}, lifted: {}, pages: []};
  const all = new Cosmetic([list, scoped({...list, selectors: [".share"]}, "social"), scoped(table, "own")]);
  assert.equal(all.forPage("https://calm.example/", "calm.example").css, "");
  assert.match(all.forPage("https://loud.example/", "loud.example").css, /adbox.*\n\.share/);
});

test("an exception for every site lifts what a list hides", async () => {
  const {table} = await convertOwn("#@#.adbox\n#@#.banner");
  const list = {selectors: [".adbox", ".other", ".banner"], broad: [0, 1], generic: {".banner": [2]}, hosts: {}, lifted: {}, pages: []};
  const both = new Cosmetic([list, table]);
  assert.equal(both.forPage("https://x.example/", "x.example").css, ".other{display:none!important}\n");
  assert.equal(both.forTokens([".banner"], "x.example"), "");
});

test("a line that cannot be applied is named with its reason, and the others go on", async () => {
  const {rules, table, refused} = await convertOwn(`||good.example^\nnews.example##+js(set, a, 1)\n/${"x".repeat(60)}/\n*\n##.a}body{color:red\n||x.example^$nonsense`);
  assert.equal(rules.length, 1);
  assert.deepEqual(table.selectors, []);
  assert.deepEqual(refused.map(({line}) => line.slice(0, 12)), ["news.example", "/xxxxxxxxxxx", "*", "##.a}body{co", "||x.example^"]);
  assert.ok(refused.every(({reason}) => reason));
});

test("an expression that could stop the browser is refused", async () => {
  const {rules, refused} = await convertOwn("/^https:.(a+)+$/\n/^https:.a+$/");
  assert.deepEqual([rules.length, refused.map(({line}) => line)], [1, ["/^https:.(a+)+$/"]]);
});

test("more filters than there is room for are refused as a whole", async () => {
  await assert.rejects(convertOwn(Array.from({length: MAX_RULES + 1}, (_, at) => `/path-${at}/`).join("\n")), /room for 500/);
});

test("a filter that would do more than block, allow or restrict is refused by itself", async () => {
  const {rules, refused} = await convertOwn("||good.example^\n||x.example^$csp=default-src 'none'; report-uri https://spy.example/");
  assert.deepEqual([rules.length, refused.length], [1, 1]);
  assert.match(refused[0].reason, /only block, allow or restrict/);
});

const lists = {ads: true, cookies: false};
const settings = {lists: {ads: false, cookies: true}, youtube: false, signal: true, noise: true, off: ["a.example"], hidden: {"b.example": [".x"]}, titer: "http://192.168.1.1:9100", share: true, paused: true};

test("a settings file brings back what was saved, but not the answer about sharing, a pause or the address of a router", () => {
  const read = fromFile(toFile({settings, own: "||x.example^"}), lists);
  const rest = {...settings};
  delete rest.share;
  delete rest.paused;
  delete rest.titer;
  assert.deepEqual(read, {settings: rest, own: "||x.example^"});
});

test("a settings file is not trusted", () => {
  for (const text of ["", "[]", "null", "{}", '{"plugin":"TiterNoAds","format":2}', "<html>"])
    assert.throws(() => fromFile(text, lists), /not a settings file/);
  const {settings: read, own} = fromFile(JSON.stringify({
    plugin: "TiterNoAds", format: 1, lists: {ads: "no", other: true}, youtube: "yes", share: true, off: ["ok.example", 5, "<b>", "com", "co.uk"], titer: "http://192.0.2.1",
    hidden: {com: ["html"], localhost: [".dev"], "c.example": [".fine", ".a}*{background:red", 7, "a".repeat(1001)], "many.example": Array(501).fill("p"), "__proto__x": 1}, own: ["x"]
  }), lists);
  assert.deepEqual(read, {lists, off: ["ok.example"], hidden: {localhost: [".dev"], "c.example": [".fine"], "many.example": Array(500).fill("p")}});
  assert.equal(own, "");
  assert.deepEqual(fromFile('{"plugin":"TiterNoAds","format":1,"hidden":[1],"off":"x"}', lists).settings.hidden, {});
});

const bytes = text => Buffer.byteLength(text);
const read = text => fromFile(text, lists);

test("a file of settings at their bounds can be read again", () => {
  /* Letters of three bytes, so that a count of characters would be too low. */
  const long = at => `[title="${at}${"\u20ac".repeat(MAX_SELECTOR)}`.slice(0, MAX_SELECTOR - 2) + '"]';
  const full = Array.from({length: MAX_HIDDEN}, (_, at) => long(at));
  const hidden = Object.fromEntries(Array.from({length: MAX_SITES}, (_, at) => [`site${at}.example`, at < 10 ? full : [".x"]]));
  const off = Array.from({length: MAX_OFF}, (_, at) => `off${at}.example`);
  const text = toFile({settings: {...settings, off, hidden}, own: ""});
  assert.ok(bytes(text) > 4 << 20 && bytes(text) <= MAX_SIZE, `${bytes(text)}`);
  const {settings: back} = read(text);
  assert.deepEqual([back.off, back.hidden], [off, hidden]);
});

test("a file that could not be read is not written", () => {
  const own = "\u20ac".repeat(MAX_SIZE / 3);
  assert.throws(() => toFile({settings, own}), /too large for a settings file/);
});

test("what is blocked is told by company where it is known", () => {
  assert.deepEqual(byCompany([["stats.g.doubleclick.net", 3], ["www.googletagmanager.com", 2], ["www.unknown.example", 4], ["cdn.taboola.com", 1]]),
    [["Google", 5], ["unknown.example", 4], ["Taboola", 1]]);
});
