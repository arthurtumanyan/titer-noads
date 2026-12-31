/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import {covers, hostOfUrl, siteOf} from "./lib/names.js";
import {routerStatus} from "./lib/router.js";

const at = id => document.getElementById(id);
const ask = message => chrome.runtime.sendMessage(message).catch(error => ({error: error.message})).then(answer => answer ?? {});

const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
const host = /^https?:/.test(tab?.url || "") ? hostOfUrl(tab.url) : "";
let settings, protection, access;
/* What the browser may have been told not to let the plugin do; without it only requests are blocked. */
const ALL_SITES = {origins: ["http://*/*", "https://*/*"]};

function hint(text) {
  at("hint").textContent = text;
  at("hint").hidden = false;
}

/* What the switches show is what the browser was last known to do, never what was asked for. */
async function refresh() {
  const state = await ask({type: "state"});
  ({settings, protection, access = true} = state.error ? {settings: settings || {off: [], hidden: {}, titer: "", paused: false}, protection: {ok: false, error: state.error}} : state);
  at("site").textContent = host || "There is nothing to block on this page.";
  at("on").disabled = !host || settings.paused;
  at("on").checked = Boolean(host) && !settings.paused && !covers(new Set(settings.off), host);
  at("pause").textContent = settings.paused ? "Go on blocking" : "Pause on all sites";
  at("trouble").textContent = protection.ok ? "" : `The protection is incomplete: the browser did not take over everything (${protection.error}). What the switches show may not be at work.`;
  if (protection.ok && !access)
    at("trouble").textContent = "The browser does not let the plugin work on all sites. Ads are blocked there, but their empty places are not hidden and tests for ad blockers are not answered.";
  at("repair").textContent = protection.ok && !access ? "Allow on all sites" : "Try again";
  at("problem").hidden = protection.ok && access;
}

/* Sends a change and says so if it did not come about. */
async function change(message) {
  const {error} = await ask(message);
  await refresh();
  if (error)
    hint(`This could not be changed: ${error}`);
  return !error;
}

at("options").addEventListener("click", () => chrome.runtime.openOptionsPage());

await refresh();

at("on").addEventListener("change", async () => {
  if (await change({type: "switchSite", url: tab.url}))
    hint("Reload the page to see the change.");
});

at("pause").addEventListener("click", async () => {
  if (await change({type: "change", settings: {paused: !settings.paused}}))
    location.reload();
});

at("repair").addEventListener("click", async () => {
  if (protection.ok && !access) {
    const given = await chrome.permissions.request(ALL_SITES).catch(() => false);
    await refresh();
    return given ? hint("Reload open pages.") : undefined;
  }
  return await change({type: "repair"}) ? hint("Everything is at work again. Reload open pages.") : undefined;
});

const answered = host ? await ask({type: "blocked", tabId: tab.id}) : [], blocked = Array.isArray(answered) ? answered : [];
at("blocked").hidden = !blocked.length;
at("blocked").firstElementChild.textContent = `Blocked on this page: ${blocked.reduce((sum, [, count]) => sum + count, 0)}`;
at("blocked").addEventListener("toggle", async () => {
  const {byCompany} = await import("./lib/companies.js");
  at("blocked").lastElementChild.replaceChildren(...byCompany(blocked).map(([name, count]) => {
    const line = document.createElement("li"), number = document.createElement("b");
    number.textContent = count;
    line.append(name, number);
    return line;
  }));
}, {once: true});

const chosen = host && Object.hasOwn(settings.hidden, siteOf(tab.url)) ? settings.hidden[siteOf(tab.url)] : [];
at("pick").hidden = !host || !at("on").checked;
at("again").hidden = !chosen.length;
at("again").textContent = `Show again what you hid (${chosen.length})`;

at("pick").addEventListener("click", async () => {
  const {error} = await ask({type: "pick", tabId: tab.id});
  return error ? hint("The browser lets no plugin work on this page.") : close();
});

at("again").addEventListener("click", async () => {
  if (!await change({type: "unhide", site: siteOf(tab.url)}))
    return;
  at("again").hidden = true;
  hint("Reload the page to see the change.");
});

/* Which of the two stops a page is hard to tell from the page alone. */
if (host && settings.titer) {
  const {error, refused} = await routerStatus(settings.titer);
  const site = siteOf(tab.url), count = refused?.filter(row => covers(new Set([site]), row.host)).reduce((sum, row) => sum + row.denied, 0);
  at("router").textContent = error ? "The titer router does not answer." : `The titer router refused ${count || "no"} connections to ${site}.`;
  at("router").hidden = false;
}

