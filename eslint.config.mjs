/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import globals from "globals";

const rules = {
  "no-undef": "error", "no-unused-vars": ["error", {args: "all", argsIgnorePattern: "^_", caughtErrors: "all"}],
  "no-unreachable": "error", "prefer-const": "error", "eqeqeq": "error", "no-shadow": "error"
};

export default [
  {ignores: ["build/", "dist/", "node_modules/"]},
  {files: ["src/**/*.js"], languageOptions: {globals: {...globals.browser, chrome: "readonly", __NAMES__: "readonly", __SKIPS__: "readonly", __SHAPE__: "readonly"}}, rules},
  {files: ["tools/**/*.mjs", "tests/**/*.mjs", "*.mjs"], languageOptions: {globals: {...globals.node, chrome: "readonly"}}, rules}
];
