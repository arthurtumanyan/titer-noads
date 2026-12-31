/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Hands the description of YouTube's answers from the last signed update to src/youtube.js.
 */
chrome.storage.local.get("shape").then(({shape}) => {
  if (shape)
    window.dispatchEvent(new CustomEvent("titer-shape", {detail: JSON.stringify(shape)}));
});
