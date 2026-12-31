/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Makes a signed list release for plugins that are already installed:
 *
 *   node tools/release.mjs PUBLISHED NEW OUT [KEY]
 *
 *   PUBLISHED  the build (tools/build.mjs) that people have installed
 *   NEW        a build with newer lists
 *   OUT        gets BASE/ with browser/, manifest.json and manifest.json.sig, the form the plugin reads,
 *              for the plugins whose packaged lists are named BASE
 *   KEY        the secret key of `titer-catalog keygen` (PEM); without it the release is not signed, so that it can be made
 *              where the key is not (tools/sign.mjs of titer-lists)
 */
import {createHash, createPrivateKey, createPublicKey, sign} from "node:crypto";
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {covers, liftOf} from "../src/lib/names.js";
import {bloom} from "./bloom.mjs";
import {isSoundRule} from "../src/lib/safe.js";
import {together} from "./cosmetic.mjs";

/* Firefox takes 5000 dynamic rules. Two are the plugin's own, 500 are kept for a person's (src/lib/own.js). */
const MAX_DISABLED = 5000, MAX_ADDED = 4498;
/* What versions before 0.5 take of one file. */
const MAX_BYTES = 8 << 20;
const [published, latest, target, keyFile] = process.argv.slice(2);
const read = (build, name) => JSON.parse(readFileSync(join(build, "chrome", `${name}.json`), "utf8"));

const ids = read(published, "manifest").declarative_net_request.rule_resources.map(({id}) => id);
const isNames = id => /-\d$/.test(id);
const listOf = id => id.replace(/-\d$/, "");
/* The new names by list; one that is in several files is one list. */
const listed = {};
for (const id of ids.filter(isNames))
  listed[listOf(id)] = new Set([...listed[listOf(id)] || [], ...read(latest, `rules/${id}`)[0].condition.requestDomains]);

/*
 * The rules that only Firefox takes. A package that says which they are also filters the rules of a release by its browser, and
 * reads `lift`; one from before that gets a release as it was then.
 */
const othersOf = build => existsSync(join(build, "chrome/data/other.json")) ? read(build, "data/other") : undefined;
const others = othersOf(published), newOthers = others && othersOf(latest);
const allOn = Object.fromEntries(Object.keys(listed).map(list => [list, true]));

/*
 * A rule of a list of names is too long to be sent again for a few of them: new names get a rule beside
 * it, and one of the same rank that allows lifts those that are gone. That one wins over the blocks of all
 * lists of names, so it has to leave out what is still in one of them, itself, by a name above it or below it. Which
 * of them are on only the plugin knows, so it gets those names by list. An older one gets the rule as for all lists.
 */
function nameDifference(id, [before], [after]) {
  const {requestDomains: old, ...condition} = before.condition, names = after.condition.requestDomains;
  const had = new Set(old), {priority} = before;
  const added = names.filter(name => !had.has(name)), gone = new Set(old.filter(name => !covers(listed[listOf(id)], name)));
  const rule = (type, requestDomains) => ({priority, action: {type}, condition: {requestDomains, ...condition}});
  const add = added.length ? [rule("block", added)] : [];
  if (!gone.size)
    return {disable: [], add};
  const still = Object.fromEntries(Object.entries(listed)
    .map(([list, has]) => [list, [...new Set([...[...gone].filter(name => covers(has, name)), ...[...has].filter(name => covers(gone, name))])]])
    .filter(([, left]) => left.length));
  const lift = {rule: rule("allow", [...gone]), still};
  return others ? {disable: [], add, lift} : {disable: [], add: [...add, ...liftOf(lift, allOn)]};
}

/* Rules are the same when everything but their number is. */
function difference(id) {
  const text = ({id: _id, ...rule}) => JSON.stringify(rule);
  const before = read(published, `rules/${id}`), after = read(latest, `rules/${id}`);
  if (isNames(id))
    return nameDifference(id, before, after);
  before.push(...others?.[id] || []);
  after.push(...newOthers?.[id] || []);
  const had = new Set(before.map(text)), has = new Set(after.map(text));
  return {
    disable: before.filter(rule => !has.has(text(rule))).map(rule => rule.id),
    /* A plugin refuses a release as a whole for one rule in a form that it does not know. */
    add: after.filter(rule => !had.has(text(rule)) && isSoundRule(rule))
  };
}

const lists = Object.fromEntries(ids.map(id => [id, difference(id)]));
const count = name => Object.values(lists).reduce((sum, list) => sum + list[name].length + (name === "add" && list.lift ? 1 : 0), 0);
if (count("disable") > MAX_DISABLED || count("add") > MAX_ADDED)
  throw new Error(`${count("disable")} rules to switch off and ${count("add")} to add are more than a browser takes: publish a new version of the plugin`);

/*
 * A plugin gets the parts of the lists it has a switch for, an empty one if a list is gone. One before 0.5 reads
 * them all with one row of selectors. The page script knows the ids and classes of its package, so the new ones
 * come with a filter of their own. Before 0.4 there were no such lists.
 */
const NOTHING = {selectors: [], broad: [], generic: {}, hosts: {}, lifted: {}, pages: []};

function cosmeticFor(have) {
  const old = read(published, "data/cosmetic"), {groups} = read(latest, "data/base"), always = read(latest, "data/cosmetic");
  const partsOf = list => Object.fromEntries(list.map(id => [id, groups.includes(id) ? read(latest, `data/cosmetic-${id}`) : NOTHING]));
  if ("groups" in old)
    return together({...always, groups: partsOf(groups.filter(id => have.includes(id)))});
  const fresh = Object.keys(always.generic).filter(name => !Object.hasOwn(old.generic, name));
  return {...always, ...fresh.length ? {names: bloom(fresh)} : {}, groups: partsOf(read(published, "data/base").groups || [])};
}

const contents = {
  rules: {base: read(published, "data/base").base, lists}, cosmetic: cosmeticFor(ids),
  popups: read(latest, "data/popups"), youtube: read(latest, "data/youtube"), lists: read(latest, "data/lists")
};
const out = join(target, contents.rules.base), version = `${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`;
const manifest = {format: 1, version, files: {}};
mkdirSync(join(out, "browser"), {recursive: true});
for (const [name, value] of Object.entries(contents)) {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > MAX_BYTES)
    throw new Error(`${name} has ${bytes.length} bytes, more than plugins take: publish a new version of the plugin`);
  writeFileSync(join(out, "browser", `${name}.json`), bytes);
  manifest.files[`browser/${name}.json`] = {bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")};
}
const stated = Buffer.from(`${JSON.stringify(manifest, null, 1)}\n`);
writeFileSync(join(out, "manifest.json"), stated);
if (keyFile) {
  const key = createPrivateKey(readFileSync(keyFile)), raw = createPublicKey(key).export({type: "spki", format: "der"}).subarray(-32);
  const number = createHash("sha256").update(raw).digest().subarray(0, 8);
  const blob = Buffer.concat([Buffer.from("Ed"), number, sign(null, stated, key)]).toString("base64");
  writeFileSync(join(out, "manifest.json.sig"), `untrusted comment: verify with titer-catalog public key\n${blob}\n`);
}
console.log(`${version}: ${count("disable")} rules off, ${count("add")} added`);
