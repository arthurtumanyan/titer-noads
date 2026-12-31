/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The lists of nothing but names close whole sites. The browser then shows a page that says little, so the
 * plugin shows one of its own, with the list that has the name and a way on for who knows better.
 */
import {covers, hostOfUrl, nameAndParents} from "./names.js";
import {packagedRules, readOwn, readSettings, RULESETS} from "./settings.js";
import {storedRules} from "./stored.js";

const MATCHES_ALL = {excludedResourceTypes: ["csp_report"]};

const openedNames = async () => new Set((await chrome.declarativeNetRequest.getSessionRules()).flatMap(({condition}) => condition.requestDomains || []));

/* Chrome keeps the refused site itself as the page before the one that explains it; Firefox does not. */
export const STEPS_OUT = chrome.runtime.getURL("").startsWith("moz-") ? 1 : 2;

const isNames = id => /-\d$/.test(id);

const has = (names, mine) => Boolean(names) && mine.some(name => names.includes(name));

/* Whether a rule that only looks at the name and kind of a request is for this page. Any other condition is not judged here. */
function isFor({condition}, mine) {
  const {requestDomains, excludedRequestDomains, resourceTypes, excludedResourceTypes, ...more} = condition;
  return !Object.keys(more).length && has(requestDomains, mine) && !has(excludedRequestDomains, mine) &&
    (!resourceTypes || resourceTypes.includes("main_frame")) && !excludedResourceTypes?.includes("main_frame");
}

/*
 * The list that closes the site, or nothing. Read only when a page was refused, which is seldom. The browser does not tell
 * which rule refused it, or whether it was one of this plugin: so this asks whether the lists of names, as a release has
 * changed them, come to a refusal once the rules that allow are taken with them. Where another plugin refuses a site that is
 * also on a list here, the list is named all the same.
 */
export async function closedBy(host) {
  const {lists, off, paused} = await readSettings();
  if (!host || paused || covers(new Set(off), host) || covers(await openedNames(), host))
    return undefined;
  const newer = await storedRules() || {}, mine = nameAndParents(host), found = [];
  for (const {id, list} of RULESETS.filter(set => lists[set.list] && isNames(set.id))) {
    /* A name that left this list closes nothing here, whatever other list has it. */
    const {disable = [], add = [], lift} = newer[id] || {}, gone = new Set(lift?.rule.condition.requestDomains), left = mine.filter(name => !gone.has(name));
    const rules = [...(await packagedRules(id)).filter(rule => !disable.includes(rule.id) && isFor(rule, left)), ...add.filter(rule => isFor(rule, mine))];
    found.push(...rules.map(rule => ({list, rank: rule.priority ?? 1, type: rule.action.type})));
  }
  found.push(...((await readOwn())?.rules || []).filter(rule => isFor(rule, mine)).map(rule => ({rank: rule.priority ?? 1, type: rule.action.type})));
  const rankOf = type => Math.max(0, ...found.filter(rule => rule.type === type).map(({rank}) => rank)), blocked = rankOf("block");
  return blocked > rankOf("allow") ? found.find(({type, rank, list}) => type === "block" && rank === blocked && list)?.list : undefined;
}

/* Opens the site until the browser is closed. Its ads and trackers stay blocked: the rule has the rank of the names. */
export async function openAnyway(url) {
  const api = chrome.declarativeNetRequest, host = hostOfUrl(url), rules = await api.getSessionRules();
  if (!/^https?:/.test(url) || !host)
    throw new Error("not the address of a site");
  if ((await openedNames()).has(host))
    return;
  /* Up to 100 are those of other rules of the plugin. */
  const id = Math.max(100, ...rules.map(rule => rule.id)) + 1;
  await api.updateSessionRules({addRules: [{id, priority: 1, action: {type: "allow"}, condition: {requestDomains: [host], ...MATCHES_ALL}}]});
}

/*
 * The page that explains gets no address, only a reference to one: what is in an address can be read by other plugins and
 * stays in the browser's lists. A reference is good in its tab for an hour, and is gone with the tab or the browser. It is kept
 * outside of the worker, which may be stopped while the page is open.
 */
const REFUSED_MS = 3600000, MOST_REFUSED = 50;
let last = Promise.resolve();

function withRefused(job) {
  const done = last.then(async () => {
    const {refused = {}} = await chrome.storage.session.get("refused"), before = JSON.stringify(refused);
    for (const [ref] of Object.entries(refused).filter(([, {at}]) => !(Math.abs(Date.now() - at) < REFUSED_MS)))
      delete refused[ref];
    const result = job(refused);
    if (JSON.stringify(refused) !== before)
      await chrome.storage.session.set({refused});
    return result;
  });
  last = done.catch(() => null);
  return done;
}

/* The same page refused again in the same tab keeps its reference, so that its explanation keeps its address. */
export const keepRefused = (tabId, url, list) => withRefused(refused => {
  const old = Object.keys(refused).find(ref => refused[ref].tabId === tabId && refused[ref].url === url && refused[ref].list === list), ref = old || crypto.randomUUID();
  delete refused[ref];
  refused[ref] = {tabId, url, list, at: Date.now()};
  Object.keys(refused).slice(0, -MOST_REFUSED).forEach(name => delete refused[name]);
  return ref;
});

/* {url, list}, or nothing for a reference that is unknown, too old or of another tab. */
export const readRefused = (ref, tabId) => withRefused(refused => {
  const found = typeof ref === "string" && Object.hasOwn(refused, ref) && refused[ref];
  return found && tabId !== undefined && found.tabId === tabId ? {url: found.url, list: found.list} : undefined;
});

export const forgetRefused = tabId => withRefused(refused => {
  Object.keys(refused).filter(ref => refused[ref].tabId === tabId).forEach(ref => delete refused[ref]);
});
