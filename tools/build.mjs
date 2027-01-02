/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Builds the plugin from the lists in lists/: node tools/build.mjs OUT [UPDATE_URL PUBLIC_KEY [FIREFOX_UPDATES]]
 *   OUT    gets chrome/, firefox/ and titer/ (host lists for titer itself) and report.json
 */
import {createHash} from "node:crypto";
import {cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {createContext, runInContext} from "node:vm";
import {covers, hostOfUrl} from "../src/lib/names.js";
import {bloom} from "./bloom.mjs";
import {CosmeticTables} from "../src/lib/tables.js";
import {separate} from "./cosmetic.mjs";
import {hasReadableNames, readable} from "./readable.mjs";
import {CounterTables, tableFile} from "./counters.mjs";
import {parseLine} from "../src/lib/filters.js";
import {isSoundRule} from "../src/lib/safe.js";
import {apart, blockedHosts, commonEndings, convertNetwork, domainRules, forMozilla, hostOf, mergeRules, notOpened, plainOptions, re2Takes, sparedRules, withoutMistakes} from "../src/lib/network.js";
import {objection} from "./output.mjs";
import {skipsOf} from "./skips.mjs";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const [out, updateUrl = "", keyFile = "", firefoxUpdates] = process.argv.slice(2);
const FIREFOX = {
  background: {scripts: ["background.js"], type: "module"},
  /* Firefox's own policy makes https of http, which the router of a home network does not speak. */
  content_security_policy: {extension_pages: "script-src 'self'"},
  browser_specific_settings: {gecko: {
    id: "plugin@titer.network", strict_min_version: "142.0", update_url: firefoxUpdates,
    data_collection_permissions: {required: ["none"], optional: ["technicalAndInteraction"]}
  }, gecko_android: {strict_min_version: "142.0"}}
};

/* The names of the sites with counter-scripts are spread over this many texts, so that a page reads a few small ones. */
const COUNTER_NAMES = 1024;
/* Mozilla reads no file above 5 MB. */
const NAME_PARTS = 2;
/* Coinhive closed in 2019, and Mozilla's check takes the name of its script for the script. */
const GONE = new Set(["/coinhive.min.js"]);
/* The one list whose counter-scripts may put something into pages: its authors take such filters only from themselves. */
const TRUSTED = "detection";
/* YouTube has a script of its own, src/youtube.js. */
const YOUTUBE = ["youtube.com", "youtube-nocookie.com", "youtubekids.com"];

/* Expressions that need more than the 2 KB Chrome has for one: it would skip them with a warning. Found by asking Chrome. */
const TOO_LARGE = new Set(JSON.parse(readFileSync(new URL("too-large.json", import.meta.url), "utf8")));
/* Expressions that could keep Firefox busy for seconds, left out for both, since a list release is one for both. Found by tests/slow.mjs. */
const TOO_SLOW = new Set(JSON.parse(readFileSync(new URL("too-slow.json", import.meta.url), "utf8")));
const forChrome = ({condition}) => !condition.regexFilter || (re2Takes(condition.regexFilter) && !TOO_LARGE.has(condition.regexFilter)), forFirefox = ({condition}) => !condition.responseHeaders;
const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));

const linesOf = ({id}) => readFileSync(join(HERE, "lists", `${id}.txt`), "utf8").split("\n").filter(line => !GONE.has(line));

/* What src/counter.js gives along with its one function: the names of its tools, and how it finds a name in the table. */
function counterScript() {
  const page = createContext({Response, setTimeout, clearTimeout, document: null, MutationObserver: class { observe() {} }});
  runInContext(`var self = globalThis;${readFileSync(join(HERE, "src/counter.js"), "utf8")}`, page);
  return page.titerCounters;
}

/*
 * What titer can refuse for the whole network, in its list format "filter": the host names of
 * filters without options, and as exceptions those of which a part is allowed on every site.
 * Exceptions for single sites are beyond what titer sees.
 */
function networkList(filters) {
  const blocked = new Set(filters.filter(f => !f.exception && !plainOptions(f.options).size).map(f => hostOf(f.pattern)).filter(Boolean));
  const lifted = new Set(filters.filter(f => f.exception && !["domain", "from", "popup"].some(name => f.options.has(name)))
    .map(f => /^\|\|([a-z0-9.-]+\.[a-z0-9-]+)(?=[\^/])/i.exec(f.pattern)?.[1].toLowerCase()).filter(Boolean));
  return [...[...blocked].sort().map(name => `||${name}^`), ...[...lifted].filter(name => covers(blocked, name)).sort().map(name => `@@||${name}^`)];
}

/*
 * Lists of nothing but names: a few rules with very many names each. A name keeps its place while
 * others come and go, so that a list release only has to carry the difference. Firefox drops a
 * whole rule for one name that no address can have.
 */
