/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for the bait files that only exist to be blocked: says what they say when they are not.
 */
(() => {
  "use strict";
  Object.assign(window, {canRunAds: true, isAdBlockActive: false});
  window.pbjs ||= {que: [], cmd: []};
  window.nitroAds ||= {createAd: async () => ({}), addUserToken() {}, clearUserTokens() {}, queue: [], loaded: true, siteId: 1};
})();
