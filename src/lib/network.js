/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Turns network filters into rules of the browsers' declarativeNetRequest interface.
 */
import {covers} from "./names.js";
import {splitDomains} from "./filters.js";

/* The files of src/stand-ins, by the names the lists have for them. */
const STAND_INS = {
  "noop.js": ["noopjs", "noop.js", "blank-js", "hd-main.js", "sensors-analytics.js", "chartbeat.js", "outbrain-widget.js",
    "optimizely.js", "adthrive_abd.js", "freestar_pubfig.js", "ampproject_v0.js"],
  "noop.html": ["noopframe", "noop.html", "blank-html"],
  "noop.css": ["noopcss", "noop.css", "blank-css"],
  "noop.txt": ["nooptext", "noop.txt", "empty", "blank-text"],
  "pixel.gif": ["1x1.gif", "1x1-transparent.gif", "1x1-transparent-gif"],
  "2x2.png": ["2x2.png", "2x2-transparent.png", "2x2-transparent-png", "3x2.png", "3x2-transparent.png"],
  "32x32.png": ["32x32.png", "32x32-transparent.png"],
  "silence.mp3": ["noopmp3-0.1s", "noop-0.1s.mp3", "blank-mp3"],
  "blank.mp4": ["noopmp4-1s", "noop-1s.mp4", "blank-mp4"],
  "vast.xml": ["noopvast-2.0", "noopvast-3.0", "noopvast-4.0", "noop-vast2.xml", "noop-vast3.xml", "noop-vast4.xml"],
  "vmap.xml": ["noopvmap-1.0", "noop-vmap1.xml", "noop-vmap1.0.xml"],
  "adsbygoogle.js": ["googlesyndication_adsbygoogle.js", "googlesyndication.com/adsbygoogle.js"],
  "gpt.js": ["googletagservices_gpt.js", "googletagservices.com/gpt.js"],
  "ima.js": ["google-ima.js", "google-ima3"],
  "gtm.js": ["googletagmanager_gtm.js", "googletagmanager.com/gtm.js"],
  "analytics.js": ["google-analytics_analytics.js", "google-analytics.com/analytics.js"],
  "ga.js": ["google-analytics_ga.js", "google-analytics.com/ga.js"],
  "cx-api.js": ["google-analytics_cx_api.js", "google-analytics.com/cx/api.js"],
  "ad-status.js": ["doubleclick_instream_ad_status.js", "doubleclick.net/instream/ad_status.js"],
  "apstag.js": ["amazon_apstag.js"],
  "amazon-ads.js": ["amazon_ads.js", "amazon-adsystem.com/aax2/amzn_ads.js"],
  "prebid-ads.js": ["prebid-ads.js", "nitropay_ads.js"],
  "fingerprint.js": ["fingerprint2.js", "fingerprint3.js"],
  "beacon.js": ["scorecardresearch_beacon.js", "scorecardresearch.com/beacon.js"],
  "detectors.js": ["nofab.js", "fuckadblock.js-3.2.0", "nobab.js", "nobab2.js", "bab-defuser.js"],
  "popads.js": ["popads.js", "popads.net.js", "popads-dummy.js"]
};
const STAND_IN = new Map(Object.entries(STAND_INS).flatMap(([file, names]) => names.map(name => [name, file])));

/* The short names some lists have for options, and those that say nothing to a browser. */
const SHORT = {
  "3p": "third-party", "1p": "~third-party", "first-party": "~third-party", "strict3p": "third-party", "strict1p": "~third-party",
  xhr: "xmlhttprequest", css: "stylesheet", frame: "subdocument", doc: "document", from: "domain", ghide: "generichide",
  ehide: "elemhide", popunder: "popup"
};
/*
 * The ad hosts pages load most. A list may say "whatever is blocked on this site gets a stand-in",
 * and a browser's rules cannot ask what others blocked, so such a filter is read as one for these.
 */
