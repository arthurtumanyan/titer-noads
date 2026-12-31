/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * What a build may empty, and when it is made anew. The first only asks; nothing is deleted by it.
 */
import assert from "node:assert/strict";
import {execFileSync, spawnSync} from "node:child_process";
import {cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {after, test} from "node:test";
import {objection} from "../tools/output.mjs";

const dir = mkdtempSync(join(tmpdir(), "titer-output-")), repository = join(dir, "repository");
after(() => rmSync(dir, {recursive: true, force: true}));

test("a build only empties a directory that a build made", () => {
  const made = join(repository, "build/plugin"), other = join(dir, "photos"), link = join(dir, "link");
  mkdirSync(join(repository, "src"), {recursive: true});
  assert.equal(objection(made, repository), "", "not there yet");
  mkdirSync(join(made, "chrome"), {recursive: true});
  writeFileSync(join(made, "report.json"), "{}");
  assert.equal(objection(made, repository), "");
  mkdirSync(join(other, "chrome"), {recursive: true});
  writeFileSync(join(other, "a.jpg"), "x");
  symlinkSync(made, link);
  symlinkSync(repository, join(dir, "same"));
  for (const path of [other, link, repository, dir, "/", "", undefined, join(repository, "src/.."), join(dir, "same"), join(other, "a.jpg"), process.cwd(), process.env.HOME])
    assert.notEqual(objection(path, repository), "", String(path));
});

test("another address, key or file makes a new build, and packages are only made of what is committed", () => {
  const work = join(dir, "work"), log = join(work, "log");
  for (const part of ["src", "shapes", "tools", "lists"])
    mkdirSync(join(work, part), {recursive: true});
  cpSync("Makefile", join(work, "Makefile"));
  const builder = `import {appendFileSync, mkdirSync, writeFileSync} from "node:fs";
mkdirSync(process.argv[2], {recursive: true}); writeFileSync(process.argv[2] + "/report.json", ""); appendFileSync("log", "built\\n");`;
  for (const [name, text] of Object.entries({"src/manifest.json": '{"version": "1"}', "src/a.js": "", "lists/lists-2026.pub": "one", LICENSE: "", "THIRD-PARTY-NOTICES": "", ".gitignore": "build\ndist\nlog\n", "tools/build.mjs": builder}))
    writeFileSync(join(work, name), text);
  const make = (...args) => spawnSync("make", args, {cwd: work, encoding: "utf8"});
  const builds = (...args) => {
    const {status, stderr} = make(...args);
    assert.equal(status, 0, stderr);
    return readFileSync(log, "utf8").split("\n").length - 1;
  };
  assert.deepEqual([builds(), builds()], [1, 1]);
  assert.deepEqual([builds("FIREFOX_UPDATES=https://a.example/u.json"), builds("FIREFOX_UPDATES=https://a.example/u.json"), builds()], [2, 2, 3]);
  assert.equal(builds("UPDATE_URL=https://b.example"), 4);
  assert.equal(builds(), 5);
  renameSync(join(work, "src/a.js"), join(work, "gone.js"));
  assert.equal(builds(), 6, "a file that is gone");
  assert.equal(make("committed").status, 0, "a source archive");
  const git = (...args) => execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@example.org", ...args]);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "x");
  assert.equal(make("committed").status, 0);
  writeFileSync(join(work, "src/b.js"), "");
  const refused = make("committed");
  assert.ok(refused.status !== 0 && /not committed/.test(refused.stderr));
});
