/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for Amazon's bidding: no bids, given at once.
 */
(() => {
  "use strict";
  const answer = action => typeof action === "function" && setTimeout(() => action([]), 1);
  const waiting = window.apstag?._Q || [];
  const apstag = {
    _Q: [], init: (_settings, action) => answer(action), fetchBids: (_request, action) => answer(action), targetingKeys: () => [],
    setDisplayBids() {}, renderImp() {}, debug() {}, dpa() {}, rpa() {}, upa() {}
  };
  window.apstag = apstag;
  for (const [name, args] of waiting) {
    if (name === "f")
      apstag.fetchBids(...args);
    else if (name === "i")
      apstag.init(...args);
  }
})();
