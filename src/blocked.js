/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import {STEPS_OUT} from "./lib/danger.js";
import {hostOfUrl} from "./lib/names.js";

const WHY = {
  malware: "This site was reported for spreading malware, stealing passwords or selling nothing. It was not opened.",
  adult: "You chose to close sites with pornography, and this one is on the list.",
  gambling: "You chose to close gambling sites, and this one is on the list."
};
const at = id => document.getElementById(id);
const ref = location.search.slice(1);

function failed(text) {
  at("failed").textContent = text;
  at("failed").hidden = false;
}

const {url, list} = await chrome.runtime.sendMessage({type: "refused", ref}).catch(() => null) || {};

at("site").textContent = url ? hostOfUrl(url) : "This page is too old";
at("why").textContent = url ? Object.hasOwn(WHY, list) ? WHY[list] : "" : "It no longer knows which site it was about. To see that site again, enter its address.";
at("on").disabled = !url;

at("back").addEventListener("click", async () => {
  if (history.length > STEPS_OUT)
    return history.go(-STEPS_OUT);
  const tab = await chrome.tabs.getCurrent();
  await chrome.tabs.create({});
  return chrome.tabs.remove(tab.id);
});

/* Without the exception the browser would only refuse the site again, so this page stays and says why. */
at("on").addEventListener("click", async () => {
  const answer = await chrome.runtime.sendMessage({type: "openAnyway", ref}).catch(error => ({error: error.message}));
  if (answer?.url)
    location.replace(answer.url);
  else
    failed(`The site could not be opened: ${answer?.error || "the plugin gave no answer."}`);
});
