/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Runs among a page's own scripts, before them, and only while the switch is on: scripts that ask for a
 * consent read Global Privacy Control here, not in the header (globalprivacycontrol.org).
 */
if (!navigator.globalPrivacyControl)
  Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {get: () => true, configurable: true, enumerable: true});
