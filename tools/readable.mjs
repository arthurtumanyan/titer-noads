/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Whether a name in the letters of addresses stands for one in letters of the world. Newer versions of Node take some
 * that do not, and Firefox drops a rule with a hundred thousand names for a single one of them.
 */
import {domainToUnicode} from "node:url";

export const readable = name => !name.includes("xn--") || !/^$|xn--/.test(domainToUnicode(name));

export const hasReadableNames = ({condition}) => ["requestDomains", "initiatorDomains", "excludedRequestDomains", "excludedInitiatorDomains"]
  .every(part => (condition[part] || []).every(readable));
