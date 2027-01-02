/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The background worker. It keeps no state of its own between runs: a browser stops it when idle
 * and starts it again for the next message.
 */
import {startAnswering} from "./lib/answers.js";
import {commit, protection, recover, settle} from "./lib/apply.js";
import {Cosmetic, sheet} from "./lib/cosmetic.js";
import {beginPage, consentChanged, countBlocked, endPage, noteTab, readCounts, report} from "./lib/counts.js";
import {isSelector} from "./lib/css.js";
import {closedBy, forgetRefused, keepRefused, openAnyway, readRefused, STEPS_OUT} from "./lib/danger.js";
import {speak, told} from "./lib/language.js";
import {covers, hostOfUrl, nameAndParents, siteOf} from "./lib/names.js";
import {browserConsent, planGoodbye, sharing, welcome} from "./lib/pages.js";
import {checkOwn} from "./lib/safe.js";
import {changed, MAX_HIDDEN, MAX_OWN, MAX_SELECTOR, MAX_SITES, readOwn, readSettings, writeLanguage, writeSettings, writeShare} from "./lib/settings.js";
import {tablesFor} from "./lib/stored.js";
import {blockedOn, pageArrived, siteOfTab} from "./lib/tabs.js";
import {checkForUpdate, listState, planUpdates, UPDATE_ALARM} from "./lib/update.js";

const POPUP_WATCH_MS = 5000, RECOVER_MS = 3000;

let tablesReady = null;
const opened = new Map();

async function loadTables() {
  const {lists} = await readSettings(), {cosmetic, popups} = await tablesFor(Object.keys(lists).filter(list => lists[list]));
  return {cosmetic: new Cosmetic(cosmetic), popups: new Set(popups)};
}

function tables() {
  tablesReady ??= loadTables().catch(error => {
    tablesReady = null;
    throw error;
  });
  return tablesReady;
}

/* Where blocking is off, for what has to be known at once; nothing until it was read. */
let known;

async function learn() {
  const {off, paused} = await readSettings();
  known = {off: new Set(off), paused};
  return known;
}

/* What changes the browser's rules and scripts goes one after the other. `job` returns false where the tables stay as they are. */
let last = Promise.resolve(), busy = 0;

function inTurn(job) {
  const done = last.then(async () => {
    busy++;
    let result;
    try {
      result = await job();
      return result;
    } finally {
      busy--;
      if (result !== false)
        tablesReady = null;
      await learn().catch(() => null);
    }
  });
  last = done.catch(() => null);
  return done;
}

/* A worker that was stopped within a change left the browser between two states. This goes before all else. */
const recovered = inTurn(recover).catch(() => null);

let updating = null;

/* The server is asked outside of the turn, so that no switch waits for it. */
function update() {
  updating ??= checkForUpdate(inTurn).finally(() => {
    updating = null;
  });
  return updating;
}

function tellFull(full, loaded = false) {
  if (full.length) {
    const names = full.join(", ");
    throw told(`${loaded ? "The settings were loaded, but not all lists were switched on. " : ""}The browser has no room for this list (${names}). Switch off one that you do not need.`, ...loaded ? [["loaded_partly"]] : [], ["no_room", names]);
  }
}

function insert(css, sender) {
  if (!css)
    return undefined;
  /* A page loaded ahead of time shares its frame number with the one on show, not its document. */
  const place = sender.documentId ? {documentIds: [sender.documentId]} : {frameIds: [sender.frameId]};
  return chrome.scripting.insertCSS({css, origin: "USER", target: {tabId: sender.tab.id, ...place}});
}

async function siteOff(host) {
  const {off, paused} = await readSettings();
  return paused || covers(new Set(off), host);
}

/* Switches blocking on a site over, for the menu and the keyboard. */
const switchSite = url => inTurn(async () => {
  const settings = await readSettings(), host = hostOfUrl(url), names = nameAndParents(host);
  if (!/^https?:/.test(url) || !host || settings.paused)
    return false;
  const others = settings.off.filter(name => !names.includes(name));
  if (others.length === settings.off.length && !siteOf(url))
    throw told("many different sites end in this address, and all of them would be switched", ["many_sites"]);
  await commit({settings: changed(settings, {off: others.length < settings.off.length ? others : [...others, siteOf(url)]})});
  return true;
});

