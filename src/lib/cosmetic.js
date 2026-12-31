/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Answers which selectors a page hides, from the tables that src/lib/tables.js makes.
 */
import {tableKeys} from "./names.js";

/* Each selector is a rule of its own, so one that a browser does not know spoils no other. */
const HIDE = "{display:none!important}";

export const sheet = selectors => selectors.map(selector => `${selector}${HIDE}\n`).join("");

function escapePattern(text) {
  return text.replace(/[.+?${}()[\]\\/]/g, "\\$&");
}

/*
 * The pieces between two * of a pattern with the anchors of network filters, as expressions. As little as possible
 * stands before a name, so that the most is left for the pieces after it.
 */
export function piecesOf(pattern) {
  const [, start, body, end] = /^(\|{0,2})(.*?)(\|?)$/s.exec(pattern);
  const before = {"": "", "|": "^", "||": "^[a-z-]+://(?:[^/?#]+?\\.)??"}[start];
  return `${before}${body.split(/\*+/).map(piece => escapePattern(piece).replaceAll("^", "(?:[^\\w.%-]|$)")).join("*")}${end ? "$" : ""}`.split("*");
}

/* The page exceptions. One expression with many gaps could take minutes to say no, so the pieces go one by one. */
export function pagePattern(pattern) {
  const steps = piecesOf(pattern).map(piece => new RegExp(piece, "gi"));
  return {
    test(url) {
      let from = 0;
      return steps.every(step => {
        step.lastIndex = from;
        const found = step.test(url);
        from = step.lastIndex;
        return found;
      });
    }
  };
}

/* What tells one selector from another, whichever table it is in. */
const mark = entry => typeof entry === "string" ? entry : JSON.stringify(entry);

/*
 * The exceptions for pages in a list speak of the filters it was written with. Those for ads and the languages belong
 * together; each of these lists has only its own, so that a site where the ads' general filters do harm still has its
 * social buttons hidden. A person's own exceptions hold for all.
 */
const APART = ["cookies", "ai", "newsletters", "notices", "social", "chats"], OWN = "own";

export const scoped = (part, id) => id === OWN || APART.includes(id) ? {...part, scope: id} : part;

export class Cosmetic {
  /* `parts` are the table of what is always in use and those of the lists with a switch that are on. */
  constructor(parts) {
    this.parts = parts;
    this.pages = parts.flatMap(({pages, scope}) => pages.map(page => ({pattern: pagePattern(page.pattern), all: page.all, scope})));
    /* A person's own filters may lift a selector on every site; for the lists the build has done that. */
    this.never = new Set(parts.flatMap(({never = [], selectors}) => never.map(id => mark(selectors[id]))));
  }

  /* The selectors under any of the keys in the table `name` of the parts, by their marks. */
  collect(name, keys, parts = this.parts) {
    const found = new Map();
    for (const {[name]: table, selectors} of parts) {
      for (const key of keys) {
        if (Object.hasOwn(table, key))
          table[key].forEach(id => found.set(mark(selectors[id]), selectors[id]));
      }
    }
    return found;
  }

  /* The parts that hide anything on a page, those whose general filters hold there, and whether the ads' own do. */
  partsOn(url) {
    const found = this.pages.filter(page => page.pattern.test(url)), meant = scope => found.filter(page => page.scope === scope || page.scope === OWN);
    const active = this.parts.filter(({scope}) => !meant(scope).some(page => page.all));
    return {active, general: active.filter(({scope}) => !meant(scope).length), ads: !meant(undefined).length};
  }

  /* What a page gets at its start: a style sheet, the entries only a script can carry out and the names to look for. */
  forPage(url, host) {
    const {active, general, ads} = this.partsOn(url), keys = tableKeys(host);
    const found = this.collect("hosts", keys, active), lifted = this.collect("lifted", keys);
    general.forEach(({broad, selectors}) => broad.forEach(id => found.set(mark(selectors[id]), selectors[id])));
    const entries = [...found].filter(([key]) => !lifted.has(key) && !this.never.has(key)).map(([, entry]) => entry);
    const styled = entries.filter(entry => entry.style && entry.steps.length === 1 && entry.steps[0].css);
    return {
      css: sheet(entries.filter(entry => typeof entry === "string")) +
        styled.map(entry => `${entry.steps[0].css}{${entry.style}}`).join("\n"),
      steps: entries.filter(entry => typeof entry !== "string" && !styled.includes(entry)),
      generic: ads, names: general.map(part => part.names).filter(Boolean)
    };
  }

  /* The style sheet for ids and classes a page turned out to have. */
  forTokens(tokens, host, url) {
    const lifted = this.collect("lifted", tableKeys(host));
    return sheet([...this.collect("generic", tokens, this.partsOn(url).general)].filter(([key]) => !lifted.has(key) && !this.never.has(key)).map(([, entry]) => entry));
  }
}
