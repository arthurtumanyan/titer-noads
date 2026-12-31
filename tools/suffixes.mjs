/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Makes src/lib/suffixes.js from the Public Suffix List: node tools/suffixes.mjs FILE
 *
 * The plugin only asks whether a name is an ending under which strangers have sites (co.uk, github.io), so it carries a
 * Bloom filter of them and not the list. One name in some 100000 is taken for an ending though it is none.
 */
import {readFileSync, writeFileSync} from "node:fs";
import {hostOfUrl} from "../src/lib/names.js";
import {bloom} from "./bloom.mjs";

const BITS_PER_NAME = 24, HASHES = 17;

/* The marks of the list stay: *.ck is every name below ck, !www.ck the one that is not meant. */
export function suffixesOf(text) {
  return text.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("//")).map(line => {
    const [, mark, name] = /^(\*\.|!)?(.+)$/.exec(line), ascii = hostOfUrl(`http://${name}/`);
    if (!ascii)
      throw new Error(`not a name: ${line}`);
    return `${mark || ""}${ascii}`;
  });
}

if (process.argv[2]) {
  const text = readFileSync(process.argv[2], "utf8"), version = /VERSION: (\S+)/.exec(text)[1];
  const {hashes, bits} = bloom(suffixesOf(text), BITS_PER_NAME, HASHES);
  writeFileSync(new URL("../src/lib/suffixes.js", import.meta.url), `/* SPDX-License-Identifier: MPL-2.0
 * Made by tools/suffixes.mjs from the Public Suffix List (https://publicsuffix.org/list/), version ${version}:
 * a Bloom filter of its entries, for src/lib/names.js.
 */
export const hashes = ${hashes};
export const bits = "${bits}";
`);
}
