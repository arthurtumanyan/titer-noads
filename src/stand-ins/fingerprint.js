/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for the libraries that tell browsers apart: every browser gets a passing name.
 */
(() => {
  "use strict";
  const passing = Array.from({length: 4}, () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0")).join("");
  class Fingerprint2 {
    get(...args) { args.filter(value => typeof value === "function").forEach(action => setTimeout(() => action(passing, []), 1)); }
  }
  Fingerprint2.get = Fingerprint2.prototype.get;
  Fingerprint2.getV18 = Fingerprint2.prototype.get;
  Fingerprint2.getPromise = async () => [];
  Fingerprint2.x64hash128 = () => passing;
  window.Fingerprint2 = Fingerprint2;
  window.FingerprintJS = {load: async () => ({get: async () => ({visitorId: passing, components: {}})}), hashComponents: () => passing};
})();
