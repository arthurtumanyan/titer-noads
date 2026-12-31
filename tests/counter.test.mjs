/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Runs src/counter.js in a page ahead of the page's own scripts, with a table made from filters.
 */
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {CookieJar, JSDOM, VirtualConsole} from "jsdom";
import {CounterTables, splitCall, splitSnippets, tableFile} from "../tools/counters.mjs";
import {parseLine} from "../src/lib/filters.js";

const SOURCE = readFileSync(new URL("../src/counter.js", import.meta.url), "utf8");
const wait = ms => new Promise(done => setTimeout(done, ms));

function ofScript() {
  const {window} = new JSDOM("", {runScripts: "outside-only"});
  window.Response = Response;
  window.eval(SOURCE);
  return window.titerCounters;
}
const SCRIPT = ofScript(), TOOLS = new Set(SCRIPT.tools);

/* The names in `parts` texts, as few as a test wants to see them share one. */
function tableOf(filters, parts = 16) {
  const tables = new CounterTables(TOOLS, ["youtube.com"]);
  filters.forEach(line => tables.add(parseLine(line)));
  assert.deepEqual([...tables.skipped], []);
  return tables.table(SCRIPT, parts);
}

/* `answers` are texts by the address a page's fetch() asks for. */
function open(html, filters, {url = "https://www.site.example/page?x=1", answers = {}, parts} = {}) {
  const errors = [], sent = [];
  const virtualConsole = new VirtualConsole().on("jsdomError", error => errors.push(String(error.cause ?? error.message)));
  const {window} = new JSDOM(html, {
    url, runScripts: "dangerously", pretendToBeVisual: true, virtualConsole, cookieJar: new CookieJar(),
    beforeParse(page) {
      Object.assign(page, {Response, Request, TextDecoder, TextEncoder, CSS: {escape: text => text}});
      page.fetch = async (target, init) => {
        sent.push([String(target?.url ?? target), init]);
        const made = new Response(answers[String(target)] ?? "", {status: 200});
        Object.defineProperty(made, "url", {value: String(target)});
        return made;
      };
      page.eval(SOURCE);
      page.eval(tableFile(tableOf(filters, parts)));
    }
  });
  return {window, document: window.document, errors, sent};
}
const script = body => `<script>${body}</script>`;

test("nothing of the plugin is left for a page to see", async () => {
  const {window} = open(script("window.before = Object.keys(window).filter(name => /titer/i.test(name)); window.source = String(setTimeout);"),
    ["site.example##+js(nostif, never)"]);
  assert.deepEqual([...window.before], []);
  await wait(0); /* browsers tell of the first element before its script runs, jsdom only after */
  assert.equal("titerCounters" in window, false);
  assert.match(window.source, /native code/);
});

test("a site gets the rules of all its names, wherever in the table they are", () => {
  for (const parts of [1, 2, 16, 1024]) {
    const {window} = open(script(""), ["www.site.example##+js(set, one, 1)", "site.*##+js(set, two, 2)"], {parts});
    assert.deepEqual([window.one, window.two], [1, 2]);
  }
});

test("the table is cut where the script looks", () => {
  const sites = Array.from({length: 300}, (_, at) => `site${at}.example`);
  const {names, sets, rules, sites: count} = tableOf(sites.map((site, at) => `${site}##+js(set, mark, ${at})`), 8);
  assert.deepEqual([count, names.length, sets.length, rules.length], [300, 8, Math.ceil(300 / SCRIPT.PART), Math.ceil(300 / SCRIPT.PART)]);
  for (const site of sites)
    assert.match(names[SCRIPT.partOf(site, 8)], new RegExp(` ${site}:\\d+ `));
  assert.ok(names.every(text => text.length > 300), "no part is left empty by a poor spread");
  assert.equal(open(script(""), sites.map((site, at) => `${site}##+js(set, mark, ${at})`), {url: "https://site77.example/", parts: 8}).window.mark, 77);
});

test("sites with the same rules share one set", () => {
  const {sets} = tableOf(["a.example,b.example##+js(set, one, 1)", "b.example,a.example##+js(set, two, 2)", "c.example##+js(set, one, 1)"]);
  assert.deepEqual(sets.map(text => JSON.parse(text)), [[[0, 1], [0]]]);
});

