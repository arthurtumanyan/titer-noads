/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {generateKeyPairSync} from "node:crypto";
import {domainRules} from "../src/lib/network.js";
import {wholeLists} from "./whole.mjs";

const {BUILD = "build/plugin"} = process.env;

test("a name keeps its rule while others come and go", () => {
  const [one, two] = domainRules(new Set(["a.example", "b.example", "x.a.example"]), 2).map(rule => rule.condition.requestDomains);
  assert.deepEqual([...one, ...two].sort(), ["a.example", "b.example"]);
  const later = domainRules(new Set(["0.example", "b.example", "a.example"]), 2).map(rule => rule.condition.requestDomains);
  assert.ok(one.every(name => later[0].includes(name)) && two.every(name => later[1].includes(name)));
});

test("a release carries only the names that changed", wholeLists, () => {
  const work = mkdtempSync(join(tmpdir(), "titer-release-")), key = join(work, "key.pem"), newer = join(work, "new");
  try {
    writeFileSync(key, generateKeyPairSync("ed25519").privateKey.export({type: "pkcs8", format: "pem"}));
    cpSync(join(BUILD, "chrome"), join(newer, "chrome"), {recursive: true});
    const file = join(newer, "chrome/rules/malware-1.json"), [rule] = JSON.parse(readFileSync(file, "utf8"));
    const [gone] = rule.condition.requestDomains.splice(5, 1, "new.example");
    writeFileSync(file, JSON.stringify([rule]));
    execFileSync("node", ["tools/release.mjs", BUILD, newer, join(work, "out"), key]);
    const [base] = readdirSync(join(work, "out"));
    const {base: stated, lists: changes} = JSON.parse(readFileSync(join(work, "out", base, "browser/rules.json"), "utf8"));
    assert.equal(stated, base);
    const {add, lift} = changes["malware-1"];
    assert.deepEqual([...add, lift.rule].map(({action, condition}) => [action.type, condition.requestDomains]), [["block", ["new.example"]], ["allow", [gone]]]);
    assert.deepEqual([changes["malware-1"].disable, changes.ads], [[], {disable: [], add: []}]);
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
});

test("each package says which rules only the other browser takes", () => {
  const read = name => JSON.parse(readFileSync(join(BUILD, name), "utf8")), idsOf = rules => new Set(rules.map(({id}) => id));
  for (const [mine, others] of [["chrome", "firefox"], ["firefox", "chrome"]]) {
    const other = read(`${mine}/data/other.json`);
    for (const {id} of read(`${mine}/manifest.json`).declarative_net_request.rule_resources) {
      const have = idsOf(read(`${mine}/rules/${id}.json`)), missing = [...idsOf(read(`${others}/rules/${id}.json`))].filter(number => !have.has(number));
      assert.deepEqual([...idsOf(other[id] || [])], missing, `${mine} ${id}`);
    }
  }
});