function compileNames(lists) {
  const made = {rulesets: {}, hosts: {}, report: {}};
  for (const id of new Set(lists.map(list => list.id))) {
    const lines = lists.filter(list => list.id === id).flatMap(linesOf);
    const names = new Set(lines.map(line => /^\|\|([a-z0-9_.-]+)\^$/.exec(line)?.[1]).filter(name => name && hostOfUrl(`http://${name}/`) === name && readable(name)));
    const filters = lines.filter(line => line && !/^(?:!|\[)/.test(line)).length;
    domainRules(names, NAME_PARTS).forEach((rule, part) => {
      made.rulesets[`${id}-${part + 1}`] = [{id: 1, ...rule}];
    });
    made.hosts[id] = [...names].sort().map(name => `||${name}^`);
    made.report[id] = {filters, names: names.size, rules: NAME_PARTS, regexRules: 0, skipped: {}};
  }
  return made;
}

function compile(lists, namesOnly) {
  const cosmetic = new CosmeticTables(), popups = new Set(), popupsLifted = new Set();
  const rulesets = {}, report = {}, hosts = {}, script = counterScript(), counters = new CounterTables(new Set(script.tools), YOUTUBE);
  const ids = [...new Set(lists.map(list => list.id))], alone = new Set(lists.filter(list => list.off).map(list => list.id));
  const parsed = withoutMistakes(ids.map(id => lists.filter(list => list.id === id).flatMap(linesOf).map(parseLine).filter(Boolean)));
  /* A list that starts switched off changes nothing in the others: what only it blocks is not blocked anyway. */
  const blocked = blockedHosts(parsed.filter((_, at) => !alone.has(ids[at])).flat()), endings = commonEndings(parsed.flat());
  const converted = parsed.map(filters => filters.filter(filter => filter.kind === "network").map(filter => convertNetwork(filter, blocked, endings)));
  const standIns = converted.flat().flatMap(made => made.rules || []).filter(rule => rule.action.redirect?.extensionPath);
  const names = compileNames(namesOnly), dangerous = new Set(["malware-1", "malware-2"].flatMap(id => names.rulesets[id]?.[0].condition.requestDomains || []));
  for (const [at, id] of ids.entries()) {
    const filters = parsed[at];
    const network = filters.filter(filter => filter.kind === "network");
    const skipped = {}, rules = [], group = alone.has(id) ? id : "";
    for (const made of converted[at]) {
      const blocks = made.spared ? sparedRules(made.spared, standIns) : [];
      const reason = made.spared && !blocks.length ? "exception to a stand-in that is not given" : made.skipped;
      if (reason)
        skipped[reason] = (skipped[reason] || 0) + 1;
      made.pages?.forEach(page => cosmetic.addPage(page, group));
      const host = made.popup && !made.popup.initiators.length && hostOf(made.popup.pattern);
      if (host && !group)
        (made.popup.exception ? popupsLifted : popups).add(host);
      rules.push(...made.rules || [], ...blocks);
    }
    for (const filter of filters) {
      if (filter.kind === "cosmetic")
        cosmetic.add(filter, group);
      else if (filter.kind === "counter" && group)
        skipped["counter-script of a list that starts switched off"] = (skipped["counter-script of a list that starts switched off"] || 0) + 1;
      else if (filter.kind === "counter")
        counters.add(filter, id === TRUSTED);
    }
    const sound = rules.filter(rule => isSoundRule(rule) && !TOO_SLOW.has(rule.condition.regexFilter)), unsound = rules.length - sound.length;
    if (unsound)
      skipped["rule that a release may not carry"] = unsound;
    rulesets[id] = notOpened(apart(mergeRules(sound.filter(hasReadableNames))), dangerous).map((rule, number) => ({id: number + 1, ...rule}));
    hosts[id] = networkList(network);
    report[id] = {
      filters: filters.length, network: network.length, rules: rulesets[id].length,
      regexRules: rulesets[id].filter(rule => rule.condition.regexFilter).length,
      onlyChrome: rulesets[id].filter(rule => !forFirefox(rule)).length, onlyFirefox: rulesets[id].filter(rule => !forChrome(rule)).length, skipped
    };
  }
  for (const part of ["rulesets", "hosts", "report"])
    Object.assign({rulesets, hosts, report}[part], names[part]);
  popupsLifted.forEach(host => popups.delete(host));
  counters.selectors.forEach(({domains, selector}) => cosmetic.add({type: "", exception: false, domains, selector, style: null, remove: false}));
  const table = counters.table(script, COUNTER_NAMES);
  report.counters = {
    rules: counters.rules.length, sites: table.sites, skipped: Object.fromEntries(counters.skipped)
  };
  report.cosmetic = {selectors: cosmetic.selectors.length, skipped: Object.fromEntries(cosmetic.skipped)};
  report.popups = popups.size;
  const sum = numbers => numbers.reduce((total, value) => total + value, 0);
  const about = {
    rulesets: [...new Set([...lists, ...namesOnly].map(list => list.id))].map(id => ({
      id, filters: report[id].filters, lists: [...lists, ...namesOnly].filter(list => list.id === id).map(({title, date}) => ({title, date}))
    })),
    leftOut: sum(Object.values(report).flatMap(part => Object.values(part.skipped || {})))
  };
  return {rulesets, skips: skipsOf(parsed.flat()), cosmetic: separate(JSON.parse(JSON.stringify(cosmetic))), popups: [...popups].sort(), hosts, table, report, about};
}

/*
 * The rules a browser can take, under the numbers they have for both. Firefox has no condition on the
 * headers of an answer, and a rule must not apply without the one it has. Chrome's engine for
 * expressions refuses some that Firefox's takes.
 */
function rulesFor(rulesets, takes, written = rule => rule) {
  return Object.fromEntries(Object.entries(rulesets).map(([id, rules]) => [id, rules.filter(takes).map(written)]));
}

/* The rules that only the other browser takes. A package has them too, so that a release made from one package is for both browsers. */
function othersFor(rulesets, takes, otherTakes) {
  return Object.fromEntries(Object.entries(rulesFor(rulesets, rule => !takes(rule) && otherTakes(rule))).filter(([, rules]) => rules.length));
}

function writePlugin(dir, manifest, made, shape) {
  mkdirSync(join(dir, "rules"), {recursive: true});
  mkdirSync(join(dir, "data"));
  cpSync(join(HERE, "src"), dir, {recursive: true});
  for (const name of ["LICENSE", "THIRD-PARTY-NOTICES"])
    cpSync(join(HERE, name), join(dir, name));
  writeJson(join(dir, "manifest.json"), manifest);
  for (const [id, rules] of Object.entries(made.rulesets))
    writeJson(join(dir, "rules", `${id}.json`), rules);
  writeFileSync(join(dir, "counters.js"), tableFile(made.table));
  const update = {url: updateUrl, key: keyFile ? readFileSync(keyFile, "utf8") : ""};
  const {groups, ...always} = made.cosmetic;
  for (const [id, part] of Object.entries(groups))
    writeJson(join(dir, "data", `cosmetic-${id}.json`), part);
  for (const [name, value] of Object.entries({cosmetic: always, popups: made.popups, youtube: shape, base: {base: made.base, groups: Object.keys(groups)}, update, lists: made.about, other: made.other}))
    writeJson(join(dir, "data", `${name}.json`), value);
  const fill = (file, mark, value) => {
    const path = join(dir, file);
    writeFileSync(path, readFileSync(path, "utf8").replace(mark, () => JSON.stringify(value)));
  };
  fill("page.js", "__NAMES__", bloom(Object.keys(always.generic)));
  fill("page.js", "__SKIPS__", made.skips);
  fill("youtube.js", "__SHAPE__", shape);
}

const wrong = objection(out, HERE);
if (wrong)
  throw new Error(`the build would delete too much: ${wrong}`);
rmSync(out, {recursive: true, force: true});
const lists = readJson(join(HERE, "lists/lists.json")), off = new Set(lists.filter(list => list.off).map(list => list.id));
const made = compile(lists.filter(list => !list.names), lists.filter(list => list.names)), shape = readJson(join(HERE, "shapes/youtube.json"));
/*
 * One name for the lists of both browsers, so that a list release is for both. All that a release can replace
 * is in it, so that a new version of the plugin never goes on with an older release. So is the form of a release: a package that reads
 * another one never shares its releases with an older package that has the same lists.
 */
const RELEASE_FORM = 2;
made.base = createHash("sha256").update(JSON.stringify([RELEASE_FORM, made.rulesets, made.cosmetic, made.popups, shape])).digest("hex").slice(0, 16);
const manifest = readJson(join(HERE, "src/manifest.json"));
manifest.declarative_net_request = {rule_resources: Object.keys(made.rulesets).map(id => ({id, enabled: !off.has(id.replace(/-\d$/, "")), path: `rules/${id}.json`}))};
writePlugin(join(out, "chrome"), manifest, {...made, rulesets: rulesFor(made.rulesets, forChrome), other: othersFor(made.rulesets, forChrome, forFirefox)}, shape);
delete manifest.minimum_chrome_version;
manifest.web_accessible_resources.forEach(entry => delete entry.use_dynamic_url);
writePlugin(join(out, "firefox"), {...manifest, ...FIREFOX, permissions: [...manifest.permissions, "webRequestBlocking"]}, {...made, rulesets: rulesFor(made.rulesets, forFirefox, forMozilla), other: othersFor(made.rulesets, forFirefox, forChrome)}, shape);
renameSync(join(out, "firefox/lib/badge-firefox.js"), join(out, "firefox/lib/badge.js"));
rmSync(join(out, "chrome/lib/badge-firefox.js"));
mkdirSync(join(out, "titer"));
for (const [id, lines] of Object.entries(made.hosts))
  writeFileSync(join(out, "titer", `${id}.txt`), `${lines.join("\n")}\n`);
writeFileSync(join(out, "report.json"), `${JSON.stringify(made.report, null, 1)}\n`);