test("the file of the table is in plain letters, whatever the rules say", () => {
  const rule = ["rmnt", "script", "\u0440\u0435\u043a\u043b\u0430\u043c\u0430 it's \\d+\u2028\n\"}"];
  const file = tableFile({names: [" site.example:0 "], sets: ["[[0]]"], rules: [JSON.stringify([rule])], off: "[]"});
  assert.match(file, /^[\x20-\x7e\n]+$/);
  const seen = [];
  new Function("titerCounters", "self", file)((names, _sets, rules, off) => seen.push(names[0](), JSON.parse(rules[0]()), JSON.parse(off())), {});
  assert.deepEqual(seen, [" site.example:0 ", [rule], []]);
});

test("a page of a site that is not in the table reads its names only, and nothing else of it", () => {
  const {window} = new JSDOM("", {url: "https://www.constructor.example/", runScripts: "outside-only"});
  window.Response = Response;
  window.eval(SOURCE);
  const asked = [], never = () => assert.fail("read");
  const names = Array.from({length: 1024}, (_, at) => () => (asked.push(at), " other.example:0 "));
  window.titerCounters(names, [never], [never], never);
  assert.equal(asked.length, 6, "the three names of the site, and each with any ending");
  for (const host of ["constructor", "__proto__", "tostring"]) {
    const page = new JSDOM("", {url: `http://${host}/`, runScripts: "outside-only"}).window;
    page.Response = Response;
    page.eval(SOURCE);
    page.titerCounters(names, [never], [never], never);
  }
});

test("a rule holds for its site, the sites below, and names with any ending", () => {
  const seen = (filter, url) => open(script(""), [filter], {url}).window.mark;
  assert.equal(seen("site.example##+js(set, mark, 1)", "https://a.site.example/"), 1);
  assert.equal(seen("site.example##+js(set, mark, 1)", "https://othersite.example/"), undefined);
  assert.equal(seen("site.*##+js(set, mark, 1)", "https://www.site.co.uk/"), 1);
  assert.equal(seen("site.*##+js(set, mark, 1)", "https://site.net/"), 1);
  assert.equal(seen("site.example,~a.site.example##+js(set, mark, 1)", "https://a.site.example/"), undefined);
});

test("exceptions lift one rule or all of a site", () => {
  const both = ["site.example##+js(set, one, 1)", "site.example##+js(set, two, 1)"];
  const {window} = open("", [...both, "www.site.example#@#+js(set, one, 1)"]);
  assert.deepEqual([window.one, window.two], [undefined, 1]);
  assert.equal(tableOf([...both, "site.example#@#+js()"]).sites, 0);
});

test("set: a constant is there before the page and stays, also deep in an object made later", () => {
  const {window} = open(script(`
    adblock = true; config = {ads: {on: true, other: 1}}; var kept = config.ads.other;
    config = {ads: {on: true}}; seen = [adblock, config.ads.on, typeof check, check()];`),
  ["site.example##+js(set, adblock, false)", "site.example##+js(set, config.ads.on, false)", "site.example##+js(set, check, trueFunc)"]);
  assert.deepEqual([...window.seen], [false, false, "function", true]);
  assert.equal(window.kept, 1);
});

test("set: another kind of value the page needs is let through; as, json and runAt work", async () => {
  const {window} = open(script("state = 'text'; later = 1;"), ["site.example##+js(set, state, 1)",
    "site.example##+js(set, ask, true, as, resolved)", "site.example##+js(trusted-set, data, json:{\"a\": [1]})",
    "site.example##+js(set, later, 5, runAt, end)"]);
  await wait(10);
  assert.equal(window.state, "text");
  assert.equal(await window.ask, true);
  assert.deepEqual(JSON.parse(JSON.stringify(window.data)), {a: [1]});
  assert.equal(window.later, 5);
});

test("aopr, aopw: the script that touches the name ends, others run, and no error is reported", () => {
  const {window} = open(script("onerror = () => { reported = true; }") + script("before = 1; canRunAds; after = 1;") + script("PopAds = 1; popped = 1;") + script("other = 1;"),
    ["site.example##+js(aopr, canRunAds)", "site.example##+js(aopw, PopAds)"]);
  assert.deepEqual([window.before, window.after, window.popped, window.other, window.reported], [1, undefined, undefined, 1, undefined]);
});

