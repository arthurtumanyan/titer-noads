/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The filters that name the parameter of an address in which a page that only counts clicks holds the
 * address it leads to (urlskip=?name), as pairs of an expression and the parameter for src/page.js.
 */
import {piecesOf} from "../src/lib/cosmetic.js";

export function skipsOf(filters) {
  return filters.filter(({kind, exception, options}) => kind === "network" && !exception && !options.has("to") && !options.has("domain"))
    .map(({pattern, regex, options}) => ({pattern, regex, name: /^\?([\w-]+)$/.exec(options.get("urlskip"))?.[1]}))
    .filter(({name}) => name)
    .map(({pattern, regex, name}) => [regex ?? piecesOf(pattern).join(".*"), name]);
}
