/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {generateKeyPairSync} from "node:crypto";
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {after, test} from "node:test";
import {liftOf} from "../src/lib/names.js";

const dir = mkdtempSync(join(tmpdir(), "release-"));
after(() => rmSync(dir, {recursive: true}));
writeFileSync(join(dir, "key"), generateKeyPairSync("ed25519").privateKey.export({type: "pkcs8", format: "pem"}));

const EMPTY = {selectors: [], broad: [], generic: {}, hosts: {}, lifted: {}, pages: []};

/*
 * `groups` are the parts of the lists with a switch; a version before 0.5 has them in the one table. `lists` are lists of names, `rules`
 * others, and `other` has the rules that only Firefox takes, which an older package does not have.
 */
function build(name, lists, {cosmetic = EMPTY, groups = {}, old = false, rules = {}, other} = {}) {
  const files = {manifest: {declarative_net_request: {rule_resources: Object.keys({...lists, ...rules}).map(id => ({id}))}}, "data/base": {base: "b1", groups: Object.keys(groups)},
    "data/cosmetic": old ? {...cosmetic, groups} : cosmetic, "data/popups": [], "data/youtube": {}, "data/lists": {}};
  for (const [id, part] of Object.entries(groups))
    files[`data/cosmetic-${id}`] = part;
  for (const [id, names] of Object.entries(lists))
    files[`rules/${id}`] = [{id: 1, priority: 1, action: {type: "block"}, condition: {requestDomains: names, excludedResourceTypes: ["csp_report"]}}];
  for (const [id, list] of Object.entries(rules))
    files[`rules/${id}`] = list;
  if (other)
    files["data/other"] = other;
  for (const part of ["data", "rules"])
    mkdirSync(join(dir, name, "chrome", part), {recursive: true});
  for (const [file, value] of Object.entries(files))
    writeFileSync(join(dir, name, "chrome", `${file}.json`), JSON.stringify(value));
  return join(dir, name);
}

test("a name that left a list is lifted only as far as no list has it", () => {
  const old = build("old", {"malware-1": ["login.evil.example", "shared.example", "gone.example", "both.example"], "gambling-1": ["both.example", "bet.example"]});
  const now = build("new", {"malware-1": ["evil.example", "a.shared.example", "both.example"], "gambling-1": ["bet.example"]});
  execFileSync(process.execPath, ["tools/release.mjs", old, now, join(dir, "out"), join(dir, "key")]);
  const {lists} = JSON.parse(readFileSync(join(dir, "out/b1/browser/rules.json"), "utf8"));
  assert.deepEqual(lists["malware-1"].add.map(({action, condition}) => [action.type, condition.requestDomains, condition.excludedRequestDomains]), [
    ["block", ["evil.example", "a.shared.example"], undefined],
    ["allow", ["shared.example", "gone.example"], ["a.shared.example"]]
  ]);
  assert.deepEqual(lists["gambling-1"].add, [], "malware still has the name");
});

test("a plugin gets what hides ad boxes for the lists it has a switch for, one before 0.5 with one row of selectors", () => {
  const part = (selectors, more) => ({...EMPTY, selectors, broad: [0], ...more}), lists = {ads: [], cookies: []};
  const cosmetic = part([".a", ".c"], {hosts: {"x.example": [1]}}), groups = {cookies: part([".b", ".c"], {lifted: {"x.example": [1]}, names: {hashes: 4, bits: "AA=="}})};
  const now = build("now", lists, {cosmetic, groups});
  const releaseFor = published => {
    execFileSync(process.execPath, ["tools/release.mjs", published, now, join(published, "out"), join(dir, "key")]);
    return JSON.parse(readFileSync(join(published, "out/b1/browser/cosmetic.json"), "utf8"));
  };
  assert.deepEqual(releaseFor(now), {...cosmetic, groups});
  assert.deepEqual(releaseFor(build("fewer", {ads: []})).groups, {});
  const oldest = build("oldest", {ads: []});
  writeFileSync(join(oldest, "chrome/data/base.json"), JSON.stringify({base: "b1"}));
  assert.deepEqual(releaseFor(oldest).groups, {}, "a version before there were lists with a switch");
  assert.deepEqual(releaseFor(build("more", lists, {cosmetic, groups: {...groups, gone: part([".z"])}})).groups.gone, EMPTY, "a list that is gone");
  const fresh = releaseFor(build("less", lists, {cosmetic: EMPTY, groups}));
  assert.equal("names" in fresh, false, "no new ids or classes");
  const {selectors, hosts, groups: {cookies}} = releaseFor(build("before", lists, {old: true}));
  assert.deepEqual([selectors[cookies.broad[0]], selectors[cookies.lifted["x.example"][0]], "names" in cookies], [".b", ".c", false]);
  assert.equal(cookies.lifted["x.example"][0], hosts["x.example"][0], "an exception names the number that the other part uses");
});

const changesFrom = (published, latest) => {
  execFileSync(process.execPath, ["tools/release.mjs", published, latest, join(published, "out")], {stdio: "ignore"});
  return JSON.parse(readFileSync(join(published, "out/b1/browser/rules.json"), "utf8")).lists;
};

test("rules that only Firefox takes are compared too, for a package that says which they are", () => {
  const rule = (id, regexFilter) => ({id, priority: 2, action: {type: "block"}, condition: {regexFilter}}), both = rule(1, "a"), gone = rule(2, "(?=b)"), fresh = rule(3, "(?=c)");
  const now = build("rules-now", {}, {rules: {ads: [both]}, other: {ads: [fresh]}});
  assert.deepEqual(changesFrom(build("rules-new", {}, {rules: {ads: [both]}, other: {ads: [gone]}}), now), {ads: {disable: [2], add: [fresh]}});
  assert.deepEqual(changesFrom(build("rules-old", {}, {rules: {ads: [both]}}), now), {ads: {disable: [], add: []}}, "an older package");
});

test("a name that left one list is lifted as the switches of the others are", () => {
  const old = {"malware-1": ["shared.example", "gone.example", "moved.example"], "malware-2": ["kept.example"], "gambling-1": ["shared.example"], "adult-1": []};
  const now = build("switch-now", {...old, "malware-1": ["below.gone.example"], "malware-2": ["kept.example", "moved.example"], "adult-1": ["x.shared.example"]}, {other: {}});
  const {"malware-1": {add, lift}, "gambling-1": gambling} = changesFrom(build("switch-new", old, {other: {}}), now);
  assert.deepEqual([add.map(({action}) => action.type), gambling], [["block"], {disable: [], add: []}]);
  const liftWith = lists => liftOf(lift, {malware: true, ...lists}).map(({action, condition}) => [action.type, condition.requestDomains, condition.excludedRequestDomains]);
  assert.deepEqual(liftWith({}), [["allow", ["shared.example", "gone.example"], ["below.gone.example"]]]);
  assert.deepEqual(liftWith({gambling: true}), [["allow", ["gone.example"], ["below.gone.example"]]]);
  assert.deepEqual(liftWith({adult: true}), [["allow", ["shared.example", "gone.example"], ["below.gone.example", "x.shared.example"]]]);
  const older = changesFrom(build("switch-old", old), now)["malware-1"];
  assert.deepEqual([older.lift, older.add.length], [undefined, 2], "an older package gets a rule for all lists at once");
});
