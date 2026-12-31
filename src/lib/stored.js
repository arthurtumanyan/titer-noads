/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The lists as they are kept: those of the package, and those of the last signed release that is wholly in use
 * (src/lib/update.js brings it, src/lib/apply.js puts it to work).
 */
import {scoped} from "./cosmetic.js";
import {readOwn} from "./settings.js";

export async function packaged(name) {
  return (await fetch(chrome.runtime.getURL(`data/${name}.json`))).json();
}

/* The parts of a stored release, each under a key of its own, so that what is not needed is not read. */
const KEYS = {rules: "releaseRules", popups: "releasePopups", cosmetic: "releaseCosmetic"};
const groupKey = id => `${KEYS.cosmetic}-${id}`;

export function parted({version, rules, cosmetic: {groups, ...always}, popups, lists}) {
  return {
    release: {version, base: rules.base, lists, groups: Object.keys(groups)}, [KEYS.rules]: rules.lists, [KEYS.popups]: popups, [KEYS.cosmetic]: always,
    ...Object.fromEntries(Object.entries(groups).map(([id, part]) => [groupKey(id), part]))
  };
}

const stored = async key => (await chrome.storage.local.get(key))[key];

/* A stored release belongs to the packaged lists it was made against; a newer plugin drops it. */
export async function storedRelease() {
  const [release, {base}] = await Promise.all([stored("release"), packaged("base")]);
  if (release && release.base !== base) {
    await chrome.storage.local.remove(["release", "shape", ...Object.values(KEYS), ...(release.groups || []).map(groupKey)]);
    return undefined;
  }
  return release;
}

export const storedRules = async () => await storedRelease() && stored(KEYS.rules);

/* The description of YouTube's answers has a place of its own: every page of YouTube reads it before all else. */
export async function storedShape() {
  await storedRelease();
  return stored("shape");
}

/* What hides elements and closes tabs, for the lists that are on: of a stored release, else as packaged; then what a person wrote. */
export async function tablesFor(on) {
  const {groups} = await packaged("base"), used = groups.filter(id => on.includes(id)), own = [(await readOwn())?.table].filter(Boolean).map(table => scoped(table, "own"));
  const parts = (always, tables) => [always, ...tables.map((table, at) => scoped(table, used[at])), ...own];
  if (await storedRelease())
    return {cosmetic: parts(await stored(KEYS.cosmetic), await Promise.all(used.map(groupKey).map(stored))), popups: await stored(KEYS.popups)};
  return {cosmetic: parts(await packaged("cosmetic"), await Promise.all(used.map(id => packaged(`cosmetic-${id}`)))), popups: await packaged("popups")};
}
