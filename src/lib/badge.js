/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The number of blocked requests on the plugin's button: Chrome counts and shows it itself.
 * Firefox's package has src/lib/badge-firefox.js in this place (tools/build.mjs).
 */
export async function showCount() {
  await chrome.declarativeNetRequest.setExtensionActionOptions({displayActionCountAsBadgeText: true});
}

export function showNumber() {}

/* A mark on the button while the protection is incomplete (src/lib/apply.js); the number of a page goes before it. */
export async function showTrouble(on) {
  await chrome.action.setBadgeText({text: on ? "!" : ""});
}
