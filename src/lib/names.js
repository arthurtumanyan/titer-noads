/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Host names as the lists see them.
 */

import {bits, hashes} from "./suffixes.js";

/* The name itself and every name above it: a.b.example, b.example, example. */
export function nameAndParents(host) {
  const names = [];
  for (let at = 0; at >= 0; at = host.indexOf(".", at + 1))
    names.push(at ? host.slice(at + 1) : host);
  return names;
}

/* The keys a host name has in the tables: also with an open ending, google.* for google.co.uk. */
export function tableKeys(host) {
  const names = nameAndParents(host), keys = [...names];
  for (const name of names) {
    const labels = name.split(".");
    for (const drop of [1, 2]) {
      if (labels.length > drop)
        keys.push(`${labels.slice(0, -drop).join(".")}.*`);
    }
  }
  return keys;
}

export function hostOfUrl(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/* What an address can have as its host: a name in the letters of addresses, or numbers. */
export const isHostName = name => /^[\w-]+(?:\.[\w-]+)*$|^\[[\da-f:.]+\]$/.test(name);

let filter;

/* As in tools/bloom.mjs. */
function isListed(name) {
  filter ??= Uint8Array.from(atob(bits), sign => sign.charCodeAt(0));
  for (let seed = 1; seed <= hashes; seed++) {
    let h = seed * 0x9e3779b1 >>> 0;
    for (let i = 0; i < name.length; i++)
      h = Math.imul(h ^ name.charCodeAt(i), 16777619);
    const bit = ((h ^ (h >>> 15)) >>> 0) % (filter.length * 8);
    if (!(filter[bit >> 3] & 1 << (bit & 7)))
      return false;
  }
  return true;
}

/* Whether strangers have sites below a name: com, co.uk, github.io. What is said of such a name is said of all of them. */
export function isEnding(name) {
  if (/^[\d.]+$|^\[/.test(name))
    return false;
  const at = name.indexOf(".");
  return isListed(name) || at > 0 && isListed(`*.${name.slice(at + 1)}`) && !isListed(`!${name}`);
}

/* The host names in what a person typed, one for each site: *.example.com means example.com. The endings of many are none. */
const typedNames = text => [...new Set(text.split(/[\s,;]+/).map(part => hostOfUrl(part.includes("://") ? part : `https://${part.replace(/^\*?\./, "")}`)).filter(isHostName))];

export const namesIn = text => typedNames(text).filter(name => !isEnding(name));

/* What namesIn() leaves out for that, to tell the person. */
export const endingsIn = text => typedNames(text).filter(isEnding);

/*
 * The name under which a site stands in the settings; it takes in all names below it. So www. is left out only where the
 * rest is one site: www.co.uk stays as it is. "" for an ending of many sites.
 */
export function siteOf(url) {
  const host = hostOfUrl(url), rest = host.replace(/^www\./, "");
  if (rest !== host && rest.includes(".") && !isEnding(rest))
    return rest;
  return isEnding(host) ? "" : host;
}

/* Whether `names`, a Set, holds the host name or a name above it. */
export function covers(names, host) {
  return nameAndParents(host).some(name => names.has(name));
}

/*
 * The rule that opens the sites which left a list of names, for the lists that are on. It wins over the blocks of all of them, so
 * it leaves out what one that is on still has: `still` tells by list those of the names, and those below them, that it has.
 */
export function liftOf({rule, still}, lists) {
  const kept = new Set(Object.entries(still).filter(([list]) => lists[list]).flatMap(([, names]) => names));
  const {requestDomains, ...condition} = rule.condition, gone = new Set(requestDomains.filter(name => !kept.has(name)));
  const below = [...kept].filter(name => covers(gone, name));
  return gone.size ? [{...rule, condition: {requestDomains: [...gone], ...below.length ? {excludedRequestDomains: below} : {}, ...condition}}] : [];
}