/* The tool for hiding something, and before it its words: a script in a page cannot read the plugin's files. */
async function pick(tabId) {
  const {t} = await speak(), words = Object.fromEntries(["choose", "wider", "hide", "cancel", "sure", "page", "gone", "cannot"].map(key => [key, t(`pick_${key}`)]));
  await chrome.scripting.executeScript({target: {tabId}, func: given => { globalThis.titerWords = given; }, args: [words]});
  await chrome.scripting.executeScript({target: {tabId}, files: ["picker.js"]});
  return null;
}

/* The entry of the browser's own menu, made anew for each language, one after the other. Phones have none. */
let menu = Promise.resolve();
const planMenu = () => menu = menu.then(makeMenu).catch(() => null);

async function makeMenu() {
  if (!chrome.contextMenus)
    return;
  const title = (await speak()).t("hide_here");
  await new Promise(done => chrome.contextMenus.removeAll(done));
  chrome.contextMenus.create({id: "hide", title, contexts: ["page", "image", "link", "frame", "video"], documentUrlPatterns: ["http://*/*", "https://*/*"]});
}

const pageMessages = {
  async page({url, host}, sender) {
    noteTab(sender.tab);
    if (!sender.frameId && (sender.documentLifecycle ?? "active") === "active")
      pageArrived(sender.tab.id, hostOfUrl(sender.url));
    /* A page loaded ahead of time is in the tab of the one on show, whose address the tab then has. */
    const ahead = sender.documentLifecycle === "prerender";
    if (await siteOff(hostOfUrl(sender.frameId && !ahead ? sender.tab.url : sender.url) || host))
      return {off: true};
    const {css, steps, generic, names} = (await tables()).cosmetic.forPage(url, host), {hidden} = await readSettings();
    const chosen = nameAndParents(host).flatMap(name => Object.hasOwn(hidden, name) ? hidden[name] : []);
    await insert(css + sheet(chosen), sender);
    return {steps, generic, names};
  },
  async names({names}, sender) {
    /* A page that is open since before blocking was switched off goes on asking. */
    if (await siteOff(hostOfUrl(sender.frameId ? sender.tab.url : sender.url) || hostOfUrl(sender.origin)))
      return;
    const host = hostOfUrl(sender.url) || hostOfUrl(sender.origin);
    await insert((await tables()).cosmetic.forTokens(names, host, sender.url), sender);
  },
  /* What a person chose to hide, from src/picker.js; the site is the browser's word, not the page's. */
  hide: ({selector}, sender) => inTurn(async () => {
    const host = siteOf(sender.tab.url);
    if (!host || sender.frameId || typeof selector !== "string" || !selector.trim() || selector.length > MAX_SELECTOR || !isSelector(selector))
      throw new Error("not a selector");
    const {hidden, ...settings} = await readSettings(), own = Object.hasOwn(hidden, host) ? hidden[host] : [];
    if (!own.length && Object.keys(hidden).length >= MAX_SITES)
      throw new Error("too many sites");
    await writeSettings({...settings, hidden: {...hidden, [host]: [...new Set([...own, selector])].slice(-MAX_HIDDEN)}});
    await insert(sheet([selector]), sender);
  })
};

