/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Turns the filters a person wrote into rules and a table, by the converter that the lists go through.
 * Only the settings page loads this, and only when the filters are changed; what comes of them is kept.
 */
import {parseLine} from "./filters.js";
import {told} from "./language.js";
import {apart, convertNetwork, mergeRules} from "./network.js";
import {isExpression, isSafeRule} from "./safe.js";
import {MAX_OWN as MAX_RULES} from "./settings.js";
import {CosmeticTables} from "./tables.js";

export {MAX_RULES};

const MAX_HIDING = 5000;

/* Why a line cannot be applied, or "" once its rules or selectors are taken in. */
function take(line, rules, tables) {
  const filter = parseLine(line);
  if (!filter)
    return "";
  if (filter.kind === "counter")
    return "scripts are only taken from the plugin's own lists";
  if (filter.kind === "cosmetic")
    return tables.add(filter) || "";
  const made = convertNetwork(filter);
  made.pages?.forEach(page => tables.addPage(page));
  if (made.rules)
    rules.push(...made.rules);
  return made.rules || made.pages ? "" : made.skipped || "option popup or an exception to a stand-in";
}

/* A regular expression that the browser refuses would take all other rules with it. */
async function refusedExpression({condition}) {
  return Boolean(condition.responseHeaders) || Boolean(condition.regexFilter) && (!isExpression(condition.regexFilter) ||
    !(await chrome.declarativeNetRequest.isRegexSupported({regex: condition.regexFilter, isCaseSensitive: false})).isSupported);
}

/* {rules, table, refused}: `refused` has the lines that cannot be applied, each with the reason. */
export async function convertOwn(text) {
  const rules = [], tables = new CosmeticTables(), refused = [];
  for (const line of text.split("\n").map(part => part.trim()).filter(Boolean)) {
    const mine = [], reason = take(line, mine, tables);
    if (reason)
      refused.push({line, reason});
    else if (!mine.every(isSafeRule))
      refused.push({line, reason: "a rule may only block, allow or restrict"});
    else if ((await Promise.all(mine.map(refusedExpression))).some(Boolean))
      refused.push({line, reason: "the browser refuses this rule"});
    else
      rules.push(...mine);
  }
  const merged = apart(mergeRules(rules));
  if (merged.length > MAX_RULES || tables.selectors.length > MAX_HIDING)
    throw told(`These are ${merged.length} rules and ${tables.selectors.length} selectors; there is room for ${MAX_RULES} and ${MAX_HIDING}.`, ["own_room", merged.length, tables.selectors.length, MAX_RULES, MAX_HIDING]);
  const {selectors, main} = JSON.parse(JSON.stringify({selectors: tables.selectors, main: tables.main}));
  /* A page looks for the ids and classes of the packaged lists only, so the few of these go to every page. */
  const {generic, ...rest} = main;
  return {
    rules: merged, refused,
    table: {selectors, ...rest, broad: [...new Set([...rest.broad, ...Object.values(generic).flat()])], generic: {}, never: [...tables.main.liftedEverywhere]}
  };
}