test("acs: only the inline script with the text ends", () => {
  const {window} = open(script("document.getElementById('x'); wall = 1; /* adblock */") + script("document.getElementById('x'); fine = 1;"),
    ["site.example##+js(acs, document.getElementById, adblock)"]);
  assert.deepEqual([window.wall, window.fine], [undefined, 1]);
});

test("aost: a call from a function with that name ends", () => {
  const {window} = open(script("function adsBlocked() { return Math.random(); } try { adsBlocked(); got = 1; } catch { got = 0; } fine = Math.random() >= 0;"),
    ["site.example##+js(aost, Math.random, adsBlocked)"]);
  assert.deepEqual([window.got, window.fine], [0, true]);
});

test("timers: a named one does nothing, others run, and a wait is cut short", async () => {
  const {window} = open(script("setTimeout(function() { adblockWall = 1; }, 5); setTimeout(() => { fine = 1; }, 5); setTimeout(() => { countdown = 1; }, 1000);" +
    "setTimeout(() => { exact = 1; }, 7);"),
  ["site.example##+js(nostif, adblockWall)", "site.example##+js(nostif, exact, 7)", "site.example##+js(nano-stb, countdown, 1000, 0.02)"]);
  await wait(80);
  assert.deepEqual([window.adblockWall, window.fine, window.countdown, window.exact], [undefined, 1, 1, undefined]);
});

test("listeners: by kind, by text, and only on the elements named", () => {
  const {window, document} = open("<a id=a></a><a id=b></a>" + script("for (const n of ['a', 'b']) document.getElementById(n).addEventListener('click', () => { popunder = n; });" +
    "document.addEventListener('click', () => { fine = 1; });"),
  ["site.example##+js(aeld, click, popunder, elements, #a)"]);
  document.getElementById("a").click();
  assert.deepEqual([window.popunder, window.fine], [undefined, 1]);
  document.getElementById("b").click();
  assert.equal(window.popunder, "b");
});

test("fetch: a bait is answered as if it had loaded, without a request", async () => {
  const {window, sent} = open("", ["site.example##+js(no-fetch-if, adsbygoogle.js method:HEAD)", "site.example##+js(no-fetch-if, /ad-config/, emptyObj)",
    "site.example##+js(no-fetch-if, length.example, length:20-30)"]);
  const bait = await window.fetch("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js", {method: "HEAD", mode: "no-cors"});
  assert.deepEqual([bait.type, bait.status], ["opaque", 0]);
  const config = await window.fetch("/ad-config.json");
  assert.deepEqual([config.ok, config.status, config.url, await config.json()], [true, 200, "https://www.site.example/ad-config.json", {}]);
  const {length} = await (await window.fetch("https://length.example/")).text();
  assert.ok(length >= 20 && length <= 30);
  assert.equal(sent.length, 0);
  await window.fetch("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js");
  assert.equal(sent.length, 1);
});

test("XMLHttpRequest: the same, with all its events", async () => {
  const {window} = open(script(`log = [];
    const x = new XMLHttpRequest(); x.open("GET", "https://ads.example/banner.js"); x.onreadystatechange = () => log.push(x.readyState);
    x.onload = () => log.push(x.status, x.responseText); x.onerror = () => log.push("error"); x.onloadend = () => log.push("end"); x.send();
    const y = new XMLHttpRequest(); y.open("GET", "https://ads.example/list"); y.responseType = "json"; y.onload = () => log.push(JSON.stringify(y.response)); y.send();`),
  ["site.example##+js(no-xhr-if, ads.example/banner)", "site.example##+js(no-xhr-if, /list$/ method:GET, emptyArr)"]);
  await wait(30);
  assert.deepEqual([...window.log], [4, 200, "", "end", "[]"]);
});

