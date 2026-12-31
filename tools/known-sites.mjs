/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The sites that no list may block as a whole.
 */
import {readFileSync} from "node:fs";

export const knownSites = readFileSync(new URL("../lists/known-sites.txt", import.meta.url), "utf8").split("\n").filter(line => line && !line.startsWith("#"));
