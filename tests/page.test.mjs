/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Runs src/page.js in a page of its own, answered by the real tables.
 */
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {JSDOM} from "jsdom";
import {Cosmetic, scoped} from "../src/lib/cosmetic.js";
import {bloom} from "../tools/bloom.mjs";
import {CosmeticTables} from "../src/lib/tables.js";
import {separate} from "../tools/cosmetic.mjs";
import {parseLine} from "../src/lib/filters.js";
import {skipsOf} from "../tools/skips.mjs";

const SOURCE = readFileSync(new URL("../src/page.js", import.meta.url), "utf8");
const wait = ms => new Promise(done => setTimeout(done, ms));

async function open(html, lines = [], {off = false, early = [], fails = false, watch = null, path = "", social = [], quiet = false} = {}) {
  const collected = new CosmeticTables();
  lines.forEach(line => collected.add(parseLine(line)));
  social.forEach(line => collected.add(parseLine(line), "social"));
  if (quiet)
    collected.addPage({pattern: "||site.example^", all: false});
  const {groups, ...tables} = separate(JSON.parse(JSON.stringify(collected)));
  const cosmetic = new Cosmetic([tables, ...Object.entries(groups).map(([id, part]) => scoped(part, id))]);
  const {window} = new JSDOM(html, {url: `https://www.site.example/${path}`, runScripts: "outside-only", pretendToBeVisual: true});
  const {document} = window, messages = [];
  const insert = css => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
  };
  let tell = null;
  window.chrome = {runtime: {
    onMessage: {addListener: listener => { tell = listener; }},
    async sendMessage(message) {
      messages.push(message);
      if (message.type === "names")
        return insert(cosmetic.forTokens(message.names, "www.site.example", window.location.href));
      if (off)
        return {off};
      if (fails)
        return {error: "no tables"};
      const {css, steps, generic, names} = cosmetic.forPage(message.url, message.host);
      insert(css);
      return {steps, generic, names};
    }
  }};
  if (watch) {
    const made = window.Set;
    window.Set = class extends made { constructor(...args) { super(...args); watch.push(this); } };
  }
  /* A script cannot make a click that counts as a person's, so the listener is called with one. */
  let clicked = null;
  const listen = window.addEventListener.bind(window);
  window.addEventListener = (type, listener, ...more) => {
    if (type === "click")
      clicked = listener;
    listen(type, listener, ...more);
  };
  window.eval(SOURCE.replace("__NAMES__", JSON.stringify(bloom(Object.keys(tables.generic))))
    .replace("__SKIPS__", () => JSON.stringify(skipsOf(lines.map(parseLine)))));
  early.forEach(url => tell({type: "blocked", url}));
  await wait(20);
  const shown = selector => [...document.querySelectorAll(selector)].filter(node => {
    for (let at = node; at; at = at.parentElement) {
      if (window.getComputedStyle(at).display === "none")
        return false;
    }
    return true;
  }).length;
  return {window, document, messages, shown, clicked, blocked: url => tell({type: "blocked", url})};
}

test("known ids and classes are reported once and hidden, also when they come later", async () => {
  const page = await open('<div class="adbox a">1</div><p class="text">2</p>', ["##.adbox", "###late-ad"]);
  assert.equal(page.shown(".adbox"), 0);
  assert.equal(page.shown(".text"), 1);
  const late = page.document.createElement("div");
  late.id = "late-ad";
  page.document.body.append(late);
  await wait(120);
  assert.equal(page.shown("#late-ad"), 0);
  const names = page.messages.filter(({type}) => type === "names").flatMap(message => message.names);
  assert.deepEqual([...names].sort(), ["#late-ad", ".adbox"]);
  page.window.close();
});

test("text tests, nested :has(), removal and styles are carried out", async () => {
  const page = await open(`<div class="card"><p><i>Promoted</i></p></div><div class="card"><p><i>News</i></p></div>
    <div class="wall">x</div><div class="bar" style="top:50px">y</div><span>Ad</span><b>next</b>`, [
    "site.example##.card:has(p > i:has-text(Promoted))", "site.example##.wall {remove:true;}",
    "site.example##.bar:has-text(y) {top:0px;}", "site.example##span:has-text(/^ad$/i) + b"
  ]);
  assert.equal(page.shown(".card"), 1);
  assert.equal(page.document.querySelector(".wall"), null);
  assert.equal(page.document.querySelector(".bar").style.top, "0px");
  assert.equal(page.shown("b"), 0);
  page.window.close();
});

