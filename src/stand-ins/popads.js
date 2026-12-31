/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for a seller of pop-ups: its names are taken, so that its own script ends.
 */
for (const name of ["PopAds", "popns"])
  Reflect.defineProperty(window, name, {get: () => ({}), set() {}});
