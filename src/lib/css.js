/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Whether a selector or a style that came from outside is that and nothing more.
 */

/* Texts in quotes and characters after a backslash stand for themselves only. */
const QUOTED = /\\.|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gs;
const TEXTS = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;
const LOADS = /url\(|src\(|image-set\(|image\(|@import/i;

/* An open bracket would take in all that follows it in a style sheet. */
function isClosed(bare) {
  const open = [];
  for (const [sign] of bare.matchAll(/[()[\]]/g)) {
    if (sign === "(" || sign === "[")
      open.push(sign === "(" ? ")" : "]");
    else if (open.pop() !== sign)
      return false;
  }
  return !open.length && !bare.includes("\\");
}

/* An @ outside of quotes would begin a rule of its own, whichever way its name is written. */
export function isSelector(text) {
  const bare = text.replace(QUOTED, "");
  return isClosed(bare) && !/[\n\r\f]/.test(text) && !/[{}"'@]|\/\*/.test(bare) && !LOADS.test(bare);
}

/* Outside of quotes a style has no backslash, which could write the name of a function in another way. */
export const isStyle = text => isSelector(text) && !text.replace(TEXTS, "").includes("\\");
