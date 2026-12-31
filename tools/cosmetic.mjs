/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The forms in which the tables of src/lib/tables.js are packaged and released.
 */
import {bloom} from "./bloom.mjs";

/* A part of `tables` with the selectors it names, and no others. */
function alone(selectors, {broad, generic, hosts, lifted, pages}) {
  const numbers = new Map(), own = [];
  const number = id => {
    if (!numbers.has(id))
      numbers.set(id, own.push(selectors[id]) - 1);
    return numbers.get(id);
  };
  const table = from => Object.fromEntries(Object.entries(from).map(([key, ids]) => [key, ids.map(number)]));
  return {broad: broad.map(number), generic: table(generic), hosts: table(hosts), lifted: table(lifted), pages, selectors: own};
}

/*
 * The tables as the plugin keeps them: one for what is always in use and one for each list with a switch, so
 * that a list that is off is never read. A list's own table brings a filter of its ids and classes for the page.
 */
export function separate({selectors, groups, ...main}) {
  return {
    ...alone(selectors, main),
    groups: Object.fromEntries(Object.entries(groups).map(([id, part]) => [id, {...alone(selectors, part), names: bloom(Object.keys(part.generic))}]))
  };
}

/* The same tables with one row of selectors for all, which plugins before 0.5 read. */
export function together({selectors, groups, ...main}) {
  const all = [...selectors];
  const moved = Object.entries(groups).map(([id, {selectors: own, names: _names, ...part}]) => {
    const from = all.length, table = map => Object.fromEntries(Object.entries(map).map(([key, ids]) => [key, ids.map(at => at + from)]));
    all.push(...own);
    return [id, {...part, broad: part.broad.map(at => at + from), generic: table(part.generic), hosts: table(part.hosts), lifted: table(part.lifted)}];
  });
  /* An exception of one part has to name the selector by the number that the other part has for it. */
  const first = new Map(), same = all.map((entry, at) => {
    const key = JSON.stringify(entry);
    return first.has(key) ? first.get(key) : (first.set(key, at), at);
  });
  const renumber = part => Object.fromEntries(Object.entries(part).map(([name, value]) => [name, name === "pages" ? value :
    Array.isArray(value) ? value.map(at => same[at]) : Object.fromEntries(Object.entries(value).map(([key, ids]) => [key, ids.map(at => same[at])]))]));
  return {selectors: all, ...renumber(main), groups: Object.fromEntries(moved.map(([id, part]) => [id, renumber(part)]))};
}
