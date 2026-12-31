/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * An answer for sites that ask for a well-known ad script with fetch(), only to see whether it is blocked.
 *
 * Firefox lets no rule give a stand-in there without telling the page the plugin's address (forMozilla() in network.js).
 * So rules lead such a request to a name that no server can have, and there it is answered with nothing. Being rules, they give way
 * to all that the lists say of single sites, and where the answer fails the request reaches nobody. The name is another one
 * each time the browser starts, so that a page cannot ask for it to find the plugin.
 */
import {PRIORITY, TESTED} from "./network.js";

const IDS_FROM = 3;
const isAnswer = ({id}) => id >= IDS_FROM && id < IDS_FROM + TESTED.length;
/* Only Firefox has it, and only its package asks for it. */
const canAnswer = () => Boolean(chrome.runtime.getManifest().permissions?.includes("webRequestBlocking"));

export const answerRules = url => TESTED.map((address, at) => ({
  id: IDS_FROM + at, priority: PRIORITY.redirect, action: {type: "redirect", redirect: {url}}, condition: {urlFilter: `||${address}`, resourceTypes: ["xmlhttprequest"]}
}));

/* These rules last until the browser closes. */
export async function applyAnswers({lists}) {
  const api = chrome.declarativeNetRequest, have = (await api.getSessionRules()).filter(isAnswer), wanted = canAnswer() && lists.ads;
  if (have.length === (wanted ? TESTED.length : 0))
    return;
  await api.updateSessionRules({removeRuleIds: have.map(({id}) => id), addRules: wanted ? answerRules(`https://${crypto.randomUUID()}.invalid/`) : []});
}

/* The worker may have been stopped since the name was made, so the rules are asked for it. */
async function answer({url}) {
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  return rules.some(rule => isAnswer(rule) && rule.action.redirect.url === url) ? {redirectUrl: "data:text/plain,"} : {};
}

export function startAnswering() {
  if (canAnswer())
    chrome.webRequest.onBeforeRequest.addListener(answer, {urls: ["https://*.invalid/*"], types: ["xmlhttprequest"]}, ["blocking"]);
}
