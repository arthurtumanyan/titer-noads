/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {CounterTables} from "../tools/counters.mjs";
import {test} from "node:test";
import {parseLine} from "../src/lib/filters.js";
import {commonEndings, convertNetwork, mergeRules, re2Takes, sparedRules, withoutMistakes} from "../src/lib/network.js";

const convert = line => convertNetwork(parseLine(line));
const condition = line => convert(line).rules[0].condition;

test("comments, headers and includes are no filters", () => {
  for (const line of ["", "! note", "[Adblock]", "%include other:x.txt%"])
    assert.equal(parseLine(line), null);
});

test("a host filter becomes a request host", () => {
  assert.deepEqual(convert("||ads.example^").rules, [{priority: 2, action: {type: "block"}, condition: {requestDomains: ["ads.example"]}}]);
});

test("options carry over", () => {
  assert.deepEqual(condition("/banner/*$image,third-party,domain=a.example|~b.a.example"), {
    urlFilter: "/banner/", initiatorDomains: ["a.example"], excludedInitiatorDomains: ["b.a.example"],
    domainType: "thirdParty", resourceTypes: ["image"]
  });
  assert.deepEqual(condition("||x.example/y$~script").excludedResourceTypes, ["main_frame", "script"]);
});

test("exceptions outrank blocks, and $important outranks exceptions", () => {
  assert.equal(convert("@@||a.example^$script").rules[0].priority, 4);
  assert.equal(convert("||a.example^$important").rules[0].priority, 5);
  assert.equal(convert("@@||a.example^$document").rules[0].action.type, "allowAllRequests");
});

test("a content policy is only ever added to", () => {
  const [{action}] = convert("||a.example^$csp=script-src 'self', object-src 'none'").rules;
  assert.deepEqual(action, {type: "modifyHeaders", responseHeaders: [
    {header: "content-security-policy", operation: "append", value: "script-src 'self', object-src 'none'"}]});
});

test("what has no counterpart is left out and named", () => {
  assert.equal(convert("*").skipped, "matches every request");
  assert.equal(convert("*$script,third-party").skipped, "matches every request");
  assert.deepEqual(convert("*$ping,third-party").rules[0].condition, {resourceTypes: ["ping"], domainType: "thirdParty"}, "pings only serve to count");
  assert.ok(convert("@@||paper.example^$genericblock").skipped, "it says nothing about requests to the site");
  assert.equal(convert(`/${"a".repeat(1000)}/`).skipped, "regular expression the browsers refuse");
  assert.equal(convert("||a.example^$urlskip=?u").skipped, "option urlskip");
  assert.equal(convert("||a.example^$domain=b.*").skipped, "domain with an open ending");
});

test("an expression is kept as it is, and what Chrome's engine refuses is told apart", () => {
  for (const source of ["a(?!b)", "a(?=b)", "(?<!a)b", "(a)\\1", "a{200,1300}", "a{1001}", "a{1001,}"])
    assert.deepEqual([condition(`/${source}/`).regexFilter, re2Takes(source)], [source, false]);
  for (const source of ["a{400,1000}", "^https?:\\/\\/(?:a|b)\\.example\\/\\d+$"])
    assert.deepEqual([condition(`/${source}/`).regexFilter, re2Takes(source)], [source, true]);
});

test("page exceptions name the pages they are for", () => {
  assert.deepEqual(convert("@@||a.example/x$generichide").pages, [{pattern: "||a.example/x", all: false}]);
  assert.deepEqual(convert("@@$elemhide,domain=a.example|b.example").pages,
    [{pattern: "||a.example^", all: true}, {pattern: "||b.example^", all: true}]);
  assert.deepEqual(convert("@@$generichide").pages, []);
});

test("a filter that only changes something about a page makes no tab of an ad out of its site", () => {
  for (const change of ["removeparam=ref", "csp=script-src 'none'", "redirect=noopjs", "redirect-rule=noopjs", "permissions=camera=()", "replace=/a/b/"])
    assert.ok(!convert(`||forum.example^$doc,${change}`).popup, change);
  assert.ok(!convert("||forum.example^$all,removeparam=ref").popup);
  assert.equal(convert("||bad.example^$doc").popup.pattern, "||bad.example^");
  assert.equal(convert("||bad.example^$all").popup.pattern, "||bad.example^");
});

