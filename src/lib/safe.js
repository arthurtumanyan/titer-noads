/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * What rules, selectors and styles from outside may do and what form they have, whether a signed release or a person's own
 * filters bring them. All of it is looked through before any of it is used, and one fault refuses the whole.
 */
import {isSelector, isStyle} from "./css.js";

export const MAX_FILE = 16 << 20;
const MAX_RELEASE = 40 << 20;
/* Rules above these are the plugin's own (src/lib/settings.js), and nothing from outside may lift them. */
const MAX_PRIORITY = 98;
const MAX_RULES = 5000, MAX_NAMES = 1000000, MAX_SELECTORS = 300000, MAX_KEYS = 300000, MAX_PAGES = 50000, MAX_POPUPS = 100000;
const MAX_TEXT = 4000, MAX_CSS = 50000, MAX_STEPS = 40, MAX_DEPTH = 6, MAX_LISTS = 100;

const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value, most = MAX_TEXT) => typeof value === "string" && value.length <= most;
const isCount = (value, most = Number.MAX_SAFE_INTEGER) => Number.isInteger(value) && value >= 0 && value <= most;
const isList = (value, most, test) => Array.isArray(value) && value.length <= most && value.every(test);
const hasOnly = (value, names) => isObject(value) && Object.keys(value).every(name => names.includes(name));

function must(holds, message) {
  if (!holds)
    throw new Error(message);
}

/* --- rules ---------------------------------------------------------------------------------- */

const TYPES = ["main_frame", "sub_frame", "stylesheet", "script", "image", "font", "object", "xmlhttprequest", "ping", "csp_report", "media", "websocket", "webtransport", "webbundle",
  "other", "beacon", "imageset", "object_subrequest", "speculative", "web_manifest", "xml_dtd", "xslt", "json"];
const METHODS = ["connect", "delete", "get", "head", "options", "patch", "post", "put", "other"];
const isHost = value => typeof value === "string" && value.length <= 253 && /^(?:[a-z0-9_.-]+|\[[\da-f:.]+\])$/.test(value);
const hosts = value => isList(value, MAX_NAMES, isHost) && value.length > 0;
const types = value => isList(value, TYPES.length, type => TYPES.includes(type)) && value.length > 0;
const methods = value => isList(value, METHODS.length, method => METHODS.includes(method)) && value.length > 0;
const texts = value => isList(value, 100, text => isText(text));
/*
 * The browsers judge an expression in a rule themselves (fits() in src/lib/apply.js). Chrome runs it in a way that takes no long
 * time; for Firefox forMozilla() in src/lib/network.js bounds it, and tests/slow.mjs measures those of the lists.
 */
const CONDITIONS = {
  urlFilter: value => isText(value) && value !== "", regexFilter: value => isText(value) && value !== "", isUrlFilterCaseSensitive: value => typeof value === "boolean",
  requestDomains: hosts, excludedRequestDomains: hosts, initiatorDomains: hosts, excludedInitiatorDomains: hosts, resourceTypes: types, excludedResourceTypes: types,
  requestMethods: methods, excludedRequestMethods: methods, domainType: value => ["firstParty", "thirdParty"].includes(value),
  responseHeaders: value => isList(value, 20, part => hasOnly(part, ["header", "values", "excludedValues"]) && isText(part.header, 200) && [part.values, part.excludedValues].every(list => list === undefined || texts(list))) && value.length > 0
};
const isCondition = value => isObject(value) && Object.keys(value).every(name => Object.hasOwn(CONDITIONS, name) && CONDITIONS[name](value[name]));

const only = (action, ...names) => hasOnly(action, ["type", ...names]);
const ACTIONS = {
  block: action => only(action),
  allow: action => only(action),
  allowAllRequests: action => only(action),
  redirect: action => only(action, "redirect") && Object.keys(action.redirect || {}).length === 1 && (/^\/stand-ins\/[\w-][\w.-]*$/.test(action.redirect.extensionPath) ||
    /^\{"queryTransform":\{"removeParams":\[[^{}]*\]\}\}$/.test(JSON.stringify(action.redirect.transform)) && texts(action.redirect.transform.queryTransform.removeParams)),
  modifyHeaders: action => only(action, "responseHeaders") && isList(action.responseHeaders, 20,
    change => hasOnly(change, ["header", "operation", "value"]) && change.header === "content-security-policy" && change.operation === "append" && isText(change.value) && !/report-/i.test(change.value))
};

/*
 * A rule may block and allow, answer with a stand-in of the plugin and shorten an address. It may not send
 * a request elsewhere or loosen a page's protection, whoever signed it.
 */
