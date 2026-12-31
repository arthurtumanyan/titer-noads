/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {test} from "node:test";
import {Cosmetic, pagePattern, scoped} from "../src/lib/cosmetic.js";
import {CosmeticTables, selectorSteps, tokenOf} from "../src/lib/tables.js";
import {separate, together} from "../tools/cosmetic.mjs";
import {parseLine} from "../src/lib/filters.js";

function tables(...lines) {
  const made = new CosmeticTables();
  lines.forEach(line => made.add(parseLine(line)));
  return made;
}

function cosmetic(made, on = []) {
  const {groups, ...always} = separate(JSON.parse(JSON.stringify(made)));
  return new Cosmetic([always, ...on.filter(id => id in groups).map(id => scoped(groups[id], id))]);
}

test("selectors a browser knows stay whole", () => {
  assert.deepEqual(selectorSteps("div:has(> .ad)"), [{css: "div:has(> .ad)"}]);
  assert.deepEqual(selectorSteps(".a:-abp-has(> .b)"), [{css: ".a:has(> .b)"}]);
});

test("text tests and nested :has() become steps", () => {
  assert.deepEqual(selectorSteps(".box:-abp-has(> p > i:-abp-contains(/adblock/i))"),
    [{css: ".box"}, {has: [{from: "> p > i"}, {text: "/adblock/i"}]}]);
  assert.deepEqual(selectorSteps("p:has-text(a) b).x > a").slice(0, 2), [{css: "p"}, {text: "a"}]);
  assert.deepEqual(selectorSteps("div:has(.a:has(.b))"), [{css: "div"}, {has: [{from: ".a:has(.b)"}]}]);
  assert.deepEqual(selectorSteps("p:has-text(ad).x > a"), [{css: "p"}, {text: "ad"}, {also: "*.x"}, {from: " > a"}]);
});

test("the token of a selector is one its elements need", () => {
  assert.equal(tokenOf(".ad-box > a"), ".ad-box");
  assert.equal(tokenOf("div:not(.x)"), null);
  assert.equal(tokenOf('[class^="ad"]'), null);
  assert.equal(tokenOf(".a,.b"), null);
});