test("the element tests and walks the lists use are carried out", async () => {
  const page = await open(`<div class="a"><p><b>Ad</b></p></div><div class="b"><p>x</p></div><i data-x="1">t</i><section class="lock y"><u>1</u></section>
    <em>long enough</em><em>short</em><q style="position:fixed">s</q><q>t</q>`, [
    "site.example##b:has-text(Ad):upward(2)", "site.example##.b > p:upward(.b)", "site.example###nothing:upward(1)",
    "site.example##i:matches-attr(/^data-/=1):remove-attr(/^data-/)", "site.example##section.lock:remove-class(lock)",
    "site.example##em:min-text-length(8)", "site.example##q:matches-css(position: fixed)", "site.example##:xpath(//section/u)",
    "site.example##:matches-path(/other/) q", "site.example##p:not(:has-text(Ad)):style(color: red)"
  ]);
  assert.deepEqual([page.shown(".a"), page.shown(".b"), page.shown("em"), page.shown("q"), page.shown("u")], [0, 0, 1, 1, 0]);
  assert.equal(page.document.querySelector("i").attributes.length, 0);
  assert.equal(page.document.querySelector("section").className, "y");
  assert.match(page.document.querySelector(".b p").getAttribute("style"), /red/);
  page.window.close();
});

test("a bait is left alone, the ad with the same name is not", async () => {
  const page = await open("<main></main>", ["##.adsbox", "##.ad-slot"]);
  const put = (name, box, text = "") => {
    const node = page.document.createElement("div");
    node.className = name;
    node.textContent = text;
    node.getBoundingClientRect = () => ({width: 0, height: 0, right: 0, bottom: 0, ...box});
    page.document.querySelector("main").append(node);
    return node;
  };
  put("adsbox", {width: 1, height: 1, right: -9998, bottom: 5}, "\u00a0");
  const slot = put("ad-slot", {width: 300, height: 1, right: 300, bottom: 5});
  await wait(120);
  assert.deepEqual([page.shown(".adsbox"), page.shown(".ad-slot")], [1, 1]);
  slot.append(page.document.createElement("iframe"));
  await wait(120);
  assert.deepEqual([page.shown(".adsbox"), page.shown(".ad-slot")], [1, 0]);
  page.window.close();
});

test("a blocked frame goes together with the box that held only it and its label", async () => {
  const page = await open(`<main><div id="slot" style="height:250px"><span>Advertisement</span><div id="inner">
    <iframe src="https://ads.example/f"></iframe></div></div>
    <div id="story"><img src="https://ads.example/i.png"><p>Text of the story</p></div>
    <div id="form"><iframe src="https://ads.example/f"></iframe><input></div></main>`);
  page.blocked("https://ads.example/f");
  page.blocked("https://ads.example/i.png");
  await wait(120);
  assert.equal(page.shown("#slot"), 0);
  assert.equal(page.shown("#story"), 1);
  assert.equal(page.shown("#story img"), 0);
  assert.equal(page.shown("#form"), 1);
  assert.equal(page.shown("main"), 1);
  page.window.close();
});

test("nothing happens on a site where blocking is off", async () => {
  const page = await open('<div class="adbox">1</div>', ["##.adbox"], {off: true});
  assert.equal(page.shown(".adbox"), 1);
  assert.equal(page.messages.length, 1);
  page.window.close();
});

test("a link to a page that only counts the click leads straight to the address in it", async () => {
  const page = await open("<p></p>", ["||count.example/go?$doc,urlskip=?url", "||odd.example/$doc,urlskip=?u -base64", "||part.example/$doc,to=com,urlskip=?u"]);
  const lead = async (href, isTrusted = true) => {
    const link = page.document.createElement("a");
    link.href = href;
    link.append(page.document.createElement("b"));
    page.clicked({isTrusted, composedPath: () => [link.firstChild, link, page.document.body, page.document, page.window]});
    return link.href;
  };
  assert.equal(await lead("https://count.example/go?id=1&url=https%3A%2F%2Fshop.example%2Fa%3Fb%3D1"), "https://shop.example/a?b=1");
  for (const same of ["https://count.example/go?url=javascript%3Aalert(1)", "https://count.example/go?url=%2Fa", "https://count.example/go?id=1",
    "https://other.example/go?url=https%3A%2F%2Fshop.example%2F", "https://odd.example/?u=https%3A%2F%2Fshop.example%2F"])
    assert.equal(await lead(same), same);
  const long = `https://count.example/go?a=${"b".repeat(1000)}&url=https%3A%2F%2Fshop.example%2F`;
  assert.equal(await lead(long), long, "a long address takes no time");
  const untrusted = "https://count.example/go?url=https%3A%2F%2Fshop.example%2F";
  assert.equal(await lead(untrusted, false), untrusted);
});

const PICTURE = '<main><img src="https://ads.example/i.png"><p>Text</p></main>', ADDRESS = "https://ads.example/i.png";

test("where blocking is off, what another plugin blocks stays as it is, told early or late", async () => {
  for (const how of [{off: true}, {fails: true}]) {
    const page = await open(PICTURE, [], {...how, early: [ADDRESS]});
    page.blocked(ADDRESS);
    await wait(120);
    assert.equal(page.shown("img"), 1, JSON.stringify(how));
    page.window.close();
  }
});

test("what was blocked before the page knew that blocking is on is closed then", async () => {
  const page = await open(PICTURE, [], {early: [ADDRESS]});
  assert.equal(page.shown("img"), 0);
  page.window.close();
});

