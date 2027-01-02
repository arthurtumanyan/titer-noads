/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * What a person can set, and the rules and scripts that follow from it. src/lib/apply.js hands them to the browser.
 */
import {isSelector} from "./css.js";
import {LANGUAGES as TEXTS, told} from "./language.js";
import {covers, isHostName, nameAndParents} from "./names.js";

/* What a person can hide: so many selectors on so many sites. */
export const MAX_SELECTOR = 1000, MAX_HIDDEN = 500, MAX_SITES = 1000;
export const MAX_OFF = 5000;
/* Firefox takes 5000 rules beside the packaged ones, and most of that room is for newer lists (tools/release.mjs). */
export const MAX_OWN = 500;

/* The rule that lifts every other one on the pages where blocking is off. */
const OFF_RULE_ID = 1, OFF_PRIORITY = 100;
/* The rule that asks sites not to sell or share what they learn (globalprivacycontrol.org), and those a person wrote. */
const SIGNAL_RULE_ID = 2, OWN_IDS_FROM = 10;
const EVERYTHING = ["main_frame", "sub_frame", "stylesheet", "script", "image", "font", "object", "xmlhttprequest", "ping", "media", "websocket", "other"];
/* Kinds that only some browsers know are named by none, so the condition is what is left out. */
export const MATCHES_ALL = {excludedResourceTypes: ["csp_report"]};
const YOUTUBE = ["youtube.com", "youtube-nocookie.com", "youtubekids.com"];

/*
 * `hidden` holds the selectors of what a person hid, by the name of the site; `share` is true once a
 * person switched on that titer gets numbers, and null as long as there is no answer (src/lib/pages.js). While `paused`, nothing is blocked anywhere.
 * `language` is that of the plugin's own texts, or "" for the browser's.
 */
const DEFAULTS = {youtube: true, off: [], titer: "", hidden: {}, share: null, paused: false, signal: false, noise: false, language: ""};

/*
 * The lists for sites in one language start switched on where the browser asks for that language. The
 * Russian list starts switched on everywhere but there: Firefox has no room for all of them.
 */
const LANGUAGES = {german: "de", french: "fr", spanish: "es", italian: "it", portuguese: "pt", dutch: "nl"};
const asked = navigator.languages.map(language => language.split("-")[0]);

function startsOn({list, enabled}) {
  if (list === "regional")
    return enabled && (asked.includes("ru") || !Object.values(LANGUAGES).some(language => asked.includes(language)));
  return enabled || asked.includes(LANGUAGES[list]);
}

/*
 * The build may leave a list out, so the manifest says which there are, and which start switched on.
 * A list too long for one file is in several: malware-1, malware-2.
 */
export const RULESETS = chrome.runtime.getManifest().declarative_net_request.rule_resources
  .map(({id, enabled}) => ({id, enabled, list: id.replace(/-\d$/, "")}));

export async function readSettings() {
  const {settings, share} = await chrome.storage.local.get(["settings", "share"]);
  return {...DEFAULTS, ...settings, ...share === undefined ? {} : {share}, lists: Object.fromEntries(RULESETS.map(set => [set.list, settings?.lists?.[set.list] ?? startsOn(set)]))};
}

const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);
const isSwitch = value => typeof value === "boolean";
const KINDS = {
  youtube: isSwitch, paused: isSwitch, signal: isSwitch, noise: isSwitch, titer: value => typeof value === "string" && value.length <= 300,
  off: value => Array.isArray(value) && value.length <= MAX_OFF && value.every(name => typeof name === "string"),
  hidden: value => isObject(value) && Object.keys(value).length <= MAX_SITES &&
    Object.values(value).every(list => Array.isArray(list) && list.length <= MAX_HIDDEN && list.every(text => typeof text === "string" && text.length <= MAX_SELECTOR && isSelector(text)))
};

/*
 * The settings with a change: only what is known and of the right kind. A list that the change does not name stays as it is,
 * since two switches may be changed at once. The answer about sharing is none of these (writeShare).
 */
export function changed(now, change) {
  if (!isObject(change) || Object.keys(KINDS).some(name => Object.hasOwn(change, name) && !KINDS[name](change[name])) || !Object.values(change.lists || {}).every(isSwitch))
    throw told("These settings cannot be read.", ["unreadable"]);
  const next = {...now, lists: {...now.lists}};
  for (const name of Object.keys(KINDS).filter(key => Object.hasOwn(change, key)))
    next[name] = change[name];
  for (const [list, on] of Object.entries(change.lists || {}))
    if (Object.hasOwn(now.lists, list))
      next.lists[list] = on;
  next.off = [...new Set(next.off.filter(isHostName))];
  return next;
}

/* Beside what is stored, so that which lists start switched on is still the version's to say. */
export async function writeLanguage(language) {
  if (language !== "" && !Object.hasOwn(TEXTS, language))
    throw new Error("not a language of the plugin");
  await writeSettings({...(await chrome.storage.local.get("settings")).settings, language});
}