test("answers: parts of JSON are removed or set, text and playlists are changed", async () => {
  const data = JSON.stringify({ads: [1], page: {items: [{type: "ad"}, {type: "news", ad: {id: 1}}], adsOn: true}});
  const {window} = open("", [
    "site.example##+js(json-prune-fetch-response, ads page.items.[].ad, , propsToMatch, /feed)",
    "site.example##+js(json-edit-fetch-response, .page.items.*[?.type==\"ad\"], propsToMatch, /feed)",
    "site.example##+js(trusted-json-edit-fetch-response, ..adsOn=false, propsToMatch, /feed)",
    "site.example##+js(trusted-rpfr, /\"adblock\":true/, \"adblock\":false, /state)",
    "site.example##+js(m3u-prune, /ads\\.example/, .m3u8)",
    "site.example##+js(xml-prune, 'Period[id*=\"ad\"]', , .mpd)"
  ], {answers: {
    "https://www.site.example/feed": data, "https://www.site.example/state": "{\"adblock\":true}",
    "https://www.site.example/v.m3u8": "#EXTM3U\n#EXTINF:5,\nhttps://ads.example/1.ts\n#EXTINF:5,\nhttps://film.example/1.ts\n#EXT-X-ENDLIST",
    "https://www.site.example/v.mpd": "<MPD><Period id=\"ad-1\"/><Period id=\"film\"/></MPD>"
  }});
  const text = async path => (await window.fetch(`https://www.site.example${path}`)).text();
  assert.deepEqual(JSON.parse(await text("/feed")), {page: {items: [{type: "news"}], adsOn: false}});
  assert.equal(await text("/state"), "{\"adblock\":false}");
  assert.equal(await text("/v.m3u8"), "#EXTM3U\n#EXTINF:5,\nhttps://film.example/1.ts\n#EXT-X-ENDLIST");
  assert.equal(await text("/v.mpd"), "<MPD><Period id=\"film\"/></MPD>");
});

test("JSON.parse: the older paths with [-], needed paths, and both kinds of JSONPath", () => {
  const read = (filter, value) => JSON.parse(JSON.stringify(open("", [filter]).window.JSON.parse(JSON.stringify(value))));
  assert.deepEqual(read("site.example##+js(json-prune, list.[-].ad)", {list: [{ad: {a: 1}}, {b: 1}]}), {list: [{b: 1}]});
  assert.deepEqual(read("site.example##+js(json-prune, ads, other)", {ads: 1}), {ads: 1});
  assert.deepEqual(read("site.example##+js(json-edit, $.a[*)", {a: [1]}), {a: [1]}, "a bracket that is never closed ends the reading");
  assert.deepEqual(read("site.example##+js(json-prune, *.ad)", {x: {ad: 1, b: 2}}), {x: {b: 2}});
  assert.deepEqual(read("site.example##+js(json-edit, $..item[?@.kind==\"ad\"])", {item: [{kind: "ad"}, {kind: "x"}]}), {item: [{kind: "x"}]});
  assert.deepEqual(read("site.example##+js(json-edit, ..node[?.*.name==\"Sponsored\"])", {edges: [{node: {c: {name: "Sponsored"}}}, {node: {c: {name: "a"}}}]}),
    {edges: [{}, {node: {c: {name: "a"}}}]});
  assert.deepEqual(read("site.example##+js(trusted-json-edit, $./^ad_/=0)", {ad_a: 1, ad_b: 2, c: 3}), {ad_a: 0, ad_b: 0, c: 3});
  assert.deepEqual(read("site.example##+js(trusted-json-edit, $+={\"noAds\":true})", {a: 1}), {a: 1, noAds: true});
  assert.deepEqual(read("site.example##+js(trusted-json-edit, '$.a{0};$.b=2')", {b: 1}), {b: 2});
  assert.deepEqual(read("site.example##+js(trusted-json-edit, '$.a{0};$.b=2')", {a: 1, b: 1}), {a: 1, b: 1});
  assert.deepEqual(read("site.example##+js(trusted-json-edit, .u=repl({\"regex\":\"ad(s)?\"\\,\"replacement\":\"x\"}))", {u: "ads-1"}), {u: "x-1"});
});

/* A browser lets observers work between reading a script and running it; jsdom does not, so only the text is judged. */
test("scripts in the page are emptied or changed", async () => {
  const {document} = open(script("/* adblock wall */ wall = 1;") + script("enabled = true; config = 1;"),
    ["site.example##+js(rmnt, script, adblock wall)", "site.example##+js(rpnt, script, enabled = true, enabled = false)"]);
  await wait(5);
  assert.deepEqual([...document.scripts].map(node => node.textContent), ["", "enabled = false; config = 1;"]);
});