const AD_HOSTS = ["2mdn.net", "adform.net", "adnxs.com", "adsafeprotected.com", "adskeeper.com", "amazon-adsystem.com", "an.yandex.ru", "bidswitch.net",
  "casalemedia.com", "criteo.com", "criteo.net", "doubleclick.net", "doubleverify.com", "exoclick.com", "exosrv.com", "google-analytics.com",
  "googleadservices.com", "googlesyndication.com", "googletagservices.com", "imrworldwide.com", "juicyads.com", "magsrv.com", "mc.yandex.ru",
  "media.net", "mgid.com", "moatads.com", "openx.net", "outbrain.com", "popads.net", "propellerads.com", "pubmatic.com", "quantserve.com",
  "rubiconproject.com", "scorecardresearch.com", "smartadserver.com", "taboola.com"];

const SILENT = /^(?:_+|reason)$/;

const TYPES = {
  script: "script", image: "image", stylesheet: "stylesheet", object: "object",
  xmlhttprequest: "xmlhttprequest", subdocument: "sub_frame", ping: "ping",
  websocket: "websocket", media: "media", font: "font", other: "other", document: "main_frame"
};

export const PRIORITY = {names: 1, block: 2, redirect: 3, allow: 4, important: 5};

const HOST_ONLY = /^\|\|([a-z0-9.-]+\.[a-z0-9-]+)\^$/i;
const KNOWN = new Set([...Object.keys(TYPES), "third-party", "domain", "match-case", "important", "popup", "csp",
  "rewrite", "generichide", "elemhide", "genericblock", "to", "denyallow", "redirect", "redirect-rule", "removeparam", "all", "method", "header"]);
/* What a rule that waits for the answer cannot do as well: it can only refuse what is left of the request. */
/* What changes something about a request and blocks none: `||forum.example^$doc,removeparam=ref` says nothing against the site. */
const CHANGES = ["removeparam", "csp", "permissions", "redirect", "redirect-rule", "rewrite", "replace", "header"];
const NOT_ON_ANSWER = ["all", "popup", "document", "csp", "removeparam", "redirect", "redirect-rule", "rewrite", "generichide", "elemhide"];

export function hostOf(pattern) {
  const found = HOST_ONLY.exec(pattern);
  return found ? found[1].toLowerCase() : null;
}

/* urlFilter knows the same anchors as the lists; only forms the browsers refuse are changed. */
function urlFilterOf(pattern) {
  const filter = pattern.replace(/\*{2,}/g, "*").replace(/^(?:\|\|)?\*+|\*+$/g, "");
  if (/[^\x00-\x7f]/.test(filter))
    return null;
  return filter;
}

/*
 * Whether Chrome's engine, RE2, takes an expression. It knows no look around and no reference back, and
 * repeats a part 1000 times at most; Chrome refuses an unpacked plugin with a rule beyond that. Firefox
 * has the engine the lists are written for.
 */
