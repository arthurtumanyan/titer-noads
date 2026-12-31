/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The number of blocked requests on the plugin's button in Firefox, which does not count itself: the
 * number that the menu shows for the page. Firefox takes it off when a tab goes to a new page.
 */
const WAIT_MS = 300, MOST = 999;
const waiting = new Set();

/* A device without colours for the button still has everything else. */
export async function showCount() {
  await Promise.allSettled([
    chrome.action.setBadgeBackgroundColor({color: "#5f6368"}),
    chrome.action.setBadgeTextColor({color: "#ffffff"})
  ]);
}

/* A page blocks many requests at once, so the number is written a few times a second at most. */
export function showNumber(tabId, count) {
  if (waiting.has(tabId))
    return;
  waiting.add(tabId);
  setTimeout(() => {
    waiting.delete(tabId);
    const number = count();
    /* The tab may be closed by now. */
    chrome.action.setBadgeText({tabId, text: number > MOST ? `${MOST}+` : String(number || "")}).catch(() => null);
  }, WAIT_MS);
}

/* A mark on the button while the protection is incomplete (src/lib/apply.js); the number of a page goes before it. */
export async function showTrouble(on) {
  await chrome.action.setBadgeText({text: on ? "!" : ""});
}
