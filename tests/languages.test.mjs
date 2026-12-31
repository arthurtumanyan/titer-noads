/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {test} from "node:test";
import {fakeBrowser} from "./browser.mjs";

const browser = fakeBrowser({languages: ["fr-FR", "fr", "en"], base: {base: "b1", groups: []}});
const {readSettings} = await import("../src/lib/settings.js");
const {commit, settle} = await import("../src/lib/apply.js");

test("the list for the browser's language starts in place of the Russian one, and a person's choice goes before both", async () => {
  await settle();
  assert.deepEqual([...browser.rules.enabled].sort(), ["ads", "detection", "french", "malware-1", "malware-2", "privacy"]);
  const settings = await readSettings();
  assert.deepEqual(await commit({settings: {...settings, lists: {...settings.lists, french: false, regional: true}}}), []);
  assert.deepEqual([browser.rules.enabled.has("french"), browser.rules.enabled.has("regional")], [false, true]);
});
