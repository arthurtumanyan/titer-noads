/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The settings as a file, to keep or to take to another browser. What a file holds is not trusted: only
 * known settings of the right kind are read from it. The answer about sharing numbers
 * is not part of it, nor is the language, nor the address of a router: the settings page asks that address by itself.
 */
import {isSelector} from "./css.js";
import {told} from "./language.js";
import {namesIn} from "./names.js";
import {MAX_HIDDEN, MAX_OFF, MAX_SELECTOR, MAX_SITES} from "./settings.js";

/*
 * In bytes. The bounds of each setting together allow far more than anyone has, so toFile() refuses what
 * would be larger: a file that is written can always be read.
 */
export const MAX_SIZE = 32 << 20;
const FORMAT = 1, SWITCHES = ["youtube", "signal", "noise"];

export function toFile({settings, own}) {
  const {lists, youtube, signal, noise, off, hidden} = settings;
  const text = `${JSON.stringify({plugin: "TiterNoAds", format: FORMAT, lists, youtube, signal, noise, off, hidden, own}, null, 1)}\n`;
  if (new TextEncoder().encode(text).length > MAX_SIZE)
    throw told("Your settings are too large for a settings file. Remove some hidden items or filters.", ["settings_too_large"]);
  return text;
}

const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);
const texts = value => Array.isArray(value) ? value.filter(item => typeof item === "string") : [];

/* {settings, own} of a file; `lists` has the switches that this version knows. */
export function fromFile(text, lists) {
  let file = null;
  try {
    file = JSON.parse(text);
  } catch {
    /* Told below, as for any other file. */
  }
  if (!isObject(file) || file.plugin !== "TiterNoAds" || file.format !== FORMAT)
    throw told("This is not a settings file of TiterNoAds.", ["not_a_file"]);
  const settings = {
    lists: Object.fromEntries(Object.entries(lists).map(([id, on]) => [id, typeof file.lists?.[id] === "boolean" ? file.lists[id] : on])),
    off: namesIn(texts(file.off).join(" ")).slice(0, MAX_OFF),
    hidden: Object.fromEntries(Object.entries(isObject(file.hidden) ? file.hidden : {})
      .map(([site, selectors]) => [namesIn(site)[0], texts(selectors).filter(selector => selector.length <= MAX_SELECTOR && isSelector(selector)).slice(0, MAX_HIDDEN)]).filter(([site, selectors]) => site && selectors.length).slice(0, MAX_SITES))
  };
  for (const name of SWITCHES.filter(key => typeof file[key] === "boolean"))
    settings[name] = file[name];
  return {settings, own: typeof file.own === "string" ? file.own : ""};
}
