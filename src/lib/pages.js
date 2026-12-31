/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * What titer may learn, and the pages that open after an install and after a removal. Nothing is sent until a person
 * switches it on in the settings. The page after an install is one of the package. The one after a removal, which asks for
 * the reasons, is a page of adblock.titer.network, opened with the plugin's version and nothing else, and only after that yes.
 */
import {readSettings} from "./settings.js";

export const SITE = "https://adblock.titer.network/";

/* The browser's own consent: only Firefox has it, and only there is it part of the answer. */
export async function browserConsent() {
  const {data_collection: consent} = await chrome.permissions.getAll();
  return consent?.includes("technicalAndInteraction");
}

/*
 * Off from the start. Only the switch in the settings ever stores a yes: up to 0.5.3 the numbers were on without an answer, and
 * where none was given, none is assumed. Firefox may tick its own box at the install, so there both have to be a yes.
 */
export async function sharing() {
  const consent = await browserConsent(), {share} = await readSettings();
  return consent !== false && share === true;
}

/* The browser opens this address by itself once the plugin is gone; an empty one opens nothing. */
export async function planGoodbye() {
  await chrome.runtime.setUninstallURL(await sharing() ? `${SITE}goodbye?v=${chrome.runtime.getManifest().version}` : "");
}

export async function welcome() {
  await chrome.tabs.create({url: chrome.runtime.getURL("welcome.html")});
}
