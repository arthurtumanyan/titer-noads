/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for Amazon's older ad script.
 */
(() => {
  "use strict";
  const noop = () => undefined;
  window.amznads = {getAds: noop, getAdsCallback: (_id, action) => action?.(), getAdsAsync: noop, getTokens: () => [], setTargeting: noop, setTargetingForGPTAsync: noop,
    setTargetingForGPTSync: noop, hasAds: () => false, renderAd: noop, tryGetAdsAsync: noop, clearTargetingFromGPTAsync: noop, doAllTasks: noop, doGetAdsAsync: noop};
  window.amzn_ads ||= noop;
  window.aax_render_ad ||= noop;
  window.aax_write ||= noop;
})();
