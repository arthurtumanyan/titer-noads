/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Whether a directory may be emptied for a build. This only answers; it changes nothing.
 */
import {existsSync, lstatSync, readdirSync, realpathSync} from "node:fs";
import {homedir} from "node:os";
import {basename, dirname, join, resolve, sep} from "node:path";

const MADE = ["chrome", "firefox", "titer", "report.json"];

/* Where a path leads to, though its last parts may not be there yet. */
function real(path) {
  return existsSync(path) ? realpathSync(path) : join(real(dirname(path)), basename(path));
}

const holds = (directory, path) => `${path}${sep}`.startsWith(directory.endsWith(sep) ? directory : `${directory}${sep}`);

/* Why not, or "": it has to be a directory of its own that is not there, is empty, or has only what a build makes. */
export function objection(path, repository) {
  if (!path)
    return "no directory for the build is named";
  const out = real(resolve(path)), kept = [repository, homedir(), process.cwd()].map(real).find(place => holds(out, place));
  if (kept)
    return `${out} holds ${kept}`;
  if (!existsSync(out))
    return "";
  if (lstatSync(resolve(path)).isSymbolicLink() || !lstatSync(out).isDirectory())
    return `${path} is no directory of its own`;
  const strange = readdirSync(out).filter(name => !MADE.includes(name));
  return strange.length ? `${out} has what no build made: ${strange.slice(0, 5).join(", ")}` : "";
}