export const isSafeRule = rule => isObject(rule?.action) && Object.hasOwn(ACTIONS, rule.action.type) && ACTIONS[rule.action.type](rule.action);

const isRule = rule => hasOnly(rule, ["id", "priority", "action", "condition"]) && (rule.priority === undefined || rule.priority > 0 && isCount(rule.priority, MAX_PRIORITY)) && isCondition(rule.condition);

/* One that names neither an address nor a site would be for every request there is. */
const isLimited = ({condition}) => ["urlFilter", "regexFilter", "requestDomains", "initiatorDomains", "responseHeaders", "excludedRequestDomains", "excludedInitiatorDomains", "resourceTypes", "domainType"]
  .some(name => condition[name] !== undefined);

/* One that allows says of what: nothing from outside may switch the blocking off everywhere. These two addresses have nothing in common. */
const ANY = ["http://qzv.kx/", "https://jwy.bg/"];
const textOf = filter => filter.split("*").map(part => part.replace(/[.+?${}()[\]\\/]/g, "\\$&").replace(/^\|\|/, "^https?://(?:[^/]*\\.)?").replace(/^\|/, "^").replace(/\|$/, "$").replace(/(?!^)\^/g, "[^\\w.%-]").replace(/^\^(?!http)/, "[^\\w.%-]")).join(".*");
function takesAny(source) {
  try {
    const pattern = new RegExp(source, "i");
    return ANY.some(address => pattern.test(address));
  } catch {
    return true;
  }
}

const isNarrow = ({action, condition: {requestDomains, initiatorDomains, urlFilter, regexFilter}}) => !action.type.startsWith("allow") || Boolean(requestDomains || initiatorDomains) ||
  (urlFilter !== undefined || regexFilter !== undefined) && !takesAny(regexFilter ?? textOf(urlFilter));

/* What the tools leave out of a build or a release, which a plugin would refuse as a whole for it. */
export const isSoundRule = rule => isSafeRule(rule) && isRule(rule) && isLimited(rule) && isNarrow(rule);

function checkRules(rules, most, isSound = isSoundRule) {
  must(Array.isArray(rules) && rules.length <= most, "a rule list is none, or too long");
  must(rules.every(isSafeRule), "a rule does more than block, allow or restrict");
  must(rules.every(isSound), "a rule has a form that is not known");
}

/* --- what hides elements -------------------------------------------------------------------- */

/*
 * An expression that a page's text is held against: written as /expression/flags. One that repeats a group of which the same
 * text can be read in more than one way, because something in it is repeated, may be missing or is a choice, can take longer
 * than a page lives.
 */
