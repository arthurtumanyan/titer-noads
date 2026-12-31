/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for Google Tag Manager: callbacks that a page hangs on an event are called.
 */
(() => {
  "use strict";
  const layer = window[document.currentScript?.dataset.layer || "dataLayer"] ||= [];
  const end = item => {
    const action = item?.eventCallback ?? item?.[2]?.event_callback;
    if (typeof action === "function")
      setTimeout(action, 1);
  };
  const {push} = layer;
  layer.push = (...items) => {
    items.forEach(end);
    return push.apply(layer, items);
  };
  [...layer].forEach(end);
  window.google_tag_manager ||= {};
})();
