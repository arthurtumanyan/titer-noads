/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for Google's content experiments: the page shows its original.
 */
(() => {
  "use strict";
  window.cxApi = {
    chooseVariation: () => 0, getChosenVariation: () => 0, setAllowHash() {}, setChosenVariation() {}, setCookiePath() {}, setDomainName() {},
    NO_CHOSEN_VARIATION: -1, NOT_PARTICIPATING: -2, ORIGINAL_VARIATION: 0
  };
})();
