/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for adsbygoogle.js: takes every ad request and marks its place as filled, so a page waits for nothing.
 */
(() => {
  "use strict";
  let places = 0;
  const fill = () => {
    for (const place of document.querySelectorAll("ins.adsbygoogle:not([data-adsbygoogle-status])")) {
      place.setAttribute("data-adsbygoogle-status", "done");
      place.setAttribute("data-ad-status", "unfilled");
      const frame = document.createElement("iframe");
      frame.id = `aswift_${places++}`;
      frame.style.cssText = "width:0!important;height:0!important;border:0!important;position:absolute!important";
      const holder = document.createElement("div");
      holder.id = `${frame.id}_host`;
      holder.append(frame);
      place.append(holder);
    }
  };
  window.adsbygoogle = {loaded: true, length: 0, push() {
    this.length++;
    fill();
  }};
  if (document.readyState === "loading")
    addEventListener("DOMContentLoaded", fill);
  else
    fill();
})();