export function re2Takes(source) {
  return !/\(\?(?:[=!]|<[=!])|\\[1-9]|\{(?:\d+,)?(?!1000\D)\d{4,}/.test(source);
}

/*
 * header=name:value as Chrome's condition on the headers of an answer, or null. The lists mean a value
 * that holds the text, where * is any text and ? one character or none. Chrome compares a whole value in
 * the same writing, so the text gets a * on both sides. Of an expression only plain text can be said so.
 * Chrome has no regard to case and may take a value apart at its commas: a text with a comma is left out.
 */
function answerHeader(text) {
  const [, name, value] = /^([^:]+):?(.*)$/.exec(text.trim()) || [];
  if (!name || value.startsWith("~") || value.includes(","))
    return null;
  if (!value)
    return {header: name.toLowerCase()};
  const expression = /^\/(.+)\/i?$/.exec(value);
  const plain = expression ? /^(\^?)((?:[^\\^$.*+?()[\]{}|]|\\\W)*)(\$?)$/.exec(expression[1]) : ["", value.startsWith("*"), value, /(?:^|[^\\])\*$/.test(value)];
  if (!plain)
    return null;
  const held = expression ? plain[2].replace(/\\(.)/g, "$1").replace(/[*?\\]/g, "\\$&") : value;
  return {header: name.toLowerCase(), values: [`${plain[1] ? "" : "*"}${held}${plain[3] ? "" : "*"}`]};
}

function resourceTypes(options) {
  const include = [], exclude = [];
  for (const name of options.keys()) {
    const type = TYPES[name.replace(/^~/, "")];
    if (type)
      (name.startsWith("~") ? exclude : include).push(type);
  }
  return {include, exclude};
}

/* The options of a filter under their long names. */
export function plainOptions(options) {
  const plain = new Map();
  for (const [name, value] of options) {
    const bare = name.replace(/^~/, "");
    if (SILENT.test(bare))
      continue;
    const long = Object.hasOwn(SHORT, bare) ? SHORT[bare] : bare;
    plain.set(name.startsWith("~") ? (long.startsWith("~") ? long.slice(1) : `~${long}`) : long, value);
  }
  return plain;
}

/*
 * Whether a rule only takes requests that other rules block: of a blocked host, or of one path. A folder can
 * hold a site's own pictures. A rule for all requests of a site is narrowed to the ad hosts.
 */
function blockedAnyway(condition, blocked) {
  if (condition.requestDomains)
    return condition.requestDomains.every(name => covers(blocked, name));
  if (condition.urlFilter?.endsWith("/"))
    return covers(blocked, /^\|\|([a-z0-9.-]+)/.exec(condition.urlFilter)?.[1] || "");
  if (condition.regexFilter || /[\w-]\/[\w*./-]*\w{3}/.test(condition.urlFilter))
    return true;
  if (condition.urlFilter || condition.domainType === "firstParty")
    return false;
  condition.requestDomains = AD_HOSTS;
  return true;
}

/*
 * The endings that the sites named in the lists have most often, the most common first: com, ru, net,
 * org, co.uk ... A list writes name.* for a site under any ending, and a browser's rule cannot. With
 * 50 endings 91 of 100 names of the lists are met, and the rules grow by a twelfth.
 */
export function commonEndings(filters, count = 50) {
  const names = new Set(filters.flatMap(filter => {
    if (filter.kind !== "network")
      return [filter.domains];
    const options = plainOptions(filter.options);
    return ["domain", "to", "denyallow"].filter(name => typeof options.get(name) === "string").map(name => splitDomains(options.get(name), "|"));
  }).flatMap(({include, exclude}) => [...include, ...exclude]));
  const uses = new Map();
  for (const name of names) {
    const ending = /\.((?:(?:com?|net|org|gov|edu|ac)\.)?[a-z]{2}|[a-z][a-z0-9-]+)$/.exec(name)?.[1];
    if (ending)
      uses.set(ending, (uses.get(ending) || 0) + 1);
  }
  return [...uses].sort(([a, used], [b, usedToo]) => usedToo - used || a.localeCompare(b)).slice(0, count).map(([ending]) => ending);
}

/*
 * Returns {rules, popup, pages, spared, skipped}: rules without ids, a popup pattern, page exceptions
 * for element hiding, an exception to stand-ins (sparedRules), or the reason a filter has no counterpart. `blocked` holds the host names
 * that the lists block as a whole, `endings` those for names with an open ending.
 */
export function convertNetwork(filter, blocked = new Set(), endings = []) {
  const {exception} = filter, options = plainOptions(filter.options);
  for (const name of options.keys()) {
    if (!KNOWN.has(name.replace(/^~/, "")))
      return {skipped: `option ${name}`};
  }
  const named = option => splitDomains(typeof options.get(option) === "string" ? options.get(option) : "", "|");
  const domains = named("domain"), targets = named("to"), spared = named("denyallow");
  const whole = names => names.filter(name => !name.endsWith(".*") && !name.startsWith(">"));
  /* A rule of a browser takes whole names only: name.* is written out with the common endings. */
  const written = names => names.filter(name => !name.startsWith(">")).flatMap(
    name => name.endsWith(".*") ? endings.map(ending => `${name.slice(0, -1)}${ending}`) : [name]);
  const initiators = (options.has("generichide") || options.has("elemhide") ? whole : written)(domains.include);
  if ((domains.include.length || domains.odd) && !initiators.length)
    return {skipped: "domain with an open ending"};

  const answer = options.has("header") ? answerHeader(String(options.get("header"))) : null;
  /* Only Chrome waits for an answer, so the expression has to be one that Chrome takes. */
  if (options.has("header") && (!answer || exception || NOT_ON_ANSWER.some(name => options.has(name)) || (filter.regex && !re2Takes(filter.regex))))
    return {skipped: "condition on an answer that the browser cannot test"};

  if (options.has("generichide") || options.has("elemhide")) {
    if (!exception || filter.regex)
      return {skipped: "page option on a blocking filter"};
    const pattern = filter.pattern.replace(/^\*+$/, ""), patterns = initiators.length ? initiators.map(name => `||${name}^`) : [pattern].filter(Boolean);
    return {pages: patterns.map(page => ({pattern: page, all: options.has("elemhide")}))};
  }

  if (options.has("genericblock"))
    return {skipped: "page option for filters without a site"};
  const types = resourceTypes(options);
  const everything = options.has("all") || !exception && options.has("document");
  const popup = options.has("popup") || everything && !CHANGES.some(name => options.has(name)) ? {pattern: filter.pattern, exception, initiators} : null;
  if (options.has("popup") && !types.include.length)
    return {popup};

  const condition = {};
  const host = hostOf(filter.pattern);
  if (filter.regex) {
    if (filter.regex.length >= 1000 || /[^\x00-\x7f]/.test(filter.regex))
      return {skipped: "regular expression the browsers refuse", popup};
    condition.regexFilter = filter.regex;
  } else if (host) {
    condition.requestDomains = [host];
  } else {
    const urlFilter = urlFilterOf(filter.pattern);
    if (urlFilter === null)
      return {skipped: "pattern the browser refuses", popup};
    if (urlFilter)
      condition.urlFilter = urlFilter;
    else if (!initiators.length && !targets.include.length && !options.has("removeparam") && types.include.join() !== "ping")
      return {skipped: "matches every request", popup};
  }
  const requested = written(targets.include), unrequested = written([...targets.exclude, ...spared.include]);
  if (targets.include.length || targets.odd) {
    if (!requested.length || condition.requestDomains)
      return {skipped: "request host with an open ending", popup};
    condition.requestDomains = requested;
  }
  if (unrequested.length)
    condition.excludedRequestDomains = unrequested;
  if (typeof options.get("method") === "string") {
    const methods = options.get("method").split("|");
    condition.requestMethods = methods.filter(name => !name.startsWith("~"));
    if (condition.requestMethods.length !== methods.length)
      return {skipped: "all methods but one", popup};
  }
  if (options.has("match-case"))
    condition.isUrlFilterCaseSensitive = true;
  if (initiators.length)
    condition.initiatorDomains = initiators;
  if (domains.exclude.length)
    condition.excludedInitiatorDomains = written(domains.exclude);
  if (options.has("third-party") || options.has("~third-party"))
    condition.domainType = options.has("third-party") ? "thirdParty" : "firstParty";
  if (answer)
    condition.responseHeaders = [answer];

  const priority = options.has("important") ? PRIORITY.important : exception ? PRIORITY.allow : PRIORITY.block;
  /* It lifts one policy, so it says nothing of the page as a whole, whatever kinds it names. */
  if (exception && options.has("csp"))
    return {skipped: "exception to a content policy", popup};
  if (exception && types.include.includes("main_frame")) {
    condition.resourceTypes = ["main_frame", "sub_frame"];
    return {rules: [{priority, action: {type: "allowAllRequests"}, condition}], popup};
  }
  if (options.has("csp")) {
    if (typeof options.get("csp") !== "string")
      return {skipped: "exception to a content policy", popup};
    condition.resourceTypes = ["main_frame", "sub_frame"];
    const header = {header: "content-security-policy", operation: "append", value: options.get("csp")};
    return {rules: [{priority, action: {type: "modifyHeaders", responseHeaders: [header]}, condition}], popup};
  }
  if (options.has("all"))
    condition.resourceTypes = Object.values(TYPES);
  else if (types.include.length)
    condition.resourceTypes = types.include;
  else if (types.exclude.length)
    condition.excludedResourceTypes = ["main_frame", ...types.exclude];
  if (options.has("removeparam")) {
    const name = options.get("removeparam");
    if (exception || typeof name !== "string" || !/^[\w.-]+$/.test(name))
      return {skipped: "parameters named by an expression, or an exception to one", popup};
    condition.resourceTypes = types.include.length ? types.include : ["main_frame", "sub_frame", "xmlhttprequest"];
    /* Only an address that has the parameter, and of two rules on one step a block goes first. */
    if (!condition.regexFilter)
      condition.urlFilter = `${condition.urlFilter ? `${condition.urlFilter}*` : ""}^${name}=`;
    const redirect = {transform: {queryTransform: {removeParams: [name]}}};
    return {rules: [{priority: PRIORITY.block, action: {type: "redirect", redirect}, condition}], popup};
  }
  if (options.has("redirect") || options.has("redirect-rule")) {
    const name = options.get("redirect") ?? options.get("redirect-rule");
    const file = STAND_IN.get(String(name).replace(/:-?\d+$/, ""));
    if (exception && (file || name === true))
      return {spared: {condition, file}, popup};
    if (!file)
      return {skipped: "stand-in that is not carried", popup};
    if (options.has("redirect-rule") && !blockedAnyway(condition, blocked))
      return {skipped: "stand-in for what may not be blocked", popup};
    const redirect = {extensionPath: `/stand-ins/${file}`};
    return {rules: [{priority: Math.max(priority, PRIORITY.redirect), action: {type: "redirect", redirect}, condition}], popup};
  }
  if (options.has("rewrite") && !exception) {
    const file = STAND_IN.get(String(options.get("rewrite")).replace(/^abp-resource:/, ""));
    if (!file)
      return {skipped: "stand-in that is not carried", popup};
    return {rules: [{priority, action: {type: "redirect", redirect: {extensionPath: `/stand-ins/${file}`}}, condition}], popup};
  }
  return {rules: [{priority, action: {type: exception ? "allow" : "block"}, condition}], popup};
}

/* Whether every request that the condition `inner` takes is one that `outer` takes, as far as their addresses say. */
function requestsWithin(inner, outer) {
  if (outer.requestDomains) {
    const names = new Set(outer.requestDomains), host = /^\|\|([a-z0-9.-]+)/.exec(inner.urlFilter || "")?.[1];
    return inner.requestDomains ? inner.requestDomains.every(name => covers(names, name)) : Boolean(host) && covers(names, host);
  }
  if (!outer.urlFilter || outer.urlFilter === inner.urlFilter)
    return Boolean(outer.urlFilter);
  /* Both begin at a part of a host name: what `outer` asks for has to be found in the text that `inner` begins with. */
  const asked = /^\|\|([^|^]+)$/.exec(outer.urlFilter), given = /^\|\|([^*|^]+)/.exec(inner.urlFilter || "");
  return Boolean(asked && given) && new RegExp(`^(?:[a-z0-9.-]*\\.)?${asked[1].split("*").map(part => part.replace(/[.+?${}()[\]\\/]/g, "\\$&")).join(".*")}`).test(given[1]);
}

/* The condition for what both take, where `inner` is the narrower in its addresses and `outer` says nothing unusual, or null. */
function narrowed(inner, outer) {
  const plain = ["urlFilter", "requestDomains", "resourceTypes", "initiatorDomains", "excludedInitiatorDomains", "domainType"];
  if (!Object.keys(outer).every(name => plain.includes(name)) || (outer.domainType && inner.domainType && outer.domainType !== inner.domainType))
    return null;
  const {excludedResourceTypes, ...condition} = inner;
  if (outer.domainType)
    condition.domainType = outer.domainType;
  const types = inner.resourceTypes || outer.resourceTypes;
  if (types)
    condition.resourceTypes = types.filter(type => (outer.resourceTypes || types).includes(type) && !excludedResourceTypes?.includes(type));
  else if (excludedResourceTypes)
    condition.excludedResourceTypes = excludedResourceTypes;
  if (outer.initiatorDomains && inner.initiatorDomains) {
    const mine = new Set(inner.initiatorDomains), theirs = new Set(outer.initiatorDomains);
    condition.initiatorDomains = [...outer.initiatorDomains.filter(name => covers(mine, name)),
      ...inner.initiatorDomains.filter(name => !theirs.has(name) && covers(theirs, name))];
  } else if (outer.initiatorDomains) {
    condition.initiatorDomains = outer.initiatorDomains;
  }
  if (outer.excludedInitiatorDomains)
    condition.excludedInitiatorDomains = [...new Set([...inner.excludedInitiatorDomains || [], ...outer.excludedInitiatorDomains])];
  return condition.resourceTypes?.length === 0 || condition.initiatorDomains?.length === 0 ? null : condition;
}

/*
 * An exception to a stand-in leaves the request blocked. `spared` is what convertNetwork gave for it,
 * `rules` are all rules with a stand-in. Where both apply, a block of the stand-in's own priority
 * goes first: of two rules on one step a browser takes the block. A stand-in marked important stays.
 */
export function sparedRules({condition, file}, rules) {
  const made = rules.filter(rule => rule.priority === PRIORITY.redirect && (!file || rule.action.redirect.extensionPath === `/stand-ins/${file}`))
    .map(rule => requestsWithin(rule.condition, condition) ? narrowed(rule.condition, condition) :
      requestsWithin(condition, rule.condition) ? narrowed(condition, rule.condition) : null).filter(Boolean);
  return [...new Set(made.map(both => JSON.stringify(both)))].map(both => ({priority: PRIORITY.redirect, action: {type: "block"}, condition: JSON.parse(both)}));
}

const sorted = names => [...new Set(names)].sort();

/*
 * Many hosts have the same path blocked, such as /stats/. From this many on they share one rule, with the
 * hosts beside an expression that takes the path in the same place and nowhere else. Browsers take few
 * expressions, so smaller groups stay as they are.
 */
const SHARED_PATHS = 12, HOST_AND_PATH = /^\|\|([a-z0-9.-]+\.[a-z][a-z0-9-]*)(\/[^*^|]{2,})$/;

function joinPaths(rules) {
  const groups = new Map(), rest = [];
  for (const rule of rules) {
    const {urlFilter = "", ...others} = rule.condition, [, host, path] = HOST_AND_PATH.exec(urlFilter) || [];
    if (!host || rule.action.type !== "block" || others.requestDomains) {
      rest.push(rule);
      continue;
    }
    const key = JSON.stringify([path, rule.priority, Object.entries(others).sort()]);
    if (!groups.has(key))
      groups.set(key, {path, others, members: []});
    groups.get(key).members.push({host, rule});
  }
  return [...rest, ...[...groups.values()].flatMap(({path, others, members}) => members.length < SHARED_PATHS ? members.map(({rule}) => rule) : [{
    ...members[0].rule,
    condition: {...others, regexFilter: `^\\w+://[^/:]+${path.replace(/[.+?${}()[\]\\]/g, "\\$&")}`, requestDomains: sorted(members.map(({host}) => host))}
  }])];
}

/*
 * One rule can carry any number of host names, so rules that differ only in their request host,
 * or only in the page they apply to, become one. This is what keeps the lists inside the
 * number of rules a browser guarantees to an extension.
 */
export function mergeRules(rules) {
  const merge = (input, field) => {
    const groups = new Map(), rest = [];
    for (const rule of input) {
      if (!rule.condition[field]) {
        rest.push(rule);
        continue;
      }
      const {[field]: names, ...others} = rule.condition;
      const key = JSON.stringify([rule.priority, rule.action, Object.entries(others).sort()]);
      if (!groups.has(key))
        groups.set(key, {...rule, condition: {...others, [field]: []}});
      groups.get(key).condition[field].push(...names);
    }
    const joined = [...groups.values()];
    for (const rule of joined)
      rule.condition[field] = sorted(rule.condition[field]);
    return [...joined, ...rest];
  };
  return merge(merge(joinPaths(rules), "requestDomains"), "initiatorDomains");
}

/*
 * What a page can ask for without being told where the answer came from. fetch() and a style sheet tell it (`url` of the one, `href`
 * of the other); of the kinds that are not named here it is not known.
 */
const SILENT_KINDS = ["script", "image", "media", "sub_frame"];
const left = ({excludedResourceTypes = ["main_frame"]}) => excludedResourceTypes;
export const tellsAddress = condition => !condition.resourceTypes?.every(type => SILENT_KINDS.includes(type));

const isStandIn = ({action}) => Boolean(action.redirect?.extensionPath);

/* Gives what may tell a page the address of a stand-in a rule of its own, so that Firefox can change it. */
export function apart(rules) {
  return rules.flatMap(rule => {
    if (!isStandIn(rule))
      return [rule];
    const {resourceTypes: taken, ...others} = rule.condition;
    delete others.excludedResourceTypes;
    const kept = SILENT_KINDS.filter(type => taken ? taken.includes(type) : !left(rule.condition).includes(type)), rest = taken?.filter(type => !SILENT_KINDS.includes(type));
    return [
      ...kept.length ? [{...rule, condition: {...others, resourceTypes: kept}}] : [],
      ...rest?.length === 0 ? [] : [{...rule, condition: {...others, ...rest ? {resourceTypes: rest} : {excludedResourceTypes: [...new Set([...left(rule.condition), ...SILENT_KINDS])]}}}]
    ];
  });
}

/* Takes out what would open a site as a whole whose name is among `names`: a list may not lift what the list of dangerous sites closes. */
export function notOpened(rules, names) {
  return rules.flatMap(rule => {
    const {requestDomains, urlFilter = ""} = rule.condition, host = /^\|\|([a-z0-9.-]+)/.exec(urlFilter)?.[1];
    if (rule.action.type !== "allowAllRequests")
      return [rule];
    /* One that does not say which site it opens would open those too. */
    if (!requestDomains)
      return host && !covers(names, host) ? [rule] : [];
    const rest = requestDomains?.filter(name => !covers(names, name));
    return rest?.length ? [{...rule, condition: {...rule.condition, requestDomains: rest}}] : [];
  });
}

/* An address longer than this is held against no expression in Firefox. */
export const MAX_ADDRESS = 2000;

/*
 * Firefox runs an expression with an engine that goes back and tries again, outside of the page: a very long address could
 * keep the whole browser busy.
 */
function bounded(source) {
  const short = `^(?![^]{${MAX_ADDRESS + 1}})`;
  return source.startsWith("^") && !source.includes("|") ? short + source.slice(1) : `${short}[^]*?(?:${source})`;
}

/* The ad scripts that sites ask for with fetch() to find a blocker. What Firefox answers there is in src/lib/answers.js. */
export const TESTED = ["googlesyndication.com/pagead/js/adsbygoogle.js", "googlesyndication.com/pagead/show_ads.js", "doubleclick.net/tag/js/gpt.js"];

/*
 * In Firefox the address of a stand-in has a number that is another one in every installation and never changes, by which every
 * site could know a person again. So what may tell a page that address is blocked there, on the step of every
 * other block, so that the answers of src/lib/answers.js go first.
 */
export function forMozilla(rule) {
  const {regexFilter} = rule.condition, telling = isStandIn(rule) && tellsAddress(rule.condition);
  return {
    ...rule, ...telling ? {action: {type: "block"}, priority: rule.priority === PRIORITY.redirect ? PRIORITY.block : rule.priority} : {},
    ...regexFilter ? {condition: {...rule.condition, regexFilter: bounded(regexFilter)}} : {}
  };
}

/* What two filters have in common that mean the same, whatever the order of their options and the case of their letters. */
function sameness(filter) {
  const options = [...plainOptions(filter.options)].filter(([name]) => name !== "badfilter").map(([name, value]) =>
    [name, typeof value === "string" ? value.split("|").sort().join("|") : ""]).sort();
  const exact = filter.regex || filter.options.has("match-case");
  return JSON.stringify([filter.exception, exact ? filter.pattern : filter.pattern.toLowerCase(), options]);
}

/* Takes out the filters that another one, with the option badfilter, calls a mistake. */
export function withoutMistakes(lists) {
  const isMistake = filter => filter.kind === "network" && filter.options.has("badfilter");
  const mistakes = new Set(lists.flat().filter(isMistake).map(sameness));
  return lists.map(filters => filters.filter(filter => filter.kind !== "network" || (!isMistake(filter) && !mistakes.has(sameness(filter)))));
}

/* The host names that filters block as a whole, at least for other sites. */
export function blockedHosts(filters) {
  const always = filter => [...plainOptions(filter.options).keys()].every(name => name === "third-party");
  return new Set(filters.filter(filter => filter.kind === "network" && !filter.exception && always(filter)).map(filter => hostOf(filter.pattern)).filter(Boolean));
}

/*
 * `parts` rules that block the names, whatever is asked of them, pages included. A name goes by its
 * own sum to a rule. Names below another one of the list are left out.
 */
export function domainRules(names, parts) {
  const made = Array.from({length: parts}, () => []);
  for (const name of [...names].sort()) {
    const labels = name.split(".");
    if (!labels.some((_, at) => at && names.has(labels.slice(at).join("."))))
      made[[...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % parts].push(name);
  }
  return made.map(requestDomains => ({
    priority: PRIORITY.names, action: {type: "block"}, condition: {requestDomains, excludedResourceTypes: ["csp_report"]}
  }));
}