/* For what no rule or script depends on; everything else goes through commit() of src/lib/apply.js. */
export function writeSettings(settings) {
  return chrome.storage.local.set({settings});
}

export async function packagedRules(id) {
  return (await fetch(chrome.runtime.getURL(`rules/${id}.json`))).json();
}

/*
 * The answer about sharing numbers has a place of its own, so that a no waits for no other change. Versions up to 0.5.2 read
 * it among the settings.
 */
export function writeShare(share) {
  return chrome.storage.local.set({share});
}

/* The filters a person wrote: {text, rules, table} as src/lib/own.js made them, kept apart because pages need them seldom. */
export async function readOwn() {
  const {own} = await chrome.storage.local.get("own");
  return own;
}

/* The rules beside those of the lists. */
export function rulesOf({off, paused, signal}, own) {
  const rules = own?.rules.map((rule, at) => ({...rule, id: OWN_IDS_FROM + at})) || [];
  /* A pause is for every request, those of a site's background workers too, which belong to no page. */
  if (paused)
    rules.push({id: OFF_RULE_ID, priority: OFF_PRIORITY, action: {type: "allow"}, condition: MATCHES_ALL});
  else if (off.length)
    rules.push({id: OFF_RULE_ID, priority: OFF_PRIORITY, action: {type: "allowAllRequests"}, condition: {requestDomains: off, resourceTypes: ["main_frame"]}});
  if (signal)
    rules.push({
      id: SIGNAL_RULE_ID, priority: OFF_PRIORITY - 1, action: {type: "modifyHeaders", requestHeaders: [{header: "sec-gpc", operation: "set", value: "1"}]},
      condition: {resourceTypes: EVERYTHING}
    });
  return rules;
}

/*
 * What the worker of a site that is switched off asks for belongs to no page, so the rule for its pages does not reach it. Only a rule
 * that lasts until the browser closes can be for such requests alone.
 */
export const workerRulesOf = ({off, paused}) => paused || !off.length ? [] :
  [{id: OFF_RULE_ID, priority: OFF_PRIORITY, action: {type: "allow"}, condition: {initiatorDomains: off, ...MATCHES_ALL, tabIds: [-1]}}];

const PLACE = {allFrames: true, runAt: "document_start", world: "MAIN", persistAcrossSessions: true};

/* An address of numbers has no names below it, and browsers refuse to be asked for them. */
const matchesOf = off => off.filter(isHostName).map(host => host.startsWith("[") ? `*://${host}/*` : `*://*.${host}/*`);

/* Tests whether someone is a person look at the same details, and would ask for a new proof again and again. */
const PERSON_TESTS = matchesOf(["hcaptcha.com", "recaptcha.net", "challenges.cloudflare.com", "arkoselabs.com", "funcaptcha.com", "captcha-delivery.com"])
  .concat("*://www.google.com/recaptcha/*");

/* A newer description of YouTube's answers, if an update brought one, is handed over by a second script. */
/*
 * Each of YouTube's sites is switched off for itself: the one for phones alone, or the one for videos in other pages, or
 * youtube.com with all below it.
 */
function youtubeScripts(off, shape) {
  const sites = YOUTUBE.filter(host => !covers(new Set(off), host)), below = off.filter(name => nameAndParents(name).slice(1).some(host => sites.includes(host)));
  if (!sites.length)
    return [];
  const place = {...PLACE, matches: sites.map(host => `https://*.${host}/*`), excludeMatches: matchesOf(below), matchOriginAsFallback: false};
  return [{...place, id: "youtube", js: ["youtube.js"]}, ...shape ? [{...place, id: "youtube-shape", js: ["youtube-shape.js"], world: "ISOLATED"}] : []];
}

const everywhere = (id, excludeMatches, js = [`${id}.js`]) => ({
  ...PLACE, id, matches: ["http://*/*", "https://*/*"], excludeMatches, js, matchOriginAsFallback: true
});

/*
 * The counter-scripts (src/counter.js) with their table for all sites. A browser keeps every name it
 * is given in each of its processes, so the script finds the sites in the table itself.
 */
const counterScript = off => everywhere("counter", matchesOf(off), ["counter.js", "counters.js"]);

/* A pause takes them all away. Each is described in full: a change of one that does not name a member may lose it. */
export function scriptsOf({lists, off, youtube, paused, noise, signal}, shape) {
  if (paused)
    return [];
  return [
    ...noise ? [everywhere("noise", [...matchesOf(off), ...PERSON_TESTS])] : [],
    ...signal ? [everywhere("signal", matchesOf(off))] : [],
    ...youtube ? youtubeScripts(off, shape) : [],
    ...lists.detection ? [counterScript(off)] : []
  ];
}
