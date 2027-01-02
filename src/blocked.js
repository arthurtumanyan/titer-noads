/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import {STEPS_OUT} from "./lib/danger.js";
import {translate} from "./lib/language.js";
import {hostOfUrl} from "./lib/names.js";

const WHY = ["malware", "adult", "gambling"];
const at = id => document.getElementById(id);
const {t, say} = await translate();
const ref = location.search.slice(1);

function failed(text) {
  at("failed").textContent = text;
  at("failed").hidden = false;
}

const {url, list} = await chrome.runtime.sendMessage({type: "refused", ref}).catch(() => null) || {};

at("site").textContent = url ? hostOfUrl(url) : t("too_old");
at("why").textContent = url ? WHY.includes(list) ? t(`closed_${list}`) : "" : t("too_old_note");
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
    failed(t("open_failed", answer?.error ? say(answer) : t("no_answer")));
});