const ownMessages = {
  unhide: ({site}) => inTurn(async () => {
    const settings = await readSettings();
    delete settings.hidden[site];
    await writeSettings(settings);
  }),
  pick: ({tabId}) => pick(tabId),
  switchSite: ({url}) => switchSite(url),
  blocked: ({tabId}) => blockedOn(tabId),
  /* What a page that explains is about. It opens nothing without a reference that was made for its tab. */
  refused: ({ref}, sender) => readRefused(ref, sender.tab?.id),
  openAnyway: ({ref}, sender) => inTurn(async () => {
    const refused = await readRefused(ref, sender.tab?.id);
    if (!refused)
      throw told("This page is too old to open the site. Enter its address again.", ["ref_old"]);
    await openAnyway(refused.url);
    return {url: refused.url};
  }),
  /* The filters as the settings page converted them; the same is asked of them as of a release. */
  own: ({own}) => inTurn(async () => {
    checkOwn(own, MAX_OWN);
    tellFull(await commit({own}, {own}));
  }),
  /* A settings file: its filters and switches are taken in together or not at all. */
  load: ({own, settings}) => inTurn(async () => {
    checkOwn(own, MAX_OWN);
    tellFull(await commit({own, settings: changed(await readSettings(), settings)}, {own}), true);
  }),
  /* What a page says of the settings is what the browser does, so a change that was cut off is put right first. */
  state: async () => {
    await Promise.race([recovered, new Promise(done => setTimeout(done, RECOVER_MS))]);
    return {
      settings: await readSettings(), own: (await readOwn())?.text || "", lists: await listState(), counts: await readCounts(), sharing: await sharing(), consent: await browserConsent(),
      protection: await protection(busy > 0), access: await chrome.permissions.contains(ALL_SITES).catch(() => true)
    };
  },
  repair: () => inTurn(settle),
  language: async ({language}) => {
    await inTurn(() => writeLanguage(language));
    await planMenu();
  },
  /* A no holds at once, whatever else is going on. */
  async share({share}) {
    const on = share === true, stopped = on || consentChanged();
    /* A no closes the page after a removal first of all, whatever becomes of the rest. */
    if (!on)
      await chrome.runtime.setUninstallURL("");
    const before = await sharing();
    await writeShare(on);
    /* Again, for a report that began while the answer was written. */
    if (!on || !before)
      await consentChanged();
    await Promise.all([stopped, planGoodbye()]);
    /* For a version up to 0.5.2, should one come back. */
    await inTurn(async () => writeSettings({...await readSettings(), share: on}));
  },
  change: ({settings}) => inTurn(async () => tellFull(await commit({settings: changed(await readSettings(), settings)}))),
  update
};

chrome.runtime.onMessage.addListener((message, sender, answer) => {
  /* A page's frame may ask about itself only; the settings answer to the plugin's own pages. */
  const own = sender.url?.startsWith(chrome.runtime.getURL(""));
  const handlers = own ? ownMessages : pageMessages;
  if (!Object.hasOwn(handlers, message?.type) || (!own && !sender.tab))
    return false;
  handlers[message.type](message, sender).then(answer, error => answer({error: String(error?.message || error), ...error?.kind ? {kind: error.kind} : {}, ...error?.told ? {told: error.told} : {}}));
  return true;
});

const ALL_SITES = {origins: ["http://*/*", "https://*/*"]};

const BOXES = ["sub_frame", "image", "object"];

/* The page of a tab itself, not one that the browser loads ahead of time, which may never be looked at. */
const isShown = ({type, tabId, frameId, documentLifecycle = "active"}) =>
  type === "main_frame" && tabId >= 0 && !frameId && documentLifecycle === "active";

/* On a page where blocking is off, and everywhere in a pause, it is another plugin or the browser that stops a request. */
function isOurs({off, paused}, {tabId, type, url, documentUrl, initiator, frameId}) {
  const page = type === "main_frame" ? hostOfUrl(url) : siteOfTab(tabId) || !frameId && hostOfUrl(documentUrl || initiator || "");
  return !paused && !(page && covers(off, page));
}

/* Counts what was blocked, and tells the page which of its boxes stays empty, so that it can close the gap. */
chrome.webRequest.onErrorOccurred.addListener(details => {
  if (!/BLOCKED_BY_CLIENT|NS_ERROR_ABORT/.test(details.error))
    return;
  if (known && !isOurs(known, details))
    return;
  countBlocked(details, known ? undefined : async () => isOurs(await learn(), details));
  if (isShown(details))
    explain(details).catch(() => null);
  if (details.tabId < 0 || !BOXES.includes(details.type))
    return;
  const frameId = details.type === "sub_frame" ? details.parentFrameId : details.frameId;
  chrome.tabs.sendMessage(details.tabId, {type: "blocked", url: details.url}, {frameId}).catch(() => null);
}, {urls: ["http://*/*", "https://*/*"]});

chrome.tabs.onCreated.addListener(tab => {
  noteTab(tab);
  if (tab.openerTabId === undefined || /^[a-z]+:(?:\/\/)?new-?tab/.test(tab.pendingUrl || tab.url || ""))
    return;
  opened.set(tab.id, tab.openerTabId);
  setTimeout(() => opened.delete(tab.id), POPUP_WATCH_MS);
  closeAdTab(tab.id, tab.pendingUrl || tab.url);
});

chrome.tabs.onUpdated.addListener((tabId, {url}) => {
  closeAdTab(tabId, url);
  if (url)
    pageArrived(tabId, hostOfUrl(url));
});
chrome.tabs.onRemoved.addListener(tabId => {
  endPage(tabId);
  forgetRefused(tabId).catch(() => null);
});

