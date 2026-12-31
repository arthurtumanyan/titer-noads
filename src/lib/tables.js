/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Turns element hiding filters into the tables that src/lib/cosmetic.js answers pages from. The build does it for
 * the lists, the settings page for a person's own filters.
 */

import {isSoundEntry} from "./safe.js";

/* Browsers know :has(), but not one inside another, and no test of an element's text. */
const BEYOND_CSS = /:(?:-abp-contains|has-text|-abp-has|has|upward|xpath|matches-css(?:-before|-after)?|matches-attr|matches-path|min-text-length|others)\(/;

/* Tests and walks that take one argument, and actions, which end a selector. */
const OPERATORS = /^:(xpath|upward|matches-css(?:-before|-after)?|matches-attr|matches-path|min-text-length|watch-attr)\(/;
const ACTION = /:(style|remove|remove-attr|remove-class)\(((?:[^()]|\([^()]*\))*)\)$/;

/* The index behind the parenthesis that closes the one before `from`, or -1. */
function closing(text, from) {
  let depth = 1, quote = "";
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === "\\")
      i++;
    else if (quote)
      quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'")
      quote = c;
    else if (c === "(")
      depth++;
    else if (c === ")" && !--depth)
      return i + 1;
  }
  return -1;
}

/* A regular expression in the text test may hold unbalanced quotes; it ends at its own slash. */
function closingText(text, from) {
  if (text[from] === "/") {
    const end = /^\/(?:[^\\/]|\\.|\/(?![a-z]*\)))+\/[a-z]*\)/.exec(text.slice(from));
    return end ? from + end[0].length : -1;
  }
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    if (text[i] === "(")
      depth++;
    else if (text[i] === ")" && !--depth)
      return i + 1;
  }
  return -1;
}

/* Splits `.name > a` behind the part that belongs to the element before it. */
function splitCompound(css) {
  let depth = 0;
  for (let i = 0; i < css.length; i++) {
    if ("([".includes(css[i]))
      depth++;
    else if (")]".includes(css[i]))
      depth--;
    else if (!depth && /[\s>+~]/.test(css[i]))
      return [css.slice(0, i), css.slice(i)];
  }
  return [css, ""];
}

/*
 * A selector as steps, each working on the elements of the one before it: {css} finds elements in
 * the document, {also} keeps those that match, {from} goes on by a combinator, {text} keeps those
 * whose text passes, {has} keeps those in which its own steps find something and {not} the
 * others, {xpath} finds nodes from each, {upward} goes that many parents up or to the nearest that
 * matches, {looks}, {attribute} and {longer} test a style, an attribute and the length of the
 * text, {path} the address of the page. A selector that browsers know gives one {css}. Returns
 * null for one that cannot be carried out.
 */
/* "display: none" or "display: /^none/" for a style test, with the pseudo-element it is about. */
function styleTest(name, argument) {
  const found = /^\s*([\w-]+)\s*:\s*(.+?)\s*$/.exec(argument);
  return found && {looks: {of: name.replace(/^matches-css-?/, ""), property: found[1], value: found[2]}};
}

function operatorStep(name, argument) {
  if (name === "xpath")
    return {xpath: argument};
  if (name === "upward")
    return /^\d+$/.test(argument) ? {upward: Number(argument)} : BEYOND_CSS.test(argument) ? null : {upward: argument};
  if (name === "matches-path")
    return {path: argument};
  if (name === "min-text-length")
    return {longer: Number(argument)};
  if (name === "matches-attr") {
    const [key, value = ""] = argument.split(/=(.*)/s).map(part => part.replace(/^"(.*)"$/s, "$1"));
    return {attribute: {key, value}};
  }
  return styleTest(name, argument);
}

