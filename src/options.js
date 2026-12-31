/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import {isSelector} from "./lib/css.js";
import {endingsIn, namesIn} from "./lib/names.js";
import {routerStatus} from "./lib/router.js";

const REFUSED_SHOWN = 10, NOTICE_MS = 4000;
const at = id => document.getElementById(id);
const number = value => value.toLocaleString("en");

const {version} = chrome.runtime.getManifest();
const ask = message => chrome.runtime.sendMessage(message).catch(error => ({error: error.message}));
let {settings, own, lists: state, counts, sharing, consent, protection} = await chrome.runtime.sendMessage({type: "state"});
const {rulesets, leftOut} = await (await fetch(chrome.runtime.getURL("data/lists.json"))).json();

/* A build may carry fewer lists than this page has rows for. */
const boxes = [...document.querySelectorAll("[data-list]")].filter(box => {
  box.parentElement.hidden = !(box.dataset.list in settings.lists);
  return !box.parentElement.hidden;
});

function row(body, ...cells) {
  const line = body.insertRow();
  cells.forEach(cell => line.insertCell().append(cell));
  return line;
}

let noticeEnds;

function notice(text) {
  at("saved").textContent = text;
  clearTimeout(noticeEnds);
  noticeEnds = setTimeout(() => {
    at("saved").textContent = "";
  }, NOTICE_MS);
}

function beat() {
  document.body.classList.remove("beat");
  void document.body.offsetWidth;
  document.body.classList.add("beat");
}

function isKnown(selector) {
  try {
    document.createDocumentFragment().querySelector(selector);
    return isSelector(selector);
  } catch {
    return false;
  }
}

