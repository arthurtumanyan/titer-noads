/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Reads lines of filter lists in the common ad-blocking syntax into plain records.
 */
import {hostOfUrl} from "./names.js";

const COSMETIC = /#(@\?|@\$|@|\?|\$|%|@%)?#/;
const COUNTER = /#(@)?#\+js\((.*)\)$/, SNIPPET = /#\$#(?=[a-z][a-z-]+(?:\s|;|$))/;
const OPTIONS = /\$(~?(?:[a-z][a-z0-9-]*|[13]p|_+)(?:=.*?)?(?:,~?[a-z0-9_-]+(?:=.*?)?)*)$/;
const EXPRESSION = /^\/(.+)\/$/;

/* Splits at commas that are followed by an option name, so that a value may hold a comma. */
function splitOptions(text) {
  return text.split(/,(?=~?(?:[a-z][a-z0-9-]*|[13]p|_+)(?:=|,|$))/);
}

/* A name in the letters that addresses have, or "" for what is no name. Most are written so already. */
function asciiName(name) {
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(name) && !name.includes("xn--") && !/^[\d.]+$/.test(name))
    return name;
  return /^\[[\da-f:.]+\]$|^[^/?#@:\\]+$/.test(name) ? hostOfUrl(`http://${name}/`) : "";
}

/*
 * Names of sites. name.* stands for a name with any ending. >name, written name>>, stands for the
 * frames inside a site. What is no name, such as an expression, is counted in `odd`.
 */
export function splitDomains(text, separator) {
  const include = [], exclude = [];
  let odd = 0;
  for (const item of text.toLowerCase().split(separator)) {
    const name = item.trim();
    if (!name)
      continue;
    const bare = name.replace(/^~/, "").replace(/>>$/, "");
    const ascii = bare.endsWith(".*") ? bare : asciiName(bare);
    if (ascii)
      (name.startsWith("~") ? exclude : include).push(name.endsWith(">>") ? `>${ascii}` : ascii);
    else
      odd++;
  }
  return {include, exclude, odd};
}

function parseNetwork(line) {
  const exception = line.startsWith("@@");
  let pattern = exception ? line.slice(2) : line;
  const options = new Map();
  const found = OPTIONS.exec(pattern);
  if (found) {
    pattern = pattern.slice(0, found.index);
    for (const option of splitOptions(found[1])) {
      const at = option.indexOf("=");
      options.set(at < 0 ? option : option.slice(0, at), at < 0 ? true : option.slice(at + 1));
    }
  }
  const regex = EXPRESSION.exec(pattern);
  return {kind: "network", exception, pattern, regex: regex ? regex[1] : null, options, text: line};
}

function parseCosmetic(line, mark) {
  let body = line.slice(mark.index + mark[0].length).trim();
  const type = mark[1] || "";
  const domains = splitDomains(line.slice(0, mark.index), ",");
  let style = null, remove = false;
  const block = /^(.*\S)\s*\{([^{}]*)\}$/.exec(body);
  if (block) {
    body = block[1];
    if (/^\s*remove\s*:\s*true;?\s*$/.test(block[2]))
      remove = true;
    else
      style = block[2].trim();
  }
  return {kind: "cosmetic", exception: type === "@" || type === "@?", type, domains, selector: body, style, remove, text: line};
}

/* Counter-scripts: the two ways the lists write them, +js(name, argument, ...) and name argument; ... */
function parseCounter(line) {
  const call = COUNTER.exec(line), snippets = call ? null : SNIPPET.exec(line);
  if (!call && !snippets)
    return null;
  const domains = splitDomains(line.slice(0, (call || snippets).index), ",");
  if (call)
    return {kind: "counter", exception: Boolean(call[1]), domains, call: call[2], text: line};
  return {kind: "counter", exception: false, domains, snippets: line.slice(snippets.index + 3), text: line};
}

/* A record of a line, or null for a comment, a header or an empty line. */
export function parseLine(raw) {
  const line = raw.trim();
  if (!line || line.startsWith("!") || line.startsWith("[Adblock") || line.startsWith("%include"))
    return null;
  const counter = parseCounter(line);
  if (counter)
    return counter;
  const mark = COSMETIC.exec(line);
  return mark ? parseCosmetic(line, mark) : parseNetwork(line);
}
