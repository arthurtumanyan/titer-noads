/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Which expressions can take long. Firefox runs those of the rules with an engine that goes back and tries again, and does so
 * outside of the page, so that a slow one stops the whole browser. Each is run against addresses made of itself: up to
 * one of its endless repeats, then of what that takes as long as an address may be, then something that does not fit.
 */
import {RegExpParser} from "@eslint-community/regexpp";
import {createContext, Script} from "node:vm";

const SIGNS = [..."a0-A_/.=?&%x"], PAIRS = ["aA", "-A", "a-", "a0", "a/", "a.", "A0", "-_A", "a_"];
const parser = new RegExpParser({ecmaVersion: 2025}), context = createContext({});

const takes = (part, text) => new RegExp(`^(?:${part})$`).test(text);

/* A short text that fits `node`, after `before`. `found` gets the text before each endless repeat, and what it repeats. */
function walk(node, before, found) {
  if (node.type === "Quantifier") {
    if (node.max > 20)
      found.push([before, node.element.raw]);
    const once = walk(node.element, before, found);
    return Array.from({length: node.min}).reduce((text, _, at) => at ? walk(node.element, text, []) : once, before);
  }
  if (node.alternatives)
    return node.alternatives.map(({elements}) => elements.reduce((text, part) => walk(part, text, found), before))[0];
  if (node.type === "Character")
    return before + String.fromCodePoint(node.value);
  return /^CharacterC?/.test(node.type) ? before + (SIGNS.find(sign => takes(node.raw, sign)) ?? "") : before;
}

function attacks(source, length) {
  const found = [["", "[^]"]], texts = new Set();
  walk(parser.parsePattern(source), "", found);
  for (const [before, part] of found) {
    for (const pump of [...SIGNS, ...PAIRS].filter(text => takes(part, text) || [...text].every(sign => takes(part, sign)))) {
      const start = /^https?:/.test(before) ? before : `https://a.example/${before}`;
      for (const end of ["", "\u0001"])
        texts.add(start + pump.repeat(Math.max(0, (length - start.length - 1) / pump.length)) + end);
    }
  }
  return texts;
}

/* How much slower than the computer the limits were chosen on, where this work takes 15 ms, this one is now; at least 1. */
const WORK = new Script(`new RegExp("(?:a+)+?b").test("${"a".repeat(20)}"); new RegExp("a*a*c").test("${"a".repeat(300)}")`);
function slowness() {
  const began = performance.now();
  WORK.runInContext(context);
  return Math.max(1, (performance.now() - began) / 15);
}

function lasts(source, text, most) {
  try {
    new Script(`new RegExp(${JSON.stringify(source)}).test(${JSON.stringify(text)})`).runInContext(context, {timeout: Math.ceil(most)});
    return false;
  } catch (error) {
    if (error.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT")
      throw error;
    return true;
  }
}

/* Whether one of the addresses keeps the expression busy for more than `most` milliseconds: three times in a row, since a
 * computer with other work can hold up any of them once. */
export function isSlow(source, length, most) {
  return [...attacks(source, length)].some(text => lasts(source, text, most) && [1, 2].every(() => lasts(source, text, most * slowness())));
}