test("window.open: a pop-up is not opened, and a page that checks gets a window", () => {
  const {window} = open(script("a = open('https://ads.example/'); b = open('https://pop.example/x');"),
    ["site.example##+js(nowoif, ads.example)", "site.example##+js(nowoif, pop.example, 5)"]);
  assert.equal(window.a, null);
  assert.equal(window.b.closed, false);
});

test("arguments, results and methods", () => {
  const {window} = open("<a target=_blank id=x></a><p class=ad></p>" + script(`
      found = document.querySelector(".ad-zone").tagName; ran = [];
      x.click = undefined; try { Object.prototype.hasOwnProperty("test"); } catch { ran.push("threw"); }
      ran.push(atob(btoa("ads=1"))); ran.push(eval("adblock()"), eval("1+1")); ran.push(getComputedStyle(document.querySelector(".ad")).display);`),
  ["site.example##+js(trusted-replace-argument, document.querySelector, 0, json:\"body\", condition, .ad-zone)",
    "site.example##+js(trusted-suppress-native-method, Object.prototype.hasOwnProperty, '\"test\"')",
    "site.example##+js(trusted-replace-outbound-text, atob, ads=1, ads=0)", "site.example##+js(noeval-if, adblock)",
    "site.example##+js(spoof-css, .ad, display, flex)"]);
  assert.equal(window.found, "BODY");
  assert.deepEqual([...window.ran], ["threw", "ads=0", undefined, 2, "flex"]);
});

test("a tool that changes what it uses itself does not call itself", () => {
  const {window, errors} = open(script(`
      ran = [/^a/.test("abc"), /^https/.test("data:audio/mpeg;x"), "x-ad".includes("ad"), "a/b".split("/").length, "ad".replace("a", () => /^data/.test("data:audio/mpeg;x"))];`),
  ["site.example##+js(trusted-replace-argument, RegExp.prototype.test, 0, https://, condition, /^data:audio/)",
    "site.example##+js(trusted-replace-argument, String.prototype.includes, 0, none, condition, ad)",
    "site.example##+js(trusted-replace-argument, String.prototype.split, 0, -, condition, /^,$/)",
    "site.example##+js(trusted-replace-argument, String.prototype.replace, 0, d, condition, /^a$/)"]);
  assert.deepEqual([...errors], []);
  assert.deepEqual([...window.ran], [true, true, false, 2, "afalse"], "what the page's own code calls meanwhile is still changed");
});

test("what is set on every object does not turn up when a page goes through an object's names", () => {
  const {window, errors} = open(script(`
      names = []; for (const name in {own: 1}) names.push(name);
      value = ({})._setAds; const kept = {}; kept._setAds = 5; later = Object.keys(kept);
      first = {}; first.player = {ads: true}; others = [first.player.ads, ({}).player, Object.keys(first).join()];`),
  ["site.example#$#override-property-read Object.prototype._setAds noopFunc", "site.example##+js(set, Object.prototype.player.ads, false)"]);
  assert.deepEqual([...window.names], ["own"]);
  assert.equal(typeof window.value, "function");
  assert.equal(window.later.join(), "_setAds");
  assert.deepEqual([...window.others], [false, undefined, "player"]);
  assert.deepEqual([...errors], []);
});

test("cookies, storage, attributes and links", async () => {
  const {window, document} = open("<body oncontextmenu='return false' class='locked x'><a href='https://r.example/?to=https%3A%2F%2Fshop.example%2F'>x</a>" +
    script("document.cookie = 'adtest=1'; localStorage.setItem('wall', '1');"), [
    "site.example##+js(set-cookie, seen, true)", "site.example##+js(set-cookie, evil, <script>)", "site.example##+js(remove-cookie, adtest)",
    "site.example##+js(set-local-storage-item, seen, 1)", "site.example##+js(ra, oncontextmenu)", "site.example##+js(rc, locked)",
    "site.example##+js(href-sanitizer, a[href*=\"?to=\"], ?to)"]);
  window.dispatchEvent(new window.Event("beforeunload"));
  await wait(20);
  assert.equal(document.cookie, "seen=true");
  assert.equal(window.localStorage.getItem("seen"), "1");
  assert.equal(document.body.hasAttribute("oncontextmenu"), false);
  assert.equal(document.body.className, "x");
  assert.equal(document.querySelector("a").href, "https://shop.example/");
});