export function selectorSteps(selector, inner = false) {
  const steps = [];
  let css = "", i = 0;
  const flush = () => {
    if (!css.trim()) {
      css = "";
      return;
    }
    if (steps.every(step => step.path)) {
      steps.push(inner === "same" ? {also: css.trim()} : inner ? {from: css.trim()} : {css: css.trim()});
    } else {
      const [also, from] = splitCompound(css.trimEnd());
      if (also)
        steps.push({also: `*${also}`});
      if (from)
        steps.push({from});
    }
    css = "";
  };
  while (i < selector.length) {
    const rest = selector.slice(i);
    const text = /^:(?:-abp-contains|has-text)\(/.exec(rest);
    const has = /^:(-abp-has|has|not|if|if-not)\(/.exec(rest);
    const operator = OPERATORS.exec(rest);
    if (operator) {
      const from = i + operator[0].length, asText = operator[1] === "xpath" ? -1 : closingText(selector, from);
      const end = asText < 0 ? closing(selector, from) : asText;
      if (end < 0)
        return null;
      const step = operatorStep(operator[1], selector.slice(from, end - 1).trim());
      if (operator[1] !== "watch-attr") {
        if (!step)
          return null;
        flush();
        steps.push(step);
      }
      i = end;
    } else if (text) {
      const from = i + text[0].length, end = closingText(selector, from);
      if (end < 0)
        return null;
      flush();
      steps.push({text: selector.slice(from, end - 1)});
      i = end;
    } else if (has) {
      const from = i + has[0].length, end = closing(selector, from);
      const content = end < 0 ? "" : selector.slice(from, end - 1).trim();
      const negative = /not$/.test(has[1]);
      if (!content)
        return null;
      const innerSteps = BEYOND_CSS.test(content) ? selectorSteps(content, has[1] === "not" ? "same" : true) : [];
      if (!innerSteps)
        return null;
      if (innerSteps.length > 1 || (innerSteps.length && !innerSteps[0].also)) {
        flush();
        steps.push(negative ? {not: innerSteps} : {has: innerSteps});
      } else {
        css += has[1] === "not" ? `:not(${content})` : negative ? `:not(:has(${content}))` : `:has(${content})`;
      }
      i = end;
    } else {
      css += selector[i++];
    }
  }
  flush();
  return steps;
}

/* The declarations of a filter win over the page's own. */
function important(style) {
  return style.split(";").map(part => part.trim()).filter(Boolean)
    .map(part => /!\s*important$/.test(part) ? part : `${part}!important`).join(";");
}

/* Takes parentheses and attribute tests out, so that what is left names only required parts. */
function outside(selector) {
  let out = "", depth = 0;
  for (const c of selector) {
    if (c === "(" || c === "[")
      depth++;
    if (!depth)
      out += c;
    if (c === ")" || c === "]")
      depth--;
  }
  return out;
}

/* An id or a class every element matching the selector depends on, or null. */
export function tokenOf(selector) {
  if (selector.includes(","))
    return null;
  const found = /[#.](?:[\w-]|\\.|[^\x00-\x7f])+/.exec(outside(selector));
  return found && !found[0].includes("\\") ? found[0] : null;
}

/* A selector that no browser knows, or a part of one that would break a style sheet. */
function refused(selector) {
  return /:-abp-properties\(|^\^|:matches-(?:media|prop)\(|:others\(/.test(selector) || !selector.trim();
}

const breaks = steps => steps.some(step => /[{}]|\/\*/.test(step.css || step.also || step.from || "") || breaks(step.has || step.not || []));

/* What one list, or all that are always in use, say of the selectors. */
class Part {
  constructor() {
    this.generic = new Map();
    this.broad = new Set();
    this.hosts = new Map();
    this.lifted = new Map();
    this.liftedEverywhere = new Set();
    this.pages = [];
  }

  toJSON() {
    const keep = ids => [...ids].filter(id => !this.liftedEverywhere.has(id));
    const table = map => Object.fromEntries([...map].map(([key, ids]) => [key, keep(ids)]).filter(([, ids]) => ids.length));
    return {broad: keep(this.broad), generic: table(this.generic), hosts: table(this.hosts), lifted: table(this.lifted), pages: this.pages};
  }
}

/* A list that can be switched off with all it hides has a part of its own under its id in `groups`. */
export class CosmeticTables {
  constructor() {
    this.selectors = [];
    this.index = new Map();
    this.main = new Part();
    this.groups = new Map();
    this.skipped = new Map();
  }

  part(group) {
    if (!group)
      return this.main;
    if (!this.groups.has(group))
      this.groups.set(group, new Part());
    return this.groups.get(group);
  }

  skip(reason) {
    this.skipped.set(reason, (this.skipped.get(reason) || 0) + 1);
    return reason;
  }

  number(entry) {
    const key = JSON.stringify(entry);
    if (!this.index.has(key))
      this.index.set(key, this.selectors.push(entry) - 1);
    return this.index.get(key);
  }

  static put(map, key, value) {
    if (!map.has(key))
      map.set(key, new Set());
    map.get(key).add(value);
  }

  /* Returns why the filter cannot be carried, or nothing. */
  add(filter, group = "") {
    const part = this.part(group);
    if (!["", "@", "?", "@?"].includes(filter.type))
      return this.skip(`cosmetic type ${filter.type}`);
    const [whole, action = "", argument = ""] = ACTION.exec(filter.selector) || [""];
    const selector = filter.selector.slice(0, filter.selector.length - whole.length);
    const style = action === "style" ? argument : filter.style;
    if (refused(selector) || (style && /[{}<]|url\(|expression|@import/i.test(style)))
      return this.skip("selector or style that is not carried");
    const steps = selectorSteps(selector);
    if (!steps?.length || breaks(steps) || !(steps[0].css || steps[0].xpath || steps[0].path))
      return this.skip("selector that cannot be split");
    const plain = steps.length === 1 && steps[0].css;
    let entry = plain || {steps};
    if (filter.remove || action === "remove")
      entry = {steps, remove: true};
    else if (style)
      entry = {steps, style: important(style)};
    else if (action)
      entry = {steps, [action === "remove-attr" ? "attribute" : "className"]: argument};
    if (!isSoundEntry(entry))
      return this.skip("selector or action that a release may not carry");
    const id = this.number(entry);
    const own = names => names.filter(name => !name.startsWith(">"));
    const include = own(filter.domains.include), exclude = own(filter.domains.exclude);
    if (!include.length && (filter.domains.include.length || filter.domains.odd))
      return this.skip("frames inside a site, or an expression for its name");

    if (filter.exception) {
      if (!include.length)
        part.liftedEverywhere.add(id);
      for (const host of include)
        CosmeticTables.put(part.lifted, host, id);
      return undefined;
    }
    for (const host of exclude)
      CosmeticTables.put(part.lifted, host, id);
    if (include.length) {
      for (const host of include)
        CosmeticTables.put(part.hosts, host, id);
      return undefined;
    }
    if (typeof entry !== "string")
      return this.skip("action or text test on every page");
    const token = tokenOf(entry);
    if (token)
      CosmeticTables.put(part.generic, token, id);
    else
      part.broad.add(id);
    return undefined;
  }

  addPage(page, group = "") {
    this.part(group).pages.push(page);
  }

  toJSON() {
    return {selectors: this.selectors, ...this.main.toJSON(), groups: Object.fromEntries([...this.groups].map(([id, part]) => [id, part.toJSON()]))};
  }
}