chrome.webRequest.onBeforeRequest.addListener(details => {
  if (isShown(details))
    beginPage(details);
}, {urls: ["http://*/*", "https://*/*"], types: ["main_frame"]});

startAnswering();

const PAGE_THAT_EXPLAINS = chrome.runtime.getURL("blocked.html");
const explanation = ref => `${PAGE_THAT_EXPLAINS}?${ref}`;

/* Chromium tries an http address with https first: what was refused then has another scheme than what the tab shows. */
const sameAddress = (one, other) => one?.replace(/^http:/, "https:") === other.replace(/^http:/, "https:");

/* Another plugin may have refused the page, so the list has to be found first. */
async function explain({tabId, url}) {
  const before = await chrome.tabs.get(tabId), list = await closedBy(hostOfUrl(url));
  /* Chrome shows no page of a plugin in a private window; its own page then names the site. */
  if (!list || before.incognito && STEPS_OUT > 1)
    return;
  const [page, shown] = (before.url || "").split("?"), old = page === PAGE_THAT_EXPLAINS && await readRefused(shown, tabId);
  /* From the explanation Chrome's own Back leads to the refused site again; one step more leads out. */
  if (STEPS_OUT > 1 && old && sameAddress(old.url, url) && old.list === list && await chrome.tabs.goBack(tabId).then(() => true, () => false))
    return;
  const ref = await keepRefused(tabId, [before.pendingUrl, before.url].find(address => sameAddress(address, url)) || url, list);
  /* A person may have gone on while the lists were read. */
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) {
    await forgetRefused(tabId);
    return;
  }
  if ((tab.url === before.url || sameAddress(tab.url, url)) && (!tab.pendingUrl || sameAddress(tab.pendingUrl, url)))
    await chrome.tabs.update(tabId, {url: explanation(ref)});
}

async function closeAdTab(tabId, url) {
  const opener = opened.get(tabId), host = hostOfUrl(url || "");
  if (opener === undefined || !host || !covers((await tables()).popups, host))
    return;
  const page = await chrome.tabs.get(opener).catch(() => null);
  const from = hostOfUrl(page?.url || "");
  if (covers((await tables()).popups, from) || await siteOff(from))
    return;
  /* All of this takes a moment, in which the tab may have gone on to another page or been taken over by the person. */
  const now = await chrome.tabs.get(tabId).catch(() => null);
  if (!now || opened.get(tabId) !== opener || !covers((await tables()).popups, hostOfUrl(now.pendingUrl || now.url || "")))
    return;
  opened.delete(tabId);
  await chrome.tabs.remove(tabId).catch(() => null);
}

/* None of these waits for another one to succeed. After an update of the plugin its scripts are handed over anew. */
async function start(fresh = false) {
  await Promise.allSettled([
    inTurn(() => settle({fresh})), planGoodbye(), planUpdates(),
    /* What versions up to 0.5.2 kept to know what they had applied. */
    chrome.storage.local.remove(["applied", "scripts"])
  ]);
}

chrome.runtime.onInstalled.addListener(({reason}) => {
  start(true);
  planMenu();
  if (reason === "install")
    welcome();
});
/* Phones have neither. */
chrome.contextMenus?.onClicked.addListener((_, tab) => pick(tab.id).catch(() => null));
chrome.commands?.onCommand.addListener(async (command, given) => {
  const tab = given || (await chrome.tabs.query({active: true, currentWindow: true}))[0];
  if (command === "hide")
    pick(tab.id).catch(() => null);
  else if (command === "switch-site")
    switchSite(tab.url).then(done => done && chrome.tabs.reload(tab.id)).catch(() => null);
});
/* Firefox keeps the consent itself, and may ask for it or take it back without this plugin's pages. */
function permissionsChanged({permissions, origins, data_collection: consent} = {}) {
  if (consent?.length || !permissions?.length && !origins?.length)
    consentChanged().catch(() => null);
  planGoodbye().catch(() => null);
}
chrome.permissions.onAdded.addListener(permissionsChanged);
chrome.permissions.onRemoved.addListener(permissionsChanged);
chrome.runtime.onStartup.addListener(() => {
  start();
  /* The browser may speak another language now. */
  planMenu();
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== UPDATE_ALARM)
    return;
  inTurn(recover).catch(() => null);
  update().catch(() => null);
  report().catch(() => null);
});
