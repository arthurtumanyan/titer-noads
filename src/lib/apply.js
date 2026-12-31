/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Brings the browser to what the settings, a person's own filters and the lists ask for.
 *
 * What is stored is what the browser was last known to do. A change is therefore tried on the browser first and stored
 * only once all of it is in place. Before the first call that changes anything a mark, `recovery`, is stored, and it is
 * taken away by the same write that stores the change. So a mark that is found means that a change failed or that the
 * worker was stopped within one, and the browser is brought back to what is stored. While that does not succeed the
 * mark holds the reason, and the plugin's pages say that the protection is incomplete.
 *
 * Every step asks the browser what is there and changes only what differs, so it can be repeated at any time.
 */
import {applyAnswers} from "./answers.js";
import {showCount, showTrouble} from "./badge.js";
import {liftOf} from "./names.js";
import {forMozilla} from "./network.js";
import {packagedRules, readOwn, readSettings, RULESETS, rulesOf, scriptsOf, workerRulesOf} from "./settings.js";
import {packaged, storedRules, storedShape} from "./stored.js";

const RELEASE_IDS_FROM = 1000, WORKER_RULE_ID = 1;
/* A release is one for both browsers, and a person's filters may name stand-ins too. */
const IN_FIREFOX = chrome.runtime.getURL("").startsWith("moz-");

/* Firefox names all members that a rule could have, with nothing in them, and both give a script's matches in their own order. */
function plain(value) {
  if (Array.isArray(value))
    return value.map(plain);
  if (typeof value !== "object" || value === null)
    return value;
  return Object.fromEntries(Object.entries(value).filter(([, part]) => part !== null && part !== undefined).sort(([one], [other]) => one < other ? -1 : 1)
    .map(([name, part]) => [name, plain(part)]));
}

const ruleText = rule => JSON.stringify(plain({...rule, priority: rule.priority ?? 1}));
const inOrder = list => [...new Set(list || [])].sort();

