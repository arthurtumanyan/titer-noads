/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for ga.js, the oldest of Google's counters.
 */
(() => {
  "use strict";
  const tracker = new Proxy({_getLinkerUrl: url => url, _link: url => { location.href = url; }}, {
    get: (target, key) => key in target ? target[key] : () => undefined
  });
  const run = task => {
    if (typeof task === "function")
      task();
    else if (Array.isArray(task) && task[0] === "_link")
      tracker._link(task[1]);
  };
  const waiting = Array.isArray(window._gaq) ? window._gaq : [];
  window._gaq = {push: (...tasks) => tasks.forEach(run)};
  window._gat = {_getTracker: () => tracker, _createTracker: () => tracker, _getTrackerByName: () => tracker, _anonymizeIp: () => undefined};
  waiting.forEach(run);
})();