test("the second way of writing becomes the same tools", () => {
  const filter = "site.example#$#override-property-read adblock false; abort-on-property-read tester; replace-outbound-value atob '/\"on\":true/' '\"on\":false'; " +
    "json-override isActive false isUnregistered; replace-argument document.querySelector 0 adblock none";
  const {window} = open(script("a = atob(btoa('{\"on\":true}')); b = adblock; c = JSON.parse('{\"isActive\":1,\"isUnregistered\":0}').isActive;" +
    "d = JSON.parse('{\"isActive\":1}').isActive; e = document.querySelector('adblock'); f = 1;") + script("tester; g = 1;"), [filter]);
  assert.deepEqual([window.a, window.b, window.c, window.d, window.e, window.f, window.g], ["{\"on\":false}", false, false, 1, null, 1, undefined]);
});

test("one broken rule keeps no other from its work", () => {
  const {window} = open("", ["site.example##+js(json-edit, .[?)", "site.example##+js(set, fine, 1)"]);
  assert.equal(window.fine, 1);
});

test("calls are split as the lists write them", () => {
  assert.deepEqual(splitCall("nostif, a\\, b, 5"), ["nostif", "a, b", "5"]);
  assert.deepEqual(splitCall("ra, x, 'a, b'"), ["ra", "x", "a, b"]);
  assert.deepEqual(splitCall("nowoif, , 10"), ["nowoif", "", "10"]);
  assert.deepEqual(splitCall("rpnt, #text, /x/, , sedCount, 1"), ["rpnt", "#text", "/x/", "", "sedCount", "1"]);
  assert.deepEqual(splitSnippets("a 'b c' d\\ e; f /\\\\d+/"), [["a", "b c", "d e"], ["f", "/\\d+/"]]);
});

test("tools that can write into a page are only taken from a list that is trusted with them", () => {
  const lines = ["a.example##+js(trusted-set-constant, x, 1)", "a.example##+js(rpnt, script, a, b)", "a.example##+js(json-edit, .a)", "a.example##+js(set, x, 1)"];
  const rulesFrom = trusted => {
    const tables = new CounterTables(TOOLS, []);
    lines.forEach(line => tables.add(parseLine(line), trusted));
    return [tables.rules.length, [...tables.skipped.values()].reduce((sum, count) => sum + count, 0)];
  };
  assert.deepEqual([rulesFrom(true), rulesFrom(false)], [[4, 0], [1, 3]]);
});

test("of any other list only counter-scripts are taken that can put nothing of its author into a page", () => {
  const taken = line => {
    const tables = new CounterTables(TOOLS, []);
    tables.add(parseLine(`a.example##+js(${line})`), false);
    return tables.rules.length === 1;
  };
  for (const line of ["set-attr, iframe, srcdoc, x", "set-attr, form, action, https://x.example/", "set, config, json:{\"a\":1}", "set, config, {\"a\":1}", "ra, sandbox, iframe",
    "no-fetch-if, /x/, json:{}", "no-xhr-if, /x/, text", "set-cookie, a, 1", "json-prune, a", "href-sanitizer, a, ?u"])
    assert.ok(!taken(line), line);
  for (const line of ["set, a.b, noopFunc", "set, a.b, {}", "set, a.b, undefined", "set, a.b, 0", "no-xhr-if, /x/", "aeld, mouseup, send", "aopr, a.b", "acs, a, b", "nostif, a"])
    assert.ok(taken(line), line);
});

test("no name is left in a page, not even in an empty frame that was there before the script", () => {
  const page = open("<!doctype html><p></p>", ["www.site.example##+js(set, a, 1)"]);
  assert.equal(page.window.titerCounters, undefined);
  assert.match(tableFile({names: [], sets: [], rules: [], off: "[]"}), /delete self\.titerCounters;\n$/);
  page.window.close();
});