test("popup filters are kept apart from requests", () => {
  assert.equal(convert("||pop.example^$popup").rules, undefined);
  const both = convert("||pop.example^$popup,script");
  assert.deepEqual([both.popup.pattern, both.rules[0].condition.resourceTypes], ["||pop.example^", ["script"]]);
});

test("rules that differ in one list of names become one", () => {
  const rules = ["||b.example^", "||a.example^", "/ad.js$domain=x.example", "/ad.js$domain=y.example", "||c.example^$image"]
    .flatMap(line => convert(line).rules);
  assert.deepEqual(mergeRules(rules).map(rule => rule.condition), [
    {initiatorDomains: ["x.example", "y.example"], urlFilter: "/ad.js"},
    {requestDomains: ["a.example", "b.example"]},
    {resourceTypes: ["image"], requestDomains: ["c.example"]}
  ]);
});

test("many hosts with the same path share one exact rule, few do not", () => {
  const lines = (count, path) => Array.from({length: count}, (_, at) => convert(`||h${at}.example${path}`).rules[0]);
  const [joined, ...others] = mergeRules(lines(12, "/a.b/?c="));
  assert.deepEqual([others.length, joined.condition.requestDomains.length], [0, 12]);
  const takes = new RegExp(joined.condition.regexFilter, "i");
  assert.ok(takes.test("https://www.h1.example/a.b/?c=1") && takes.test("http://h1.example/A.B/?C="));
  assert.ok(!takes.test("https://h1.example/x/a.b/?c=1") && !takes.test("https://h1.example/aXb/?c=1") && !takes.test("https://h1.example/?u=https://h1.example/a.b/?c="));
  assert.equal(mergeRules(lines(11, "/stats/")).length, 11);
  assert.equal(mergeRules([...lines(11, "/stats/"), convert("@@||x.example/stats/").rules[0]]).length, 12);
});

test("the short names of options, request hosts and methods", () => {
  assert.deepEqual(condition("*$xhr,3p,from=a.example,to=b.example|~c.b.example,method=head"), {
    initiatorDomains: ["a.example"], requestDomains: ["b.example"], excludedRequestDomains: ["c.b.example"], requestMethods: ["head"],
    domainType: "thirdParty", resourceTypes: ["xmlhttprequest"]
  });
  assert.deepEqual(condition("*$script,3p,denyallow=cdn.example,domain=a.example").excludedRequestDomains, ["cdn.example"]);
  assert.equal(condition("||*/x.js|$1p,domain=a.example").urlFilter, "/x.js|");
  assert.equal(convert("||a.example^$ipaddress=1.2.3.4").rules, undefined);
  assert.equal(convert("||a.example^$script,domain=/^a/").skipped, "domain with an open ending");
});

test("options whose value ends in a slash or holds a $ are no part of an expression", () => {
  const read = line => [parseLine(line).regex, [...parseLine(line).options.keys()]];
  assert.deepEqual(read("/\\/x\\.js$/$script,header=etag:/^W\\/\\d+$/"), ["\\/x\\.js$", ["script", "header"]]);
  assert.deepEqual(read("/x.js|$script,replace=/a/b/"), [null, ["script", "replace"]]);
  assert.equal(parseLine("||a.example/x$xhr,removeparam=/^b$/").pattern, "||a.example/x");
  for (const line of ["/x\\.js$/", "/x\\.js$|y=\\d+\\//", "/^https?:\\/\\/a\\.example\\/(?:x|y$)/"])
    assert.deepEqual(read(line), [line.slice(1, -1), []]);
});

test("a name with an open ending is written out with the endings the lists use most", () => {
  const lines = ["a.example,b.example,c.co.uk,e.test##.ad", "/x$domain=f.example|~g.co.uk|h.*", "||i.test^$to=j.test", "||1.2.3.4^$domain=5.6.7.8"];
  const endings = commonEndings(lines.map(parseLine), 2);
  assert.deepEqual(endings, ["example", "co.uk"]);
  const read = line => convertNetwork(parseLine(line), new Set(), endings);
  assert.deepEqual(read("/x.js$script,domain=a.*|b.example|~c.a.*").rules[0].condition, {
    urlFilter: "/x.js", initiatorDomains: ["a.example", "a.co.uk", "b.example"], excludedInitiatorDomains: ["c.a.example", "c.a.co.uk"],
    resourceTypes: ["script"]
  });
  assert.deepEqual(read("||a.$script,to=a.*,denyallow=b.*").rules[0].condition, {
    urlFilter: "||a.", requestDomains: ["a.example", "a.co.uk"], excludedRequestDomains: ["b.example", "b.co.uk"], resourceTypes: ["script"]
  });
  assert.equal(read("@@$ghide,domain=a.*").skipped, "domain with an open ending");
});