test("a page gets its own selectors, the broad ones, and by token the rest", () => {
  const made = cosmetic(tables("##.adbox", '##a[href*="/ads/"]', "news.example##.promo", "google.*##.gad", "~plain.example##.top-ad"));
  assert.match(made.forPage("https://www.news.example/", "www.news.example").css, /\.promo\{display:none!important\}\na\[href/);
  assert.match(made.forPage("https://www.google.co.uk/", "www.google.co.uk").css, /\.gad/);
  assert.equal(made.forTokens([".adbox", ".other"], "x.example"), ".adbox{display:none!important}\n");
  assert.equal(made.forTokens([".top-ad"], "plain.example"), "");
});

test("exceptions lift a selector on a site, everywhere, or all of them on a page", () => {
  const made = tables("##.adbox", "##.banner", "shop.example#@#.adbox", "#@#.banner", "shop.example##.own");
  made.addPage({pattern: "||quiet.example/list^", all: false});
  made.addPage({pattern: "||off.example^", all: true});
  const answers = cosmetic(made);
  assert.equal(answers.forTokens([".adbox", ".banner"], "www.shop.example"), "");
  assert.equal(answers.forPage("https://quiet.example/list?a", "quiet.example").generic, false);
  assert.equal(answers.forPage("https://quiet.example/", "quiet.example").generic, true);
  assert.deepEqual(answers.forPage("https://off.example/", "off.example"), {css: "", steps: [], generic: false, names: []});
});

test("styles win over the page and never load anything", () => {
  const made = cosmetic(tables("a.example##.bar {top:0px; color:red !important}", "a.example##.b {background:url(//x.example/)}"));
  assert.equal(made.forPage("https://a.example/", "a.example").css, ".bar{top:0px!important;color:red !important}");
});

test("a selector cannot carry rules of its own", () => {
  const made = tables("a.example##.a}body{color:red", "a.example##.a:has-text(x) > b}c{", "a.example##.a:others()");
  assert.equal(made.selectors.length, 0);
});

test("page patterns have the anchors of network filters", () => {
  assert.ok(pagePattern("||a.example^").test("https://www.a.example/x"));
  assert.ok(!pagePattern("||a.example^").test("https://b.example/?u=a.example/"));
  assert.ok(pagePattern("||a.*x").test("https://a.x.a.example/"), "the nearest name, so that the rest is found after it");
  assert.ok(!pagePattern("|https://a.example/*b|").test("https://a.example/bc"));
  const before = performance.now();
  assert.ok(!pagePattern("*a*a*a*a*a*a*a*!").test(`https://x.example/${"a".repeat(2000)}`));
  assert.ok(performance.now() - before < 200, "many gaps take no time");
  assert.ok(pagePattern("@".slice(1) + "://192.168.").test("http://192.168.1.1/"));
});

test("what a list with a switch hides goes with the switch, and it may lift what another list hides", () => {
  const made = new CosmeticTables();
  made.add(parseLine("##.adbox"));
  ["##.cookie-bar", '##div[aria-label="cookies"]', "shop.example##.consent", "shop.example#@#.adbox"].forEach(line => made.add(parseLine(line), "cookies"));
  const off = cosmetic(made), on = cosmetic(made, ["cookies", "unknown"]);
  assert.equal(off.forTokens([".cookie-bar", ".adbox"], "shop.example"), ".adbox{display:none!important}\n");
  assert.equal(on.forTokens([".cookie-bar", ".adbox"], "shop.example"), ".cookie-bar{display:none!important}\n");
  assert.equal(off.forPage("https://shop.example/", "shop.example").css, "");
  assert.match(on.forPage("https://shop.example/", "shop.example").css, /^\.consent\{.*\ndiv\[aria-label/s);
  assert.deepEqual([off, on].map(answers => answers.forPage("https://shop.example/", "shop.example").names.length), [0, 1], "the page learns the names of a list only when it is on");
  const {selectors, groups} = together(separate(JSON.parse(JSON.stringify(made))));
  assert.deepEqual(groups.cookies.lifted["shop.example"].map(id => selectors[id]), [".adbox"]);
  assert.ok(selectors.indexOf(".adbox") === groups.cookies.lifted["shop.example"][0], "one number for a selector that two parts name");
});

test("a selector whose brackets do not close is given up, whatever it is", () => {
  for (const selector of ["div:watch-attr(id", "div:has-text(a", "div:has(a", "div:xpath(//a", "div:matches-css(color: red", "p:upward(2"])
    assert.equal(selectorSteps(selector), null, selector);
});

test("a style for what only a script can find is no style sheet", () => {
  const collected = new CosmeticTables();
  collected.add(parseLine("a.example##:xpath(//b):style(color: red)"));
  const {css, steps} = new Cosmetic([JSON.parse(JSON.stringify(collected))]).forPage("https://a.example/", "a.example");
  assert.doesNotMatch(css, /undefined/);
  assert.equal(steps.length, 1);
});

const HIDDEN = "{display:none!important}\n";

test("an exception of the ad lists lifts the ads' general filters and leaves those of a switch alone", () => {
  const made = new CosmeticTables();
  ["##.adbox", '##a[href*="/ads/"]'].forEach(line => made.add(parseLine(line)));
  made.addPage({pattern: "||news.example^", all: false});
  ["##.share", '##a[href*="/share/"]'].forEach(line => made.add(parseLine(line), "social"));
  const url = "https://news.example/", answers = cosmetic(made, ["social"]), page = answers.forPage(url, "news.example");
  assert.equal(page.css, `a[href*="/share/"]${HIDDEN}`);
  assert.deepEqual([page.generic, page.names.length], [false, 1], "the page looks for the names of the switch only");
  assert.equal(answers.forTokens([".adbox", ".share"], "news.example", url), `.share${HIDDEN}`);
  assert.equal(answers.forTokens([".adbox", ".share"], "other.example", "https://other.example/"), `.adbox${HIDDEN}.share${HIDDEN}`);
});

test("a site on which the ad lists hide nothing still has what a switch hides", () => {
  const made = new CosmeticTables();
  ["##.adbox", "paper.example##.promo"].forEach(line => made.add(parseLine(line)));
  made.addPage({pattern: "||paper.example^", all: true});
  ["##.letter", "paper.example##.join"].forEach(line => made.add(parseLine(line), "newsletters"));
  const url = "https://paper.example/", answers = cosmetic(made, ["newsletters"]);
  assert.equal(answers.forPage(url, "paper.example").css, `.join${HIDDEN}`);
  assert.equal(answers.forTokens([".adbox", ".letter"], "paper.example", url), `.letter${HIDDEN}`);
});

test("an exception of a switch leaves the ads' filters alone, one of a language list does not", () => {
  const made = new CosmeticTables();
  made.add(parseLine("##.adbox"));
  made.addPage({pattern: "||code.example^", all: false}, "social");
  made.addPage({pattern: "||zeitung.example^", all: false}, "german");
  const answers = cosmetic(made, ["social", "german"]);
  assert.equal(answers.forTokens([".adbox"], "code.example", "https://code.example/"), `.adbox${HIDDEN}`);
  assert.equal(answers.forTokens([".adbox"], "zeitung.example", "https://zeitung.example/"), "");
});
