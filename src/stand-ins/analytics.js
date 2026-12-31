/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for analytics.js: nothing is measured, and what a page wants to do afterwards is done.
 */
(() => {
  "use strict";
  const tracker = new Proxy({get: () => undefined}, {get: (target, key) => key in target ? target[key] : () => undefined});
  const waiting = window.ga?.q || [];
  const ga = (...args) => {
    const last = args.at(-1), after = typeof last === "function" ? () => last(tracker) : last?.hitCallback;
    if (typeof after === "function")
      setTimeout(after, 1);
  };
  Object.assign(ga, {create: () => tracker, getByName: () => tracker, getAll: () => [tracker], remove: () => undefined, loaded: true});
  window[window.GoogleAnalyticsObject || "ga"] = ga;
  waiting.forEach(args => ga(...args));
})();