test("a filter for an answer's header waits for the answer", () => {
  const header = value => condition(`/x.js$script,header=${value}`).responseHeaders;
  assert.deepEqual(header("X-Ads"), [{header: "x-ads"}]);
  assert.deepEqual(header("via:2.3 tomcat"), [{header: "via", values: ["*2.3 tomcat*"]}]);
  assert.deepEqual(header("etag:W/\"*-*\""), [{header: "etag", values: ["*W/\"*-*\"*"]}]);
  assert.deepEqual(header("link:*ads.example*"), [{header: "link", values: ["*ads.example*"]}]);
  assert.deepEqual(header("server:/^open\\.resty\\/\\?/"), [{header: "server", values: ["open.resty/\\?*"]}]);
  assert.deepEqual(header("server:/resty$/"), [{header: "server", values: ["*resty"]}]);
  assert.equal(convert("/x.js$script,header=x-ads").rules[0].action.type, "block");
  for (const line of ["/x.js$header=etag:/^W\\/\\d+$/", "/x.js$header=via:/, 1\\.1 google$/", "/x.js$header=via:~nginx", "@@/x.js$header=x-ads",
    "||a.example^$doc,header=x-ads", "/x.js$script,header=x-ads,redirect=noopjs", "/x(?!y)/$script,header=x-ads"])
    assert.equal(convert(line).skipped, "condition on an answer that the browser cannot test", line);
});

test("a stand-in answers in place of a block, and an exception still wins", () => {
  const [rule] = convert("||ads.example/x.js$script,redirect=noopjs:100").rules;
  assert.deepEqual(rule.action, {type: "redirect", redirect: {extensionPath: "/stand-ins/noop.js"}});
  assert.ok(rule.priority > convert("||ads.example^").rules[0].priority && rule.priority < convert("@@||ads.example^").rules[0].priority);
});

test("a rewritten request is answered from the plugin's own files, since Firefox takes no data: address", () => {
  const [{action}] = convert("||a.example/x.js$script,rewrite=abp-resource:blank-js,domain=b.example").rules;
  assert.deepEqual(action, {type: "redirect", redirect: {extensionPath: "/stand-ins/noop.js"}});
  for (const [name, file] of [["blank-mp4", "blank.mp4"], ["2x2-transparent-png", "2x2.png"]])
    assert.equal(convert(`||a.example/x$rewrite=abp-resource:${name},domain=b.example`).rules[0].action.redirect.extensionPath, `/stand-ins/${file}`);
});

test("a stand-in for what others block takes nothing they do not", () => {
  const blocked = new Set(["ads.example"]), read = line => convertNetwork(parseLine(line), blocked);
  assert.deepEqual(read("||a.ads.example^$script,redirect-rule=noopjs").rules[0].condition.requestDomains, ["a.ads.example"]);
  assert.equal(read("||shop.example^$script,redirect-rule=noopjs").rules, undefined);
  assert.equal(read("||shop.example/images/$image,1p,redirect-rule=1x1.gif,important").rules, undefined, "a folder holds a site's own pictures");
  assert.equal(read("||shop.example/images/*$image,redirect-rule=1x1.gif").rules, undefined);
  assert.equal(read("||a.ads.example/images/$image,redirect-rule=1x1.gif").rules.length, 1);
  assert.equal(read("*$script,1p,redirect-rule=noopjs,domain=a.example").rules, undefined);
  assert.ok(read("*$script,redirect-rule=noopjs,domain=a.example").rules[0].condition.requestDomains.includes("doubleclick.net"));
});

