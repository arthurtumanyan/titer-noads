/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for the detection libraries FuckAdBlock, BlockAdBlock and SniffAdBlock: nothing is ever detected.
 */
(() => {
  "use strict";
  class Detector {
    check() { return true; }
    clearEvent() { return this; }
    emitEvent() { return this; }
    setOption() { return this; }
    onDetected() { return this; }
    on(detected, action) { return detected ? this : this.onNotDetected(action); }
    onNotDetected(action) {
      if (typeof action === "function")
        setTimeout(action, 1);
      return this;
    }
  }
  for (const name of ["FuckAdBlock", "BlockAdBlock", "SniffAdBlock"]) {
    window[name] = Detector;
    window[name[0].toLowerCase() + name.slice(1)] = new Detector();
  }
})();
