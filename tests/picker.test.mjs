/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The names src/picker.js builds a selector from, and the selectors of all lists against the plugin's own check.
 */
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {fakeBrowser} from "./browser.mjs";

const {BUILD = "build/plugin"} = process.env;
fakeBrowser({});
const {checkContents} = await import("../src/lib/safe.js");

test("a name is judged at once, however it is made", () => {
  const [, source] = /const lasting = (.*);/.exec(readFileSync(new URL("../src/picker.js", import.meta.url), "utf8"));
  const lasting = new Function(`return ${source}`)(), began = performance.now();
  for (const name of ["ad-box", "col-12", "transition-colors", "h2_x1"])
    assert.ok(lasting(name), name);
  for (const name of ["elementor-repeater-item-1234567", "wp-block-navigation-item-content-123", "css-1x889", `${"a".repeat(45)}!`, "a".repeat(5000), "-x"])
    assert.ok(!lasting(name), name);
  assert.ok(performance.now() - began < 100);
});

test("every selector of the build passes the check that a release has to pass", () => {
  const data = name => JSON.parse(readFileSync(join(BUILD, `chrome/data/${name}.json`), "utf8"));
  const groups = Object.fromEntries(data("base").groups.map(id => [id, data(`cosmetic-${id}`)]));
  assert.ok(Object.keys(groups).length);
  checkContents({rules: {base: data("base").base, lists: {}}, cosmetic: {...data("cosmetic"), groups}, popups: data("popups"), youtube: data("youtube"), lists: data("lists")});
});