function isQuick(source) {
  const bare = source.replace(/\\./g, "_").replace(/\[[^\]]*\]/g, "_").replace(/\(\?(?:[:=!]|<[=!]|<\w+>)/g, "("), open = [{}];
  for (let at = 0; at < bare.length; at++) {
    const more = /^(?:[+*?]|\{\d+,?\d*\})/.exec(bare.slice(at + 1))?.[0] || "", repeated = more !== "" && more !== "?";
    if (bare[at] === "(") {
      open.push({});
    } else if (bare[at] === "|") {
      open.at(-1).many = true;
    } else {
      const many = bare[at] === ")" && open.length > 1 && open.pop().many;
      if (many && repeated)
        return false;
      if (many || /^(?:[+*?]|\{\d+,)/.test(more))
        open.at(-1).many = true;
    }
    at += more.length;
    if (more && bare[at + 1] === "?")
      at++;
  }
  return true;
}

export function isExpression(source, flags = "") {
  try {
    new RegExp(source, flags);
  } catch {
    return false;
  }
  return source.length <= MAX_TEXT && isQuick(source);
}

function isTest(text) {
  const found = isText(text) && /^\/(.+)\/([dgimsuvy]*)$/.exec(text);
  return found ? isExpression(found[1], found[2].replace(/[gy]/g, "")) : isText(text);
}

/*
 * What may be taken off an element: what the lists take off to stop ads and give a page back to its reader. Never what a page
 * protects itself or its reader with, such as the sandbox of a frame.
 */
const ATTRIBUTES = new Set(["style", "disabled", "hidden", "inert", "href", "src", "srcset", "srcdoc", "poster", "target", "ping", "download", "title", "alt", "width", "height", "class", "id", "name",
  "open", "tabindex", "unselectable", "contenteditable", "draggable", "oncontextmenu", "autoplay", "muted", "loop", "preload", "controls", "bgcolor", "background", "role", "required", "readonly", "maxlength"]);
const PROTECTING = ["sandbox", "integrity", "nonce", "csp", "rel", "referrerpolicy", "crossorigin", "allow", "credentialless", "type", "http-equiv", "content", "action", "formaction", "method", "autocomplete"];

export function isRemovable(names) {
  if (!isText(names, 500))
    return false;
  const found = /^\/(.+)\/([dgimsuvy]*)$/.exec(names);
  if (found)
    return isTest(names) && !PROTECTING.some(name => new RegExp(found[1], found[2].replace(/[gy]/g, "")).test(name));
  /* Names with a hyphen are those of single sites, but for one. */
  return names.split("|").every(name => !PROTECTING.includes(name) && (ATTRIBUTES.has(name) || /^on\w+$|^\w[\w:.]*-[\w:.-]*$/.test(name)));
}

const isCss = value => isText(value, MAX_CSS) && isSelector(value);
/* A walk to a next element starts with > + or ~; for the rest it is a selector. */
const STEPS = {
  css: isCss, also: isCss, from: isCss, text: isTest, path: isTest, xpath: value => isText(value) && value !== "",
  upward: value => Number.isInteger(value) ? value > 0 && value <= 256 : isCss(value) && value !== "",
  looks: value => hasOnly(value, ["of", "property", "value"]) && isText(value.of, 20) && isText(value.property, 100) && isTest(value.value),
  attribute: value => hasOnly(value, ["key", "value"]) && isTest(value.key) && isTest(value.value),
  longer: value => isCount(value, 1e6),
  has: (value, depth) => isSteps(value, depth + 1), not: (value, depth) => isSteps(value, depth + 1)
};

function isSteps(steps, depth) {
  return depth <= MAX_DEPTH && isList(steps, MAX_STEPS, step => {
    const [name, ...more] = isObject(step) ? Object.keys(step) : [];
    return name !== undefined && !more.length && Object.hasOwn(STEPS, name) && STEPS[name](step[name], depth);
  }) && steps.length > 0;
}

const DEEDS = {remove: value => value === true, style: value => isText(value) && isStyle(value), attribute: isRemovable, className: value => isTest(value)};

export function isSoundEntry(entry) {
  if (typeof entry === "string")
    return isCss(entry);
  const {steps, ...deeds} = isObject(entry) ? entry : {}, names = Object.keys(deeds);
  return isSteps(steps, 1) && names.length <= 1 && names.every(name => Object.hasOwn(DEEDS, name) && DEEDS[name](deeds[name]));
}

const isPage = page => hasOnly(page, ["pattern", "all"]) && isText(page.pattern) && page.pattern !== "" && typeof page.all === "boolean";

function checkTable(table) {
  must(isObject(table) && isList(table.selectors, MAX_SELECTORS, isSoundEntry), "a selector or style holds more than itself");
  const ids = value => isList(value, MAX_SELECTORS, id => isCount(id, table.selectors.length - 1));
  const byName = value => isObject(value) && Object.keys(value).length <= MAX_KEYS && Object.entries(value).every(([name, list]) => name.length <= MAX_TEXT && ids(list));
  must(ids(table.broad) && [table.generic, table.hosts, table.lifted].every(byName) && (table.never === undefined || ids(table.never)), "a selector is named that is not there");
  must(isList(table.pages, MAX_PAGES, isPage), "a page exception has a form that is not known");
  must(table.names === undefined || hasOnly(table.names, ["hashes", "bits"]) && table.names.hashes > 0 && isCount(table.names.hashes, 32) &&
    isText(table.names.bits, MAX_FILE) && /^(?:[A-Za-z0-9+/]{4})+(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$|^[A-Za-z0-9+/]{2}==$|^[A-Za-z0-9+/]{3}=$/.test(table.names.bits), "a filter of names has a form that is not known");
}

/* --- YouTube -------------------------------------------------------------------------------- */

const isName = value => typeof value === "string" && /^[\w-]{1,100}$/.test(value) && !["__proto__", "constructor", "prototype"].includes(value);
const isPath = value => isList(value, 12, isName) && value.length > 0;
const isNames = value => isList(value, 500, isName) && value.length > 0;
const isPattern = value => isText(value) && value !== "" && isExpression(value);
/* The members of a request that say how the player plays. What is played, and who asks for it, is none of them. */
const mayChange = ([first, second]) => first === "params" || first === "playbackContext" || first === "context" && second === "client";
const SHAPE = {
  members: isNames, announcements: isNames, holders: isNames, clients: isNames, requires: isNames, ad_classes: isNames,
  flags: value => isList(value, 100, isPath) && value.length > 0,
  answers: isPattern, player_requests: isPattern,
  /* A change of a request: the way to a member, then what it is set to. */
  variants: value => isList(value, 20, change => isList(change, 20, path => Array.isArray(path) && isPath(path.slice(0, -1)) && mayChange(path) &&
    (isText(path.at(-1), 200) || typeof path.at(-1) === "boolean" || Number.isFinite(path.at(-1))))),
  silent: isPath, player: value => isText(value, 100) && /^#[\w-]*player[\w-]*$/.test(value),
  /* These are clicked. */
  skip_buttons: value => isText(value) && value.split(",").every(name => /^\.ytp-[\w-]*skip[\w-]*$/.test(name.trim())), warnings: isCss, warning_holders: isCss
};

/* A description may leave members out, which stay as packaged; one that this version does not know is never used. */
export function checkShape(shape) {
  must(isObject(shape) && Object.keys(shape).every(name => name !== "__proto__" && (!Object.hasOwn(SHAPE, name) || SHAPE[name](shape[name]))), "the description of YouTube's answers has a form that is not known");
}

/* --- a whole release ------------------------------------------------------------------------ */

const isDate = value => value === undefined || value === null || value === "" || typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value);
const isTold = set => isObject(set) && isText(set.id, 100) && isCount(set.filters) && isList(set.lists, MAX_LISTS, list => isObject(list) && isText(list.title, 200) && isDate(list.date)) && set.lists.length > 0;

const AHEAD_MS = 7 * 86400000;
export const timeOf = version => Date.parse(version.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, "$1-$2-$3T$4:$5:$6Z"));