/* Lines that are no selector a browser knows are left out. */
function readHidden(text) {
  const hidden = {};
  for (const line of text.split("\n")) {
    const [, names, selector] = /^\s*([^#\s]+)##(.+?)\s*$/.exec(line) || [];
    if (selector && isKnown(selector))
      namesIn(names).forEach(name => (hidden[name] ??= []).push(selector));
  }
  return hidden;
}

/* The numbers and dates are the build's or the last update's, so that this page cannot say anything else. */
const listed = () => (state.lists || {rulesets}).rulesets;

/* The browser keeps this setting itself; phones do not have it. */
const callsPolicy = () => chrome.privacy?.network?.webRTCIPHandlingPolicy;

async function showCalls() {
  at("webrtc").parentElement.hidden = !chrome.permissions.request || /Android/.test(navigator.userAgent);
  at("webrtc").checked = (await callsPolicy()?.get({}))?.levelOfControl === "controlled_by_this_extension";
}

async function saveCalls(on) {
  if (on && !await chrome.permissions.request({permissions: ["privacy"]}))
    return {refused: true};
  if (on)
    await callsPolicy().set({value: "default_public_interface_only"});
  else
    await callsPolicy()?.clear({});
  return {};
}

/* Only an entry that is there can be rated: Chrome names its store in the manifest of what it installed. */
function showRate() {
  const mozilla = chrome.runtime.getURL("").startsWith("moz-");
  if (!mozilla && !chrome.runtime.getManifest().update_url?.includes("google"))
    return;
  at("rate").firstElementChild.href = mozilla ? "https://addons.mozilla.org/firefox/addon/titernoads-ad-blocker/" : `https://chromewebstore.google.com/detail/${chrome.runtime.id}/reviews`;
  at("rate").hidden = false;
}

/* A field whose value is not the one written here last holds typing that is not saved: it is left as it is. */
function write(field, text) {
  if (field.dataset.shown !== undefined && field.value !== field.dataset.shown && field.value !== text)
    return;
  field.value = text;
  field.dataset.shown = field.value;
}

/* After a save, what was sent counts as written, unless more was typed since. */
function saved(field, sent) {
  if (field.value === sent)
    field.dataset.shown = sent;
}

const TYPED = ["own", "off", "hidden", "titer"];

function show() {
  at("trouble").textContent = protection.ok ? "" : `The protection is incomplete: the browser did not take over everything (${protection.error}). What the switches show may not be at work.`;
  at("problem").hidden = protection.ok;
  at("version").textContent = `Version ${version}`;
  boxes.forEach(box => {
    box.checked = settings.lists[box.dataset.list];
  });
  at("youtube").checked = settings.youtube;
  at("signal").checked = settings.signal;
  at("noise").checked = settings.noise;
  write(at("own"), own);
  at("resume").hidden = !settings.paused;
  write(at("off"), settings.off.join("\n"));
  write(at("hidden"), Object.entries(settings.hidden).flatMap(([site, selectors]) => selectors.map(text => `${site}##${text}`)).join("\n"));
  write(at("titer"), settings.titer);
  at("share").checked = sharing;
  const on = listed().filter(({id}) => settings.lists[id]);
  at("state").textContent = settings.paused ? "Paused. Nothing is blocked." : !protection.ok ? "The protection is incomplete." : on.length ? `${number(on.reduce((sum, {filters}) => sum + filters, 0))} filters are at work.` : "No list is switched on.";
}

function showCounts() {
  at("today").textContent = number(counts.today);
  at("total").textContent = number(counts.total);
  at("since").textContent = `since ${new Date(`${counts.since}T00:00`).toLocaleDateString("en", {day: "numeric", month: "short", year: "numeric"})}`;
}

function showLists() {
  const newest = new Map(listed().flatMap(({lists}) => lists.map(({title, date}) => [title, date])));
  at("sources").replaceChildren();
  for (const {filters, lists: [{title, date}]} of rulesets)
    row(at("sources"), title, number(filters), newest.get(title) || date);
  at("left-out").textContent = `${number(leftOut)} filters are left out: the browser or this plugin cannot apply them.`;
}

function showUpdate() {
  const dates = listed().flatMap(({lists}) => lists.map(({date}) => date)).filter(Boolean).sort();
  at("update").hidden = !state.asks;
  at("asks").hidden = !state.asks;
  at("update-state").textContent = [
    `Lists of ${dates.at(-1)}.`, state.checked ? `Last looked for newer ones on ${new Date(state.checked).toLocaleString()}.` : "",
    state.old ? "No newer ones have come for two weeks, though they are made every day." : "",
    state.unused ? `${number(state.unused)} of the newest filters are for another kind of browser and are left out here.` : "",
    state.failed ? `The last try, on ${new Date(state.tried).toLocaleString()}, failed: ${whyNot(state.failed)}` : ""
  ].filter(Boolean).join(" ");
}

const REASONS = {
  away: () => "adblock.titer.network cannot be reached right now.", incomplete: error => `The newer lists are not complete (${error}).`, refused: error => `The newer lists were refused (${error}).`,
  base: () => "The newer lists are for another version of the plugin.", browser: error => `The browser did not take over the newer lists (${error}).`
};

const whyNot = ({kind, error}) => `${(REASONS[kind] || REASONS.away)(error)} ${protection.ok ? "The lists you have go on working." : ""}`;

async function showRouter() {
  at("titer-state").textContent = "";
  at("refused").hidden = true;
  if (!settings.titer)
    return;
  const {error, version: running, denied, accepted, refused} = await routerStatus(settings.titer);
  if (error) {
    at("titer-state").textContent = `No status from titer: ${error}.`;
    return;
  }
  at("titer-state").textContent = `titer ${running} refused ${number(denied)} of ${number(accepted)} connections since it started.`;
  const [body] = at("refused").tBodies;
  body.replaceChildren();
  refused.slice(0, REFUSED_SHOWN).forEach(({host, denied: times}) => {
    row(body, host, number(times)).lastElementChild.className = "number";
  });
  at("refused").hidden = !refused.length;
}

/* Only what was changed is sent: the menu may have changed something else since this page was opened. */
function changed(field) {
  if (field.dataset.list)
    return {lists: {[field.dataset.list]: field.checked}};
  switch (field.id) {
  case "youtube":
  case "signal":
  case "noise":
    return {[field.id]: field.checked};
  case "off":
    return {off: namesIn(field.value)};
  case "hidden":
    return {hidden: readHidden(field.value)};
  default:
    return {titer: URL.canParse(field.value) && /^https?:/.test(field.value) ? new URL(field.value).origin : ""};
  }
}

async function saveShare(share) {
  /* Firefox keeps the consent itself and asks for it again; only a click may bring up its question. */
  if (share && consent === false && !await chrome.permissions.request({data_collection: ["technicalAndInteraction"]}))
    return {refused: true};
  return ask({type: "share", share});
}

/* The converter is large, so it is loaded only here. The lines it cannot take stay in the text and are named. */
async function saveOwn(text, more = {}) {
  const {convertOwn} = await import("./lib/own.js");
  try {
    const {refused, ...made} = await convertOwn(text);
    const result = await ask({type: "own", own: {text, ...made}, ...more});
    if (result?.error)
      return result;
    at("own-state").textContent = refused.length ? `${number(refused.length)} of the lines cannot be applied:` : "";
    at("own-refused").replaceChildren(...refused.slice(0, REFUSED_SHOWN).map(({line, reason}) => Object.assign(document.createElement("li"), {textContent: `${line} (${reason})`})));
    return result;
  } catch (error) {
    return {error: error.message};
  }
}

/* What the switches show is what the browser was last known to do, never what was asked for. */
async function refresh() {
  ({settings, own, lists: state, counts, sharing, consent, protection} = await chrome.runtime.sendMessage({type: "state"}));
  show();
}

const SAVERS = {share: saveShare, webrtc: saveCalls};

function save(field) {
  if (field === at("own"))
    return saveOwn(field.value);
  return Object.hasOwn(SAVERS, field.id) ? SAVERS[field.id](field.checked) : ask({type: "change", settings: changed(field)});
}

/* The changes under way. */
const underWay = new Set();

function track(job) {
  const done = () => underWay.delete(job);
  underWay.add(job);
  job.then(done, done);
  return job;
}

/* A change and the state after it. */
const change = job => track(job.then(async result => {
  await refresh();
  return result;
}));

async function press(message, done) {
  const result = await change(ask(message));
  notice(result?.error ? `This could not be changed: ${result.error}` : done);
}

at("resume").addEventListener("click", () => press({type: "change", settings: {paused: false}}, "Blocking goes on. Reload open pages."));
at("repair").addEventListener("click", () => press({type: "repair"}, "Everything is at work again. Reload open pages."));

at("save-file").addEventListener("click", async () => {
  const {toFile} = await import("./lib/backup.js");
  /* The file is to hold what was just changed, not what was there before. */
  while (underWay.size)
    await Promise.allSettled(underWay);
  let text;
  try {
    text = toFile({settings, own});
  } catch (error) {
    notice(error.message);
    return;
  }
  const link = document.createElement("a"), url = URL.createObjectURL(new Blob([text], {type: "application/json"}));
  link.href = url;
  link.download = "titernoads-settings.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), NOTICE_MS);
});

at("load-file").addEventListener("click", () => at("file").click());

async function loadFile(file) {
  const {fromFile, MAX_SIZE} = await import("./lib/backup.js");
  try {
    if (file.size > MAX_SIZE)
      throw new Error("This file is too large for a settings file.");
    const read = fromFile(await file.text(), settings.lists);
    return await saveOwn(read.own, {type: "load", settings: read.settings});
  } catch (error) {
    return {error: error.message};
  }
}

document.querySelector("main").addEventListener("change", async event => {
  const field = event.target, sent = field.value, endings = field === at("off") ? endingsIn(sent) : [];
  /* save() is called at once: the browser asks for a permission only right after a click. */
  const result = await track((async () => {
    const made = await (field === at("file") ? loadFile(field.files[0]) : save(field));
    if (!made?.error && TYPED.includes(field.id))
      saved(field, sent);
    /* A loaded file replaces the settings, and with them what was typed. */
    if (!made?.error && field === at("file"))
      TYPED.forEach(id => delete at(id).dataset.shown);
    await refresh();
    return made;
  })());
  at("file").value = "";
  await showCalls();
  if (result?.refused)
    return;
  notice(result?.error || (endings.length ? `Left out, because many different sites end in it: ${endings.join(", ")}.` : "") || ([at("share"), at("webrtc")].includes(event.target) ? "Saved." : "Saved. Reload open pages to see the change."));
  if (!result?.error)
    beat();
  if (event.target === at("titer"))
    await showRouter();
});

at("update").addEventListener("click", async () => {
  const before = state.release;
  at("update").disabled = true;
  at("update-state").textContent = "Looking for newer lists…";
  const result = await ask({type: "update"}) || {};
  await refresh();
  at("update").disabled = false;
  showLists();
  showUpdate();
  if (result.error)
    at("update-state").textContent = whyNot(result);
  else
    at("update-state").prepend(state.release === before ? "There are no newer lists. " : "Updated. ");
  if (!result.error)
    beat();
});

/* The menu may change a setting while this page is open, and other pages go on being blocked. */
chrome.storage.onChanged.addListener(async changes => {
  if (!changes.settings && !changes.own && !changes.counts && !changes.recovery && !changes.share)
    return;
  ({settings, own, lists: state, counts, sharing, consent, protection} = await chrome.runtime.sendMessage({type: "state"}));
  showCounts();
  if (changes.settings || changes.own || changes.recovery || changes.share)
    show();
});

showLists();
show();
showRate();
await showCalls();
showCounts();
showUpdate();
await showRouter();
