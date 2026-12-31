/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The public source comes with a few made-up filters in place of titer's lists. A test that is about the lists themselves is left
 * out there, by the word in their titles, so that a whole list that lost most of its filters still fails it.
 */
import {readFileSync} from "node:fs";

export const wholeLists = {skip: /^! Title: .* \(examples\)$/m.test(readFileSync("lists/malware.txt", "utf8")) && "it is about titer's whole lists"};
