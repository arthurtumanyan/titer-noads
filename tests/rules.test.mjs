/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The built package as a browser reads it. The rules are judged by Firefox's own code when
 * FIREFOX_DNR names its ExtensionDNR.sys.mjs and SUFFIXES the file of publicsuffix.org.
 */
import assert from "node:assert/strict";
import {existsSync, readdirSync, readFileSync, statSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {Cosmetic} from "../src/lib/cosmetic.js";
import {covers, hostOfUrl} from "../src/lib/names.js";
import {apart, forMozilla, MAX_ADDRESS, notOpened, re2Takes, tellsAddress} from "../src/lib/network.js";
import {hash} from "../tools/bloom.mjs";
import {knownSites} from "../tools/known-sites.mjs";
import {hasReadableNames, readable} from "../tools/readable.mjs";
import {isSlow} from "./slow.mjs";
import {answerRules} from "../src/lib/answers.js";
import {loadMatcher, suffixList} from "./browser-rules.mjs";
import {wholeLists} from "./whole.mjs";

const {BUILD = "build/plugin", FIREFOX_DNR, SUFFIXES} = process.env;
const GUARANTEED_RULES = 30000, REGEX_RULES = 1000;
const read = name => JSON.parse(readFileSync(join(BUILD, name), "utf8"));
const lists = read("chrome/manifest.json").declarative_net_request.rule_resources.map(({id}) => id);
const rulesets = Object.fromEntries(lists.map(id => [id, read(`chrome/rules/${id}.json`)]));
const forFirefox = Object.fromEntries(lists.map(id => [id, read(`firefox/rules/${id}.json`)]));

const LANGUAGES = ["german", "french", "spanish", "italian", "portuguese", "dutch"];

test("every list there is fits in what a browser guarantees, those for languages one at a time", () => {
  const start = lists.filter(id => !LANGUAGES.includes(id));
  for (const together of [start, ...LANGUAGES.map(language => [...start.filter(id => id !== "regional"), language])]) {
    const all = together.flatMap(id => rulesets[id]);
    assert.ok(all.length < GUARANTEED_RULES, `${together.at(-1)}: ${all.length} rules`);
    assert.ok(all.filter(rule => rule.condition.regexFilter).length < REGEX_RULES);
  }
});

const standIns = [...new Set(Object.values(rulesets).flat().map(rule => rule.action.redirect?.extensionPath).filter(Boolean))].map(path => path.slice(1));

test("a test that asks an ad server for a small file gets the plugin's own", wholeLists, () => {
  const answer = (address, type) => rulesets.ads.find(({condition}) => condition.urlFilter === address && condition.resourceTypes.includes(type))?.action.redirect;
  assert.deepEqual(answer("||googleads.g.doubleclick.net/favicon.ico", "image"), {extensionPath: "/stand-ins/32x32.png"});
  assert.deepEqual(answer("||pagead2.googlesyndication.com/pagead/show_ads.js", "xmlhttprequest"), {extensionPath: "/stand-ins/noop.js"});
});

test("the counter-script table has every site where the script looks for it, with rules that are there", wholeLists, () => {
  const page = {Response, setTimeout, clearTimeout, document: null, MutationObserver: class { observe() {} }};
  runInNewContext(`var self = globalThis;${readFileSync(join(BUILD, "chrome/counter.js"), "utf8")}`, page);
  const {partOf, PART} = page.titerCounters, file = readFileSync(join(BUILD, "chrome/counters.js"), "utf8"), seen = [];
  assert.deepEqual(readFileSync(join(BUILD, "firefox/counters.js"), "utf8"), file);
  assert.match(file, /^[\x20-\x7e\n]+$/, "a letter outside of these doubles what a browser keeps of the file");
  runInNewContext(file, {titerCounters: (...parts) => seen.push(...parts), self: {}});
  const [names, sets, rules, off] = seen, whole = parts => parts.flatMap(part => JSON.parse(part()));
  const allSets = whole(sets), allRules = whole(rules);
  assert.ok(sets.slice(0, -1).every(part => JSON.parse(part()).length === PART) && rules.slice(0, -1).every(part => JSON.parse(part()).length === PART));
  let sites = 0;
  names.forEach((part, at) => {
    for (const [name, set] of part().trim().split(" ").filter(Boolean).map(entry => entry.split(":"))) {
      sites++;
      assert.equal(partOf(name, names.length), at, name);
      assert.ok(allSets[set].length && allSets[set].every(number => allRules[number]), name);
    }
    assert.ok(part().length < 4000, "a part is small enough for every page to read a few");
  });
  assert.equal(sites, read("report.json").counters.sites);
  assert.ok(sites > 20000 && JSON.parse(off()).every(([name, numbers]) => name && numbers.every(number => allRules[number])));
});

test("every file the manifests name is there, and no mark of the build is left", () => {
  for (const browser of ["chrome", "firefox"]) {
    const manifest = read(`${browser}/manifest.json`);
    const files = [manifest.action.default_popup, manifest.options_ui.page, ...Object.values(manifest.icons),
      ...manifest.content_scripts.flatMap(({js}) => js), manifest.background.service_worker || manifest.background.scripts[0],
      ...manifest.declarative_net_request.rule_resources.map(({path}) => path), "youtube.js", "youtube-shape.js", "counter.js", "counters.js", "noise.js", "signal.js", "picker.js", "blocked.html", "LICENSE",
      ...standIns, "THIRD-PARTY-NOTICES"];
    files.forEach(file => assert.ok(existsSync(join(BUILD, browser, file)), file));
    for (const file of ["page.js", "youtube.js"])
      assert.doesNotMatch(readFileSync(join(BUILD, browser, file), "utf8"), /__(NAMES|SHAPE|SKIPS)__/);
  }
});

test("the page script knows the ids and classes of what is always on, a list with a switch brings its own", () => {
  const {generic} = read("chrome/data/cosmetic.json"), page = readFileSync(join(BUILD, "chrome/page.js"), "utf8");
  const missing = (table, {hashes, bits}) => {
    const bytes = Buffer.from(bits, "base64");
    return Object.keys(table).filter(name => !Array.from({length: hashes}, (_, at) => hash(name, (at + 1) * 0x9e3779b1 >>> 0) % (bytes.length * 8)).every(bit => bytes[bit >> 3] & 1 << (bit & 7)));
  };
  assert.deepEqual(missing(generic, JSON.parse(/NAMES = (\{.*?\})[,;]/.exec(page)[1])), []);
  for (const id of read("chrome/data/base.json").groups) {
    const part = read(`chrome/data/cosmetic-${id}.json`);
    assert.ok(Object.keys(part.generic).length, id);
    assert.deepEqual(missing(part.generic, part.names), [], id);
  }
});

test("no site that everyone knows counts as a tab that ads open", () => {
  const popups = read("chrome/data/popups.json"), known = [...knownSites, "reddit.com", "msn.com"];
  assert.deepEqual(known.filter(name => popups.includes(name)), []);
});

test("every name reads as one, or Firefox drops the rule with all the others in it", () => {
  assert.deepEqual(["xn--ildcard-0c2c.shop.example", "xn--mnchen-3ya.example", "plain.example", "[::1]"].map(readable), [false, true, true, true]);
  assert.equal(hasReadableNames({condition: {initiatorDomains: ["plain.example", "xn--ildcard-0c2c.shop.example"]}}), false);
  assert.deepEqual(Object.values(rulesets).flat().filter(rule => !hasReadableNames(rule)), []);
});

test("page exceptions stay on the pages they name", wholeLists, () => {
  const cosmetic = new Cosmetic([read("chrome/data/cosmetic.json")]);
  assert.equal(cosmetic.forPage("https://example.com/", "example.com").generic, true);
  assert.ok(cosmetic.forPage("https://example.com/", "example.com").css.length > 10000);
  assert.equal(cosmetic.forPage("https://www.bild.de/", "www.bild.de").generic, false);
  assert.match(cosmetic.forPage("https://www.bild.de/", "www.bild.de").css, /(?:^|,)\.partner-ad[,{]/m, "a site's own rule holds where the general ones are lifted");
});

test("each browser gets the rules it can take, under the same numbers", wholeLists, () => {
  const waiting = Object.values(rulesets).flat().filter(rule => rule.condition.responseHeaders);
  assert.ok(waiting.length > 10 && waiting.every(rule => rule.action.type === "block"), "Chrome waits for an answer's headers only to block");
  const tooLarge = new Set(JSON.parse(readFileSync(new URL("../tools/too-large.json", import.meta.url), "utf8")));
  const idsOf = rules => new Set(rules.map(rule => rule.id));
  let beyond = 0;
  for (const id of lists) {
    const inChrome = idsOf(rulesets[id]), inFirefox = idsOf(forFirefox[id]);
    beyond += forFirefox[id].filter(rule => !inChrome.has(rule.id)).length;
    assert.deepEqual(forFirefox[id].filter(rule => inChrome.has(rule.id)), rulesets[id].filter(rule => inFirefox.has(rule.id)).map(forMozilla));
    assert.ok(rulesets[id].every(({id: number, condition}) => inFirefox.has(number) || condition.responseHeaders));
    assert.ok(forFirefox[id].every(({condition}) => !condition.responseHeaders));
    assert.ok(rulesets[id].every(({condition}) => !condition.regexFilter || (re2Takes(condition.regexFilter) && !tooLarge.has(condition.regexFilter))));
  }
  assert.ok(beyond > 10, "Firefox takes expressions with a look around");
  assert.equal(read("firefox/data/base.json").base, read("chrome/data/base.json").base);
});

test("Firefox accepts every rule and decides as the lists mean it", {skip: wholeLists.skip || !FIREFOX_DNR && "FIREFOX_DNR is not set"}, () => {
  const firefox = loadMatcher(FIREFOX_DNR, suffixList(SUFFIXES)), valid = {};
  for (const id of lists) {
    const {rules, failures} = firefox.validate(forFirefox[id]);
    assert.deepEqual(failures.map(({message}) => message), []);
    valid[id] = rules;
  }
  const off = firefox.validate([{id: 1, priority: 100, action: {type: "allowAllRequests"},
    condition: {requestDomains: ["quiet.example"], resourceTypes: ["main_frame"]}}]).rules;
  const decide = firefox.matcher(valid, off);
  const verdict = (url, initiator, type) => decide({url, initiator, type})?.rule.action.type;
  assert.equal(verdict("https://securepubads.g.doubleclick.net/tag/js/gpt.js", "https://news.example/", "script"), "redirect");
  assert.equal(verdict("https://securepubads.g.doubleclick.net/tag/js/gpt.js", "https://www.golf.com/", "script"), "block", "an exception to the stand-in");
  assert.equal(verdict("https://securepubads.g.doubleclick.net/gampad/x.gif", "https://news.example/", "image"), "block");
  assert.equal(verdict("https://an.yandex.ru/meta/1", "https://lenta.ru/", "xmlhttprequest"), "block");
  assert.equal(verdict("https://www.google-analytics.com/analytics.js", "https://news.example/", "script"), "redirect");
  assert.equal(verdict("https://googleads.g.doubleclick.net/favicon.ico?1", "https://news.example/", "image"), "redirect");
  assert.equal(verdict("https://pagead2.googlesyndication.com/pagead/show_ads.js", "https://news.example/", "xmlhttprequest"), "block", "an answer's address would tell a page which plugin this is");
  assert.equal(verdict("https://pagead2.googlesyndication.com/pagead/show_ads.js", "https://news.example/", "script"), "redirect");
  assert.equal(verdict("https://googleads.g.doubleclick.net/pagead/ads?client=1", "https://news.example/", "sub_frame"), "block");
  assert.equal(verdict("https://imasdk.googleapis.com/js/sdkloader/ima3.js", "https://news.example/", "script"), "redirect");
  assert.equal(verdict("https://js.stripe.com/v3/", "https://shop.example/", "script"), undefined);
  assert.equal(verdict("https://www.google.com/recaptcha/api.js", "https://shop.example/", "script"), "allow");
  assert.equal(verdict("https://github.com/", undefined, "main_frame"), undefined);
  assert.equal(verdict("https://cdn.example/jquery.js", "https://news.example/", "script"), undefined);
  assert.equal(verdict("https://rr1.googlevideo.com/videoplayback?id=1", "https://www.youtube.com/", "xmlhttprequest"), undefined);
  assert.equal(verdict("https://www.youtube.com/youtubei/v1/player", "https://www.youtube.com/", "xmlhttprequest"), undefined);
  assert.equal(verdict("https://abcdefgh.top/hello.json", "https://news.example/", "xmlhttprequest"), "block", "an expression with a look ahead");
  assert.equal(verdict("https://abcdefgh.top/team.json", "https://news.example/", "xmlhttprequest"), undefined);
  assert.equal(verdict("https://quiet.example/", undefined, "main_frame"), "allowAllRequests");
});

test("in Firefox a test by fetch() is led away, and what the lists say of single sites stays", {skip: wholeLists.skip || !FIREFOX_DNR && "FIREFOX_DNR is not set"}, () => {
  const firefox = loadMatcher(FIREFOX_DNR, suffixList(SUFFIXES)), valid = Object.fromEntries(lists.map(id => [id, firefox.validate(forFirefox[id]).rules]));
  const {rules, failures} = firefox.validate(answerRules("https://a.invalid/"));
  assert.deepEqual(failures, []);
  const decide = firefox.matcher(valid, rules), verdict = (url, initiator, type = "xmlhttprequest") => decide({url, initiator, type})?.rule.action;
  const scripts = ["https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js", "https://pagead2.googlesyndication.com/pagead/show_ads.js", "https://securepubads.g.doubleclick.net/tag/js/gpt.js"];
  for (const url of scripts) {
    assert.equal(verdict(url, "https://news.example/").redirect?.url, "https://a.invalid/", url);
    assert.match(verdict(url, "https://news.example/", "script").redirect.extensionPath, /^\/stand-ins\//);
  }
  assert.equal(verdict(scripts[0], "https://giphy.com/").type, "allow", "a list lets the site have the script itself");
  assert.equal(verdict(scripts[2], "https://autoblog.com/").type, "block", "a list wants it blocked there");
  assert.equal(verdict("https://securepubads.g.doubleclick.net/gampad/ads", "https://news.example/").type, "block");
});

test("the settings page has a row for every ruleset, and the build says which lists are in it", wholeLists, () => {
  const page = readFileSync(new URL("../src/options.html", import.meta.url), "utf8"), about = read("chrome/data/lists.json");
  assert.deepEqual([...new Set(lists.map(id => id.replace(/-\d$/, "")))], about.rulesets.map(({id}) => id));
  for (const {id, filters, lists: named} of about.rulesets) {
    assert.ok(page.includes(`data-list="${id}"`));
    assert.equal(filters, read("report.json")[id].filters);
    assert.ok(named.length === 1 && named[0].title && /^\d{4}-\d\d-\d\d$/.test(named[0].date));
  }
  assert.ok(about.leftOut > 0);
});

test("the lists of names start as lists.json says, and block a page as a whole", wholeLists, () => {
  const enabled = read("chrome/manifest.json").declarative_net_request.rule_resources.filter(entry => entry.enabled).map(({id}) => id);
  const off = JSON.parse(readFileSync("lists/lists.json", "utf8")).filter(list => list.off).map(({id}) => id);
  assert.ok(["cookies", ...LANGUAGES, "adult", "gambling"].every(id => off.includes(id)) && ["ads", "privacy", "regional", "detection", "malware"].every(id => !off.includes(id)));
  assert.deepEqual(lists.filter(id => !enabled.includes(id)), lists.filter(id => off.includes(id.replace(/-\d$/, ""))));
  assert.deepEqual(enabled.filter(id => id.startsWith("ai")), [], "the extra protection is a person's own choice");
  for (const [rule] of lists.filter(id => /-\d$/.test(id)).map(id => rulesets[id])) {
    assert.deepEqual(rule.condition.excludedResourceTypes, ["csp_report"]);
    assert.ok(rule.condition.requestDomains.length > 50000);
    const names = new Set(rule.condition.requestDomains);
    assert.deepEqual(knownSites.filter(site => names.has(site)), []);
  }
});

test("no rule for Firefox holds a name that no address can have", () => {
  for (const {condition} of Object.values(forFirefox).flat()) {
    for (const field of ["requestDomains", "excludedRequestDomains", "initiatorDomains", "excludedInitiatorDomains"])
      assert.deepEqual((condition[field] || []).filter(name => hostOfUrl(`http://${name}/`) !== name), [], field);
  }
});

test("Mozilla's check of the package has nothing to warn of", () => {
  const files = readdirSync(join(BUILD, "firefox"), {recursive: true, withFileTypes: true}).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
  for (const file of files) {
    assert.ok(statSync(file).size < 5 << 20, `${file} is too large to be read`);
    assert.doesNotMatch(readFileSync(file, "utf8"), /coinhive(?:\.min)?\.js|cryptonight\.min\.js|CoinHive\.CONFIG|cryptonight_hash|setExtensionActionOptions/, file);
  }
  assert.ok(parseInt(read("firefox/manifest.json").browser_specific_settings.gecko.strict_min_version, 10) >= 142);
});

test("the package asks titer's server and has its key", () => {
  const {url, key} = read("firefox/data/update.json");
  assert.equal(url, "https://adblock.titer.network/lists");
  assert.equal(key, readFileSync("lists/lists-2026.pub", "utf8"));
});

test("what a page can read the address of never gets a stand-in in Firefox, and keeps one in Chrome", wholeLists, () => {
  const isStandIn = rule => Boolean(rule.action.redirect?.extensionPath), all = Object.values(forFirefox).flat();
  const silent = ["script", "image", "media", "sub_frame"];
  assert.ok(all.filter(isStandIn).length > 100 && all.filter(isStandIn).every(({condition}) => condition.resourceTypes.every(type => silent.includes(type))));
  const tellsWhere = Object.values(rulesets).flat().filter(isStandIn).filter(rule => tellsAddress(rule.condition));
  assert.ok(tellsWhere.length > 100 && tellsWhere.every(({condition}) => !condition.resourceTypes?.some(type => silent.includes(type))), "with a rule of its own, that Firefox turns into a block");
});

test("a rule of an older form that takes everything becomes a block in Firefox", () => {
  const redirect = {extensionPath: "/stand-ins/noop.js"}, of = condition => forMozilla({id: 7, priority: 3, action: {type: "redirect", redirect}, condition});
  assert.deepEqual(of({urlFilter: "a"}), {id: 7, priority: 2, action: {type: "block"}, condition: {urlFilter: "a"}});
  assert.equal(of({urlFilter: "a", resourceTypes: ["script"]}).action.type, "redirect");
  const [other, rest] = apart([{priority: 3, action: {type: "redirect", redirect}, condition: {urlFilter: "a"}}]);
  assert.deepEqual(other.condition, {urlFilter: "a", resourceTypes: ["script", "image", "media", "sub_frame"]});
  assert.deepEqual(rest.condition, {urlFilter: "a", excludedResourceTypes: ["main_frame", "script", "image", "media", "sub_frame"]});
  const [only, none] = apart([{priority: 3, action: {type: "redirect", redirect}, condition: {urlFilter: "a", resourceTypes: ["stylesheet"]}}]);
  assert.deepEqual([only.condition.resourceTypes, none, forMozilla(only).action.type], [["stylesheet"], undefined, "block"]);
  const [some, others] = apart([{priority: 3, action: {type: "redirect", redirect}, condition: {urlFilter: "a", excludedResourceTypes: ["main_frame", "script"]}}]);
  assert.deepEqual([some.condition, others.condition], [{urlFilter: "a", resourceTypes: ["image", "media", "sub_frame"]}, {urlFilter: "a", excludedResourceTypes: ["main_frame", "script", "image", "media", "sub_frame"]}]);
});

test("no address, however long, keeps Firefox busy with an expression", wholeLists, () => {
  assert.ok(isSlow("\\/(a+)+$", 100, 50) && !isSlow("^https:\\/\\/a+$", 1000, 50), "the measure itself");
  const sources = Object.values(forFirefox).flat().map(({condition}) => condition.regexFilter).filter(Boolean);
  assert.ok(sources.length > 100);
  assert.deepEqual(sources.filter(source => isSlow(source, 60000, 50)), []);
});

test("Firefox holds an expression against addresses of a sensible length only, and takes the same ones as before", () => {
  const of = regexFilter => new RegExp(forMozilla({id: 1, action: {type: "block"}, condition: {regexFilter}}).condition.regexFilter);
  for (const source of ["^https:\\/\\/a\\.example\\/x+$", "ads|https:\\/\\/a\\.example\\/x", "(?<!y)\\/x+$", "^(?:ftp|https):.*x$|^z"]) {
    const url = "https://a.example/xxx", long = url.padEnd(MAX_ADDRESS, "x");
    assert.deepEqual([url, long, `${long}x`, "https://b.example/"].map(text => of(source).test(text)), [true, true, false, false], source);
  }
});

test("Firefox leaves the address of a router as a person wrote it", () => {
  assert.equal(read("firefox/manifest.json").content_security_policy?.extension_pages, "script-src 'self'", "its own default makes https of http");
  assert.equal(read("chrome/manifest.json").content_security_policy, undefined);
});

test("no list opens as a whole what the list of dangerous sites closes", wholeLists, () => {
  const closed = new Set(["malware-1", "malware-2"].flatMap(id => rulesets[id][0].condition.requestDomains));
  const opened = Object.values(rulesets).flat().filter(({action}) => action.type === "allowAllRequests")
    .flatMap(({condition}) => condition.requestDomains || /^\|\|([a-z0-9.-]+)/.exec(condition.urlFilter)?.[1] || []);
  assert.ok(opened.length > 5);
  assert.deepEqual(opened.filter(name => covers(closed, name)), []);
  const rule = condition => ({priority: 4, action: {type: "allowAllRequests"}, condition: {resourceTypes: ["main_frame"], ...condition}}), names = new Set(["bad.example"]);
  assert.deepEqual([{requestDomains: ["bad.example"]}, {urlFilter: "||www.bad.example^"}, {requestDomains: ["bad.example", "good.example"]}, {urlFilter: "||good.example^"}].map(condition => notOpened([rule(condition)], names).map(({condition: {requestDomains, urlFilter}}) => requestDomains || urlFilter)),
    [[], [], [["good.example"]], ["||good.example^"]]);
});

test("no expression that is held against a page takes long", wholeLists, () => {
  const texts = new Set(), walk = value => typeof value === "string" ? texts.add(/^\/(.+)\/[dgimsuvy]*$/.exec(value)?.[1]) : value && typeof value === "object" && Object.values(value).forEach(walk);
  for (const name of readdirSync(join(BUILD, "chrome/data")).filter(file => /^cosmetic/.test(file)))
    walk(read(`chrome/data/${name}`));
  texts.delete(undefined);
  assert.ok(texts.size > 100);
  assert.deepEqual([...texts].filter(source => isSlow(source, 10000, 300)), []);
});

test("no rule closes a well-known site as a whole", wholeLists, () => {
  const ways = ({condition: {requestDomains, urlFilter, regexFilter}}) => regexFilter ? [] : !urlFilter ? requestDomains : /^\|\|([a-z0-9.-]+)\^?(?:\*|\||\/)?$/.exec(urlFilter)?.slice(1) || [];
  const closes = ({action, condition: {resourceTypes = [], initiatorDomains, domainType}}) => action.type === "block" && resourceTypes.includes("main_frame") && !initiatorDomains && domainType !== "firstParty";
  const closing = Object.entries(rulesets).flatMap(([id, rules]) => rules.filter(closes).flatMap(ways).map(name => [id, name]));
  assert.ok(closing.length > 100, "there are rules for whole pages");
  assert.deepEqual(closing.filter(([, name]) => knownSites.some(site => site === name || site.endsWith(`.${name}`))), []);
});
