/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for Google Publisher Tag: slots can be defined and are reported as empty.
 */
(() => {
  "use strict";
  const listeners = new Map();
  const answers = {getAdUnitPath: "", getSlotElementId: "", getSlotId: null, getResponseInformation: null, getHtml: "", getAdUnit: ""};
  /* Every method a page may call exists and gives the object back, so that calls can be chained. */
  const chained = facts => {
    const target = {...facts};
    const proxy = new Proxy(target, {
      get(_, key) {
        if (key in target)
          return target[key];
        if (key === "then" || typeof key === "symbol")
          return undefined;
        if (/^get.*(?:Keys|List|Slots|Sizes|Targeting|Config)$/.test(key))
          return () => [];
        return () => key in answers ? answers[key] : proxy;
      }
    });
    return proxy;
  };
  const slots = [];
  const slot = (path = "", sizes = [], id = "") => {
    const made = chained({
      getAdUnitPath: () => path, getSlotElementId: () => id, getSizes: () => sizes, getDomId: () => id,
      addService() { return made; }
    });
    slots.push(made);
    return made;
  };
  const tell = list => setTimeout(() => {
    for (const made of list) {
      for (const [name, facts] of [["slotRequested", {}], ["slotResponseReceived", {}], ["slotRenderEnded", {isEmpty: true, size: null}]])
        (listeners.get(name) || []).forEach(listener => listener({slot: made, serviceName: "publisher_ads", ...facts}));
    }
  }, 1);
  const pubads = chained({
    addEventListener(name, listener) {
      listeners.set(name, [...listeners.get(name) || [], listener]);
      return pubads;
    },
    getSlots: () => slots,
    refresh: list => tell(list || slots)
  });
  /* Loaded a second time, the list of tasks is already this script's own. */
  const cmd = window.googletag?.cmd, waiting = Array.isArray(cmd) ? cmd : [];
  const run = task => {
    try {
      task();
    } catch {
      /* A task of the page must not keep the ones after it from running. */
    }
  };
  const googletag = Object.assign(window.googletag || {}, {
    apiReady: true, pubadsReady: true,
    pubads: () => pubads, companionAds: () => chained({}), content: () => chained({}), sizeMapping: () => {
      const mapping = chained({addSize: () => mapping, build: () => []});
      return mapping;
    },
    defineSlot: slot, defineOutOfPageSlot: (path, id) => slot(path, [], id),
    display: id => tell(slots.filter(made => made.getSlotElementId() === (id?.id ?? id))),
    destroySlots: () => true, enableServices: () => undefined, disablePublisherConsole: () => undefined, openConsole: () => undefined,
    setAdIframeTitle: () => undefined, setConfig: () => undefined, getVersion: () => "", enums: {OutOfPageFormat: {}, TrafficSource: {}},
    cmd: {push: (...tasks) => {
      tasks.forEach(run);
      return 1;
    }}
  });
  window.googletag = googletag;
  waiting.forEach(run);
})();