test("an exception to a stand-in leaves a block where both apply", () => {
  const standIns = ["||ads.example/tag/gpt.js$script,xhr,redirect=googletagservices_gpt.js", "||b.ads.example/x/y.js$script,redirect=noopjs,domain=a.example|c.example",
    "||ads.example/z.js$script,redirect=noopjs,important"].flatMap(line => convert(line).rules);
  const spare = line => sparedRules(convert(line).spared, standIns).map(rule => [rule.priority, rule.action.type, rule.condition]);
  assert.deepEqual(spare("@@||ads.example/tag/gpt.js$script,redirect-rule,domain=a.example"),
    [[3, "block", {urlFilter: "||ads.example/tag/gpt.js", resourceTypes: ["script"], initiatorDomains: ["a.example"]}]]);
  assert.deepEqual(spare("@@||a.ads.example/tag/gpt.js^$redirect-rule=googletagservices_gpt.js:5,domain=a.example"),
    [[3, "block", {urlFilter: "||a.ads.example/tag/gpt.js^", resourceTypes: ["script", "xmlhttprequest"], initiatorDomains: ["a.example"]}]]);
  assert.deepEqual(spare("@@||ads.example/*/y.js$script,3p,redirect-rule,domain=www.a.example|b.example"),
    [[3, "block", {urlFilter: "||b.ads.example/x/y.js", resourceTypes: ["script"], domainType: "thirdParty", initiatorDomains: ["www.a.example"]}]]);
  assert.deepEqual(spare("@@||ads.example^$redirect-rule=noopjs").map(([,, {urlFilter}]) => urlFilter), ["||b.ads.example/x/y.js"]);
  for (const line of ["@@||ads.example/tag/gpt.js$image,redirect-rule", "@@||ads.example/tag/gpt.js$redirect-rule=noopjs", "@@||ads.example/z.js$redirect-rule",
    "@@||other.example^$redirect-rule", "@@||ads.example/tag/gpt.js$redirect-rule,method=post"])
    assert.deepEqual(spare(line), [], line);
  assert.equal(convert("@@||ads.example^$redirect-rule=unknown").skipped, "stand-in that is not carried");
});

test("a parameter is taken out of an address", () => {
  const [{action, condition: {resourceTypes, urlFilter}}] = convert("||a.example^$removeparam=ref").rules;
  assert.equal(urlFilter, "^ref=");
  assert.deepEqual(action.redirect, {transform: {queryTransform: {removeParams: ["ref"]}}});
  assert.deepEqual(resourceTypes, ["main_frame", "sub_frame", "xmlhttprequest"]);
});

test("a filter that a list calls a mistake goes, whatever the order of its options", () => {
  const read = lines => lines.map(parseLine);
  const [first, second] = withoutMistakes([read(["||a.example^$script,3p", "||b.example^"]), read(["||a.example^$third-party,script,badfilter"])]);
  assert.deepEqual([first.map(({text}) => text), second], [["||b.example^"], []]);
  const [kept] = withoutMistakes([read(["||a.example/reportActivity?", "/Ad\\W/", "||c.example/Ad$match-case"]), read(["||a.example/reportactivity?$badfilter", "/ad\\w/$badfilter", "||c.example/ad$match-case,badfilter"])]);
  assert.deepEqual(kept.map(({text}) => text), ["/Ad\\W/", "||c.example/Ad$match-case"], "the case of letters counts only where a filter says so");
});

test("an exception to a content policy opens no page as a whole", () => {
  for (const line of ["@@*$document,csp=worker-src 'none',domain=new.lewd.ninja", "@@||a.example^$doc,csp", "@@*$csp,domain=a.example"])
    assert.equal(convert(line).skipped, "exception to a content policy", line);
  assert.equal(convert("@@||a.example^$document").rules[0].action.type, "allowAllRequests");
});

test("no list tells a site that a person agreed to something; taking the question or an answer away is left", () => {
  const tools = new Set(["set", "trusted-set", "set-attr", "trusted-set-cookie", "set-cookie", "set-local-storage-item", "trusted-click-element", "aopw", "nostif"]);
  const taken = call => {
    const tables = new CounterTables(tools, []);
    tables.add(parseLine(`site.example##+js(${call})`));
    return tables.rules.length === 1;
  };
  for (const call of ["set, tv3Cmp.ConsentGiven, true", "set, consentGiven, true", "trusted-set, getUserConsentStatus, json:{\"a\":true}, as, function", "set-attr, iframe[data-src-cmplz], src, [data-src-cmplz]", "set-cookie, cookieconsent_status, allow", "trusted-click-element, #onetrust-accept-btn-handler"])
    assert.equal(taken(call), false, call);
  for (const call of ["set, OneTrust, {}", "set, Cookiebot, noopFunc", "set-local-storage-item, didomi_token, $remove$", "aopw, __tcfapi", "nostif, consent", "set, adsLoaded, true"])
    assert.equal(taken(call), true, call);
});