test("a filter for an address that ends in a word is carried out", async () => {
  const page = await open("<b>1</b><i>2</i>", ["site.example##:matches-path(/a/item) b", "site.example##:matches-path(/b/item) i"], {path: "a/item"});
  assert.deepEqual([page.shown("b"), page.shown("i")], [0, 1]);
  page.window.close();
});

/* Counts what a page that changes all the time makes the script do. */
async function busy(changes) {
  const page = await open("<main></main>", ["##.adbox", "site.example##.card:has-text(/^Promoted$/)"]), {document, window} = page, main = document.querySelector("main");
  for (let at = 0; at < 60; at++)
    page.blocked(`https://ads.example/${at}`);
  await wait(200);
  const work = {pictures: 0, expressions: 0};
  const find = window.Document.prototype.querySelectorAll, make = window.RegExp;
  window.Document.prototype.querySelectorAll = function (css) {
    work.pictures += css.startsWith("iframe[src]") ? 1 : 0;
    return find.call(this, css);
  };
  window.RegExp = new Proxy(make, {construct: (target, args) => { work.expressions++; return Reflect.construct(target, args); }});
  for (let round = 0; round < changes; round++) {
    const card = document.createElement("div");
    card.className = `card c${round}`;
    card.textContent = round % 2 ? "Promoted" : "News";
    main.append(card);
    await wait(70);
  }
  await wait(200);
  work.shown = page.shown(".card");
  page.window.close();
  return work;
}

test("a page that changes all the time is not searched for pictures as a whole each time, nor are expressions made anew", async () => {
  const work = await busy(12);
  assert.equal(work.shown, 6);
  assert.ok(work.pictures <= 1, `${work.pictures} searches of the whole page`);
  assert.ok(work.expressions <= 1, `${work.expressions} expressions`);
});

test("a page with ever new names does not fill the memory", async () => {
  const sets = [];
  const page = await open("<main></main>", ["##.adbox"], {watch: sets}), main = page.document.querySelector("main");
  for (let part = 0; part < 6; part++) {
    main.innerHTML = Array.from({length: 5000}, (_, at) => `<i class="n${part}-${at}"></i>`).join("");
    await wait(150);
  }
  assert.ok(sets.length && sets.every(set => set.size <= 20000), `${sets.map(set => set.size)}`);
  main.innerHTML = '<b class="adbox">1</b>';
  await wait(700);
  assert.equal(page.shown(".adbox"), 0, "a name of the lists is still found");
  page.window.close();
});

test("a class that is not there is taken off once and for all, not again and again", async () => {
  const page = await open(`<section class="lock y"><u>1</u></section>`, ["site.example##section:remove-class(lock)"]);
  const section = page.document.querySelector("section");
  assert.equal(section.className, "y");
  let changes = 0;
  new page.window.MutationObserver(records => { changes += records.length; }).observe(section, {attributes: true});
  section.classList.add("z");
  await wait(700);
  assert.deepEqual([changes, section.className], [1, "y z"]);
  page.window.close();
});

test("what was closed for a blocked address opens again when the site puts something else there", async () => {
  const ad = "https://ads.example/a.png", page = await open(`<main><div id="box"><span>Advertisement</span><img id="pic" src="${ad}"></div><div id="note"><img src="${ad}"></div></main>`, ["##.adbox"]);
  page.blocked(ad);
  assert.deepEqual([page.shown("#pic"), page.shown("#box"), page.shown("#note")], [0, 0, 0]);
  page.document.querySelector("#note").append("Read this instead");
  await wait(30);
  assert.deepEqual([page.shown("#note"), page.shown("#note img"), page.shown("#box")], [1, 0, 0]);
  page.document.querySelector("#pic").src = "https://www.site.example/photo.png";
  await wait(30);
  assert.deepEqual([page.shown("#pic"), page.shown("#box")], [1, 1]);
  page.document.querySelector("#pic").src = "https://ads.example/b.png";
  page.blocked("https://ads.example/b.png");
  await wait(100);
  assert.deepEqual([page.shown("#pic"), page.shown("#box")], [0, 0]);
});

test("what the site itself had hidden or styled is as it was when it opens again", async () => {
  const ad = "https://ads.example/a.png", page = await open(`<main><img id="pic" style="display: inline-block" src="${ad}"></main>`, ["##.adbox"]);
  page.blocked(ad);
  assert.equal(page.shown("#pic"), 0);
  page.document.querySelector("#pic").src = "/photo.png";
  await wait(30);
  assert.equal(page.document.querySelector("#pic").getAttribute("style").trim(), "display: inline-block;");
});

test("where the ad lists make an exception the page asks for the names of the switches only", async () => {
  const page = await open('<div class="adbox">1</div><div class="share">2</div>', ["##.adbox"], {social: ["##.share"], quiet: true});
  assert.deepEqual([page.shown(".adbox"), page.shown(".share")], [1, 0]);
  assert.deepEqual(page.messages.filter(({type}) => type === "names").map(({names}) => [...names]), [[".share"]]);
});
