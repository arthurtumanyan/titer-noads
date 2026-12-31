/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * How many requests were blocked, today and in all. The numbers stay on the device. Only where a
 * person switched it on, titer gets one report a day: the version of the plugin and the number blocked since the
 * report before, without a site, an address or anything that tells one browser from another.
 */
import {hostOfUrl} from "./names.js";
import {SITE, sharing} from "./pages.js";
import {blockedIn, forgetPage, pageAsked} from "./tabs.js";

const SAVE_MS = 2000, REPORT_MS = 15000;
/* Of the rules that are gone with the browser: src/lib/danger.js takes numbers from 101, src/lib/apply.js has the 1. The rank is above a pause. */
const NAMELESS_RULE_ID = 2, NAMELESS_PRIORITY = 101;
const NONE = {day: "", today: 0, total: 0, unsent: 0, sent: ""};

/* The day where the person is, as 2026-12-28. */
const dayNow = () => new Date().toLocaleDateString("sv");

/*
 * Blocked requests that are not in the numbers yet: what each is known by, with its tab, and whether it may be reported, which
 * is decided when it is counted. `waiting` has those since the last change of the consent, `silent` those before it.
 */
const waiting = new Map();
let silent = new Map();
/* How often the consent changed. */
let changes = 0;
let last = Promise.resolve();

/* What reads and writes the numbers goes one after the other. */
function inTurn(job) {
  const done = last.then(job);
  last = done.catch(() => null);
  return done;
}

async function read() {
  const {counts} = await chrome.storage.local.get("counts"), day = dayNow();
  const now = {...NONE, since: day, ...counts};
  return now.day === day ? now : {...now, day, today: 0};
}

/* Whether a tab is of a private window. One that is gone and was never seen is taken for one. */
const isPrivate = new Map();

export function noteTab({id, incognito}) {
  if (id !== undefined && incognito !== undefined)
    isPrivate.set(id, incognito);
}

async function privateTab(tabId) {
  if (!isPrivate.has(tabId))
    noteTab({id: tabId, incognito: await chrome.tabs.get(tabId).then(tab => tab?.incognito ?? true, () => true)});
  return isPrivate.get(tabId);
}

/* A request of no tab, as of a site's worker: Firefox says whether it is private, Chrome only whether there are private windows. */
async function privateWindows() {
  const [seesThem, windows] = await Promise.all([chrome.extension.isAllowedIncognitoAccess(), chrome.windows.getAll()]);
  return seesThem && windows.some(({incognito}) => incognito);
}

async function countOpen(requests) {
  const tabs = new Map();
  let count = 0;
  for (const {tabId, incognito: told, isHidden, isOurs} of requests.values()) {
    if (isOurs && !await isOurs())
      continue;
    const incognito = told ?? await isHidden, key = incognito ?? tabId;
    if (!tabs.has(key))
      tabs.set(key, typeof incognito === "boolean" ? incognito : await privateTab(tabId).catch(() => true));
    count += tabs.get(key) ? 0 : 1;
  }
  return count;
}

/*
 * Pages with many ads block many requests at once, so the numbers are written every few seconds. Firefox
 * asks for a script or picture ahead of time and again when the page comes to it: the same address in the
 * same frame of the same page counts once until the numbers are written. What is blocked in private windows is not counted.
 */
async function save() {
  const mine = new Map(waiting), kept = silent, before = changes;
  waiting.clear();
  silent = new Map();
  const reportable = await countOpen(mine), more = reportable + await countOpen(kept), counts = await read();
  const unsent = await sharing() && before === changes ? counts.unsent + reportable : 0;
  await chrome.storage.local.set({counts: {...counts, today: counts.today + more, total: counts.total + more, unsent}});
}

/* By the number of a tab: how many pages it has begun. */
const begun = new Map();
let timer;

export function beginPage({tabId, timeStamp}) {
  begun.set(tabId, (begun.get(tabId) || 0) + 1);
  pageAsked(tabId, timeStamp);
}

export function endPage(tabId) {
  begun.delete(tabId);
  /* What it blocked last is still to be counted. */
  setTimeout(() => isPrivate.delete(tabId), 2 * SAVE_MS);
  forgetPage(tabId);
}

/* `isOurs` is given where it is not known yet whether blocking is on; it is asked before the request gets into the numbers. */
export function countBlocked({tabId, frameId, url, incognito}, isOurs) {
  const key = `${tabId} ${begun.get(tabId)} ${frameId} ${url}`;
  if (waiting.has(key) || silent.has(key))
    return;
  if (tabId >= 0)
    blockedIn(tabId, hostOfUrl(url));
  /* Asked now: the last private window may be closed before the numbers are written. */
  const isHidden = incognito === undefined && tabId < 0 ? privateWindows().catch(() => true) : undefined;
  waiting.set(key, {tabId, incognito, isHidden, isOurs});
  timer ??= setTimeout(() => {
    timer = undefined;
    inTurn(save);
  }, SAVE_MS);
}

export const readCounts = () => inTurn(async () => {
  const {today, total, since} = await read();
  return {today, total, since};
});

let sending = null;

/*
 * A browser puts the address of the plugin on what it sends, and in Firefox that is another one in every installation. It is
 * taken off by a rule for this one request. Without the rule nothing is sent.
 */
async function nameless(job) {
  const api = chrome.declarativeNetRequest, removeRuleIds = [NAMELESS_RULE_ID];
  await api.updateSessionRules({removeRuleIds, addRules: [{
    id: NAMELESS_RULE_ID, priority: NAMELESS_PRIORITY, action: {type: "modifyHeaders", requestHeaders: [{header: "origin", operation: "remove"}]},
    condition: {urlFilter: `|${SITE}report|`, resourceTypes: ["xmlhttprequest"], tabIds: [-1]}
  }]});
  try {
    return await job();
  } finally {
    await api.updateSessionRules({removeRuleIds}).catch(() => null);
  }
}

async function sendReport() {
  const before = changes, counts = await inTurn(read);
  if (counts.sent === counts.day || !await sharing())
    return;
  const stop = new AbortController();
  sending = stop;
  try {
    const answer = await nameless(async () => {
      /* Asked last: a no may have come while the numbers were read. */
      if (!await sharing() || before !== changes)
        return undefined;
      return fetch(`${SITE}report`, {
        method: "POST", body: JSON.stringify({version: chrome.runtime.getManifest().version, blocked: counts.unsent}),
        cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.any([stop.signal, AbortSignal.timeout(REPORT_MS)])
      });
    });
    if (answer?.ok)
      await inTurn(async () => {
        const now = await read();
        await chrome.storage.local.set({counts: {...now, unsent: before === changes ? Math.max(0, now.unsent - counts.unsent) : 0, sent: counts.day}});
      });
  } finally {
    sending = null;
  }
}

let reporting = null;

/* A report that does not arrive is made again at the next look for lists. */
export function report() {
  reporting ??= sendReport().finally(() => {
    reporting = null;
  });
  return reporting;
}

/*
 * To be called as soon as the consent changes, before anything is waited for: a report on its way is stopped, and what was
 * blocked until now is never reported, neither what is stored nor what waits to be.
 */
export function consentChanged() {
  changes++;
  sending?.abort();
  waiting.forEach((request, key) => silent.set(key, request));
  waiting.clear();
  return inTurn(async () => chrome.storage.local.set({counts: {...await read(), unsent: 0}}));
}
