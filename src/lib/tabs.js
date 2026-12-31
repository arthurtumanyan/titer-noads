/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * What was blocked on the page in a tab, for the menu and Firefox's button. Kept in memory for the latest tabs, until they close.
 *
 * A request for a page is not yet the page: it may turn into a download or be stopped. So what is blocked
 * from then on waits apart, until the new page tells that it is there.
 */
import {showNumber} from "./badge.js";

const PAGES = 40, NAMES = 200, SAVE_MS = 1000;

/*
 * By the number of a tab: the site, the names with their counts, under `next` those since the last request for a page,
 * and in `since` when the page was last seen to be there.
 */
const pages = new Map();
let loaded, timer;

async function load() {
  const {pages: kept = []} = await chrome.storage.session.get("pages");
  for (const [tabId, {names, next}] of kept)
    pages.set(tabId, {names: new Map(names), next: next && new Map(next)});
}

/* Of a page with very many names only some are kept, and under no name the sum of the others. */
const OTHERS = "";

function shortened(names) {
  const all = [...names].filter(([name]) => name !== OTHERS), rest = all.slice(0, -NAMES).reduce((sum, [, count]) => sum + count, names.get(OTHERS) || 0);
  return rest ? [...all.slice(-NAMES), [OTHERS, rest]] : all;
}

/* The same holds while the worker runs: a page may ask for ever new names, and a person have very many tabs. */
function keepFew() {
  for (const tabId of [...pages.keys()].slice(0, -PAGES))
    pages.delete(tabId);
  for (const page of pages.values()) {
    for (const part of ["names", "next"]) {
      if (page[part]?.size > NAMES + 1)
        page[part] = new Map(shortened(page[part]));
    }
  }
}

/* The browser stops the worker when it is idle, so the counts are kept outside of it, without the name of the open site. */
function saveSoon() {
  timer ??= setTimeout(() => {
    timer = undefined;
    keepFew();
    chrome.storage.session.set({pages: [...pages].map(([tabId, {names, next}]) => [tabId, {names: [...names], ...next && {next: [...next]}}])}).catch(() => null);
  }, SAVE_MS);
}

function counted(tabId) {
  const {names, next} = pages.get(tabId) || {names: []};
  return [...together(names, next)];
}

/* Changes are made in the order of the calls, the first after what was kept is there. */
const ready = () => loaded ??= load();
const change = (tabId, job) => ready().then(() => {
  saveSoon();
  showNumber(tabId, () => counted(tabId).reduce((sum, [, count]) => sum + count, 0));
  return job();
});

const together = (one, other = []) => {
  const sums = new Map(one);
  other.forEach((count, name) => sums.set(name, (sums.get(name) || 0) + count));
  return sums;
};

/* Firefox may tell of the request after it told of the page, but what is blocked for the page always after the request. */
export const pageAsked = (tabId, time) => change(tabId, () => {
  const {site, names = new Map(), next, since = 0} = pages.get(tabId) || {};
  pages.delete(tabId);
  pages.set(tabId, since >= time ? {site, names: new Map(), since} : {site, names: together(names, next), next: new Map(), since});
});

/* The page itself says so, and the browser names the new address: whichever is first. */
export function pageArrived(tabId, site) {
  const since = Date.now();
  return change(tabId, () => {
    const page = pages.get(tabId), isNew = !page || page.next || (page.site ?? site) !== site;
    pages.set(tabId, {site, names: isNew ? page?.next || new Map() : page.names, since});
  });
}

export const blockedIn = (tabId, name) => change(tabId, () => {
  if (!pages.has(tabId))
    pages.set(tabId, {names: new Map()});
  const {names, next = names} = pages.get(tabId);
  next.set(name, (next.get(name) || 0) + 1);
});

export const forgetPage = tabId => change(tabId, () => pages.delete(tabId));

/* The site in a tab, where it is known without waiting. */
export const siteOfTab = tabId => pages.get(tabId)?.site;

/* As [name, count], the most first. */
export const blockedOn = tabId => ready().then(() => counted(tabId).sort(([, a], [, b]) => b - a));