export function checkManifest(manifest, files) {
  must(isObject(manifest) && manifest.format === 1, "not a manifest of a form that is known");
  must(typeof manifest.version === "string" && /^\d{8}T\d{6}Z$/.test(manifest.version), "not a version");
  /* One far ahead would keep all that follow it out. A clock may be wrong by some days. */
  must(timeOf(manifest.version) < Date.now() + AHEAD_MS, "the version is no time, or one that is still to come");
  let sum = 0;
  for (const name of files.map(file => `browser/${file}.json`)) {
    const stated = isObject(manifest.files) && Object.hasOwn(manifest.files, name) && manifest.files[name];
    must(stated, `${name}: not in the manifest`);
    must(isCount(stated.bytes, MAX_FILE) && stated.bytes > 0 && /^[0-9a-f]{64}$/.test(stated.sha256), `${name}: size or SHA-256 has a form that is not known`);
    sum += stated.bytes;
  }
  must(sum <= MAX_RELEASE, "the release is too large");
  return manifest;
}

export function checkContents({rules, cosmetic, popups, youtube, lists}) {
  must(isObject(rules) && isText(rules.base, 100) && isObject(rules.lists) && Object.keys(rules.lists).length <= MAX_LISTS, "the rules have a form that is not known");
  let added = 0, names = 0;
  for (const list of Object.values(rules.lists)) {
    must(isObject(list) && isList(list.disable, MAX_RULES, id => isCount(id) && id > 0), "a list of rules to switch off has a form that is not known");
    checkRules(list.add, MAX_RULES);
    const {lift} = list, all = lift ? [...list.add, lift.rule] : list.add;
    if (lift !== undefined) {
      must(hasOnly(lift, ["rule", "still"]) && isObject(lift.still) && Object.keys(lift.still).length <= MAX_LISTS && Object.values(lift.still).every(hosts), "what left a list has a form that is not known");
      checkRules([lift.rule], 1);
      must(lift.rule.action.type === "allow" && lift.rule.condition.requestDomains, "what left a list has no names");
      names += Object.values(lift.still).reduce((sum, left) => sum + left.length, 0);
    }
    added += all.length;
    names += all.reduce((sum, {condition}) => sum + Object.values(condition).reduce((most, value) => most + (Array.isArray(value) ? value.length : 0), 0), 0);
  }
  must(added <= MAX_RULES && names <= MAX_NAMES, "the release has more rules than a browser takes");
  must(isObject(cosmetic) && isObject(cosmetic.groups) && Object.keys(cosmetic.groups).length <= MAX_LISTS, "the selectors have a form that is not known");
  [cosmetic, ...Object.values(cosmetic.groups)].forEach(checkTable);
  must(isList(popups, MAX_POPUPS, isHost), "a site that opens tabs has no name");
  checkShape(youtube);
  must(isObject(lists) && isList(lists.rulesets, MAX_LISTS, isTold), "what is said of the lists has a form that is not known");
}

/* What a person wrote, as src/lib/own.js converted it. */
export function checkOwn(own, most) {
  must(isObject(own) && isText(own.text, 1 << 20), "the filters are none, or too long");
  /* A person may let through as much as they like. */
  checkRules(own.rules, most, rule => isRule(rule) && isLimited(rule));
  checkTable(own.table);
}