function scriptText({id, js, matches, excludeMatches, allFrames = false, matchOriginAsFallback = false, runAt = "document_idle", world = "ISOLATED", persistAcrossSessions = true}) {
  return JSON.stringify([id, js.map(name => name.replace(/^\//, "")), inOrder(matches), inOrder(excludeMatches), allFrames, matchOriginAsFallback, runAt, world, persistAcrossSessions]);
}

function same(one, other) {
  const items = new Set(other);
  return one.length === items.size && one.every(item => items.has(item));
}

function must(holds, what) {
  if (!holds)
    throw new Error(`the browser did not take over ${what}`);
}

/* --- lists ---------------------------------------------------------------------------------- */

/* "The set of enabled rulesets exceeds the rule count limit", and in Firefox "exceeds GUARANTEED_MINIMUM_STATIC_RULES". */
const isFull = error => /exceed/i.test(error?.message);

/*
 * A browser guarantees each plugin 30000 rules, and Firefox gives no more, which is enough for the lists
 * that start switched on. Each list is asked for alone, so that one that finds no room stops nothing else.
 * The lists without room are returned.
 */
async function applyLists(lists) {
  const api = chrome.declarativeNetRequest, have = await api.getEnabledRulesets(), full = new Set();
  const spare = RULESETS.filter(({id, list}) => !lists[list] && have.includes(id)).map(({id}) => id);
  if (spare.length)
    await api.updateEnabledRulesets({disableRulesetIds: spare});
  for (const {id, list} of RULESETS.filter(set => lists[set.list] && !have.includes(set.id))) {
    try {
      if (!full.has(list))
        await api.updateEnabledRulesets({enableRulesetIds: [id]});
    } catch (error) {
      if (!isFull(error))
        throw error;
      full.add(list);
    }
  }
  /* Half a list is none. */
  if (full.size)
    await api.updateEnabledRulesets({disableRulesetIds: RULESETS.filter(({list}) => full.has(list)).map(({id}) => id)});
  must(same(await api.getEnabledRulesets(), RULESETS.filter(({list}) => lists[list] && !full.has(list)).map(({id}) => id)), "the lists");
  return [...full];
}

/* --- rules ---------------------------------------------------------------------------------- */

/*
 * A browser refuses all rules of a call for one regular expression that it finds too large. A rule that
 * waits for the headers of an answer only comes with the package: Firefox has no such condition.
 */
async function fits({condition}) {
  if (condition.responseHeaders)
    return false;
  return !condition.regexFilter ||
    (await chrome.declarativeNetRequest.isRegexSupported({regex: condition.regexFilter, isCaseSensitive: condition.isUrlFilterCaseSensitive === true})).isSupported;
}

/* What a rule does, as far as one may stand for another: a list may well make a stand-in of a block. */
const effectOf = ({action: {type}}) => type.startsWith("allow") ? "allow" : type === "redirect" ? "block" : type;

/* The sites that a rule names as the place of what is asked for, also in its pattern. */
const targetsOf = ({requestDomains = [], urlFilter = ""}) => [...requestDomains, ...(/^\|\|([a-z0-9.-]+\.[a-z0-9-]+)/i.exec(urlFilter) || []).slice(1)];
const expressionOf = ({regexFilter = ""}) => regexFilter.replaceAll("\\.", ".");

/*
 * Whether `next` may be what a release puts in the place of the packaged rule `old`. A release only says which rules
 * go and which come, not which of them belong together, so this errs on the side of yes: a rule that is kept in vain blocks
 * or allows as it did in the package.
 */
function mayReplace(next, old) {
  if (effectOf(next) !== effectOf(old))
    return false;
  const one = next.condition, other = old.condition, sites = targetsOf(one), before = targetsOf(other);
  return Boolean(one.urlFilter) && one.urlFilter === other.urlFilter || Boolean(one.initiatorDomains?.some(host => other.initiatorDomains?.includes(host))) || sites.some(host => before.includes(host)) ||
    Boolean(other.regexFilter) && sites.some(host => expressionOf(other).includes(host)) || Boolean(one.regexFilter) && before.some(host => expressionOf(one).includes(host));
}

/* How much of two patterns is the same at their ends, from 0 to 1. */
function likeness(one = "", other = "") {
  const most = Math.min(one.length, other.length);
  let start = 0, end = 0;
  while (start < most && one[start] === other[start])
    start++;
  while (end < most - start && one.at(-1 - end) === other.at(-1 - end))
    end++;
  return (start + end) / Math.max(one.length, other.length, 1);
}

/* All that a rule asks for beside its pattern and the headers. */
const frameOf = ({urlFilter: _filter, responseHeaders: _headers, ...rest}) => JSON.stringify(plain(rest));

/*
 * The rules of `gone` that stay because the browser cannot take `next`. Where none names the same sites, that is the one most like
 * it, and no more: else a rule that is new and cannot be used would hold up all that a list takes back.
 */
function keptFor(next, gone) {
  const related = gone.filter(old => mayReplace(next, old));
  if (related.length)
    return related;
  const patternOf = ({condition: {urlFilter, regexFilter}}) => urlFilter ?? regexFilter, like = old => likeness(patternOf(next), patternOf(old));
  const isOfItsKind = ({condition}) => ["regexFilter", "responseHeaders"].some(name => condition[name] && next.condition[name]) ||
    frameOf(condition) === frameOf(next.condition) && like({condition}) >= 0.5;
  return gone.filter(old => effectOf(old) === effectOf(next) && isOfItsKind(old)).sort((one, other) => like(other) - like(one)).slice(0, 1);
}

/*
 * Rules that a release changed are switched off in the package and added beside it. Where the browser cannot take
 * what is added, the packaged rule that it may be meant to replace stays at work, and `unused` counts what was left out.
 */
async function releaseRules(lists, release = {}) {
  const added = [], disabled = new Map(), others = Object.values(release).some(({disable}) => disable?.length) ? await packaged("other") : {};
  let unused = 0;
  for (const {id, list} of RULESETS) {
    /* A release is for both browsers, so it also names rules that only the other one has. */
    const elsewhere = new Set(others[id]?.map(rule => rule.id)), {add = [], lift} = release[id] || {}, disable = (release[id]?.disable || []).filter(number => !elsewhere.has(number));
    const usable = await Promise.all((lists[list] ? add : []).map(fits));
    const refused = add.filter((_, at) => usable[at] === false);
    unused += refused.length;
    added.push(...add.filter((_, at) => usable[at]), ...lift && lists[list] ? liftOf(lift, lists) : []);
    const gone = refused.length && disable.length ? (await packagedRules(id)).filter(old => disable.includes(old.id)) : [];
    const keep = new Set(refused.flatMap(next => keptFor(next, gone)).map(old => old.id));
    disabled.set(id, disable.filter(number => !keep.has(number)));
  }
  return {added: added.map((rule, at) => ({...rule, id: RELEASE_IDS_FROM + at})), disabled, unused};
}

/* All in one call, of which a browser takes everything or nothing. */
async function applyDynamicRules(rules) {
  const api = chrome.declarativeNetRequest, have = new Map((await api.getDynamicRules()).map(rule => [rule.id, ruleText(rule)]));
  const wanted = new Map(rules.map(rule => [rule.id, ruleText(rule)]));
  const removeRuleIds = [...have.keys()].filter(id => wanted.get(id) !== have.get(id)), addRules = rules.filter(({id}) => wanted.get(id) !== have.get(id));
  if (!removeRuleIds.length && !addRules.length)
    return;
  await api.updateDynamicRules({removeRuleIds, addRules});
  must(same((await api.getDynamicRules()).map(({id}) => id), [...wanted.keys()]), "the rules");
}

async function applyWorkerRules(rules) {
  const api = chrome.declarativeNetRequest, have = (await api.getSessionRules()).filter(({id}) => id === WORKER_RULE_ID);
  if (same(have.map(ruleText), rules.map(ruleText)))
    return;
  await api.updateSessionRules({removeRuleIds: [WORKER_RULE_ID], addRules: rules});
  must((await api.getSessionRules()).filter(({id}) => id === WORKER_RULE_ID).length === rules.length, "the rule for the workers of sites");
}

async function applyDisabledRules(disabled) {
  const api = chrome.declarativeNetRequest;
  for (const [rulesetId, wanted] of disabled) {
    const off = await api.getDisabledRuleIds({rulesetId}), disableRuleIds = wanted.filter(id => !off.includes(id)), enableRuleIds = off.filter(id => !wanted.includes(id));
    if (!disableRuleIds.length && !enableRuleIds.length)
      continue;
    await api.updateStaticRules({rulesetId, enableRuleIds, disableRuleIds});
    must(same(await api.getDisabledRuleIds({rulesetId}), [...new Set(wanted)]), "the changes of a list");
  }
}

/* --- scripts -------------------------------------------------------------------------------- */

/*
 * Scripts that have to be in place before the page's own run are started by the browser itself, which keeps them over a
 * restart. One that is refused does not keep the others out, and a change that is refused leaves the script as it was.
 */
async function applyScripts(wanted, fresh) {
  const api = chrome.scripting, have = new Map((await api.getRegisteredContentScripts()).map(script => [script.id, scriptText(script)])), failed = [];
  const spare = [...have.keys()].filter(id => !wanted.some(script => script.id === id));
  if (spare.length)
    await api.unregisterContentScripts({ids: spare}).catch(error => failed.push(error));
  for (const script of wanted.filter(({id, ...rest}) => fresh || have.get(id) !== scriptText({id, ...rest})))
    await (have.has(script.id) ? api.updateContentScripts([script]) : api.registerContentScripts([script])).catch(error => failed.push(error));
  if (failed.length)
    throw failed[0];
  must(same((await api.getRegisteredContentScripts()).map(scriptText), wanted.map(scriptText)), "the scripts");
}

/* --- all together --------------------------------------------------------------------------- */

const confirmed = async () => ({settings: await readSettings(), own: await readOwn(), rules: await storedRules(), shape: await storedShape()});

const without = (settings, full) => full.length ? {...settings, lists: {...settings.lists, ...Object.fromEntries(full.map(list => [list, false]))}} : settings;

/*
 * Which lists find room is known first, because all else depends on it. A change stops at the first failure; on the way back
 * (`allThatGoes`) each step is taken for itself, so that one failure costs no more protection than it has to.
 */
async function bring({settings: asked, own, rules, shape}, {allThatGoes = false, fresh = false} = {}) {
  const failed = [];
  const step = async job => {
    try {
      return await job();
    } catch (error) {
      if (!allThatGoes)
        throw error;
      failed.push(error);
      return undefined;
    }
  };
  const full = await step(() => applyLists(asked.lists)) || [], settings = without(asked, full);
  /* What replaces a packaged rule is there before that one goes. */
  const unused = await step(async () => {
    const {added, disabled, unused: left} = await releaseRules(settings.lists, rules);
    await applyDynamicRules([...rulesOf(settings, own), ...added].map(rule => IN_FIREFOX ? forMozilla(rule) : rule));
    await applyDisabledRules(disabled);
    return left;
  });
  await step(() => applyWorkerRules(workerRulesOf(settings)));
  await step(() => applyAnswers(settings));
  await step(() => applyScripts(scriptsOf(settings, shape), fresh));
  await showCount().catch(() => null);
  if (failed.length)
    throw failed[0];
  return {settings, full, unused};
}

const reasonOf = error => String(error?.message || error);
const mark = (error = "") => chrome.storage.local.set({recovery: {at: Date.now(), error}});

async function markFailure(error) {
  await mark(reasonOf(error)).catch(() => null);
  await showTrouble(true).catch(() => null);
}

/* The browser is brought to what is stored: at a start, and after a change that failed or was cut off. */
export async function settle({fresh = false} = {}) {
  /* Even where nothing can be stored the browser is put right. */
  await mark().catch(() => null);
  try {
    const {settings, full, unused} = await bring(await confirmed(), {allThatGoes: true, fresh});
    await chrome.storage.local.set({...full.length ? {settings} : {}, unused, recovery: null});
  } catch (error) {
    await markFailure(error);
    throw error;
  }
  await showTrouble(false).catch(() => null);
}

/* For a worker that starts: only where the one before it left a mark is there anything to do. Says whether there was. */
export async function recover() {
  const {recovery} = await chrome.storage.local.get("recovery");
  if (recovery)
    await settle();
  return Boolean(recovery);
}

/*
 * Carries out a change: `state` has those of settings, own, rules and shape that are new, `values` what is stored along with
 * them. Returns the lists for which the browser has no room; they are switched off, so that the settings say what is true.
 */
export async function commit(state, values = {}) {
  await mark();
  let full;
  try {
    const done = await bring({...await confirmed(), ...state});
    full = done.full;
    await chrome.storage.local.set({...values, ...state.settings || full.length ? {settings: done.settings} : {}, unused: done.unused, recovery: null});
  } catch (error) {
    await settle().catch(() => null);
    throw error;
  }
  await showTrouble(false).catch(() => null);
  return full;
}

/* What the pages say of it. A mark without a reason is one of a change that is still going on. */
export async function protection(busy) {
  const {recovery} = await chrome.storage.local.get("recovery"), error = recovery && (recovery.error || !busy && "a change was cut off");
  return error ? {ok: false, error, since: recovery.at} : {ok: true};
}
