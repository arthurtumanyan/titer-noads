/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Turns the lists' counter-script rules into the tables that src/counter.js takes its orders from.
 */
/* The other names the lists use for the tools of src/counter.js, beside the tools' own names. */
const ALIASES = {
  "set-constant": "set", "trusted-set-constant": "trusted-set", "abort-on-property-read": "aopr", "abort-on-property-write": "aopw",
  "abort-current-script": "acs", "abort-current-inline-script": "acs", acis: "acs", "abort-on-stack-trace": "aost",
  "prevent-setTimeout": "nostif", "no-setTimeout-if": "nostif", "setTimeout-defuser": "nostif", "prevent-setInterval": "nosiif",
  "no-setInterval-if": "nosiif", "setInterval-defuser": "nosiif", "prevent-requestAnimationFrame": "norafif", "no-requestAnimationFrame-if": "norafif",
  "adjust-setTimeout": "nano-stb", "nano-setTimeout-booster": "nano-stb", "adjust-setInterval": "nano-sib", "nano-setInterval-booster": "nano-sib",
  "prevent-addEventListener": "aeld", "addEventListener-defuser": "aeld", "prevent-window-open": "nowoif", "no-window-open-if": "nowoif",
  "window.open-defuser": "nowoif", "prevent-fetch": "no-fetch-if", "prevent-xhr": "no-xhr-if", "prevent-eval-if": "noeval-if",
  "remove-node-text": "rmnt", "replace-node-text": "rpnt", "trusted-replace-node-text": "rpnt", "trusted-rpnt": "rpnt", "remove-attr": "ra", "remove-class": "rc",
  "cookie-remover": "remove-cookie", "trusted-rpfr": "rpfr", "trusted-replace-fetch-response": "rpfr", "trusted-replace-xhr-response": "rpxr",
  "trusted-json-edit": "json-edit", "trusted-json-edit-fetch-response": "json-edit-fetch-response", "trusted-json-edit-xhr-response": "json-edit-xhr-response",
  "trusted-json-edit-fetch-request": "json-edit-fetch-request", "trusted-jsonl-edit-xhr-response": "jsonl-edit-xhr-response",
  "trusted-edit-inbound-object": "edit-inbound-object", "trusted-edit-object-on-setter": "edit-object-on-setter", "trusted-rpot": "trusted-replace-outbound-text",
  "trusted-set-attr": "set-attr", "prevent-refresh": "refresh-defuser", "fuckadblock.js-3.2.0": "nofab", "popads": "popads.net"
};

/*
 * What any list may use: tools that keep a script of the page from something, or give it a value that says nothing. All others can put
 * a text, an address or a script of the list's author into a page.
 */
const PLAIN = new Set(["aopr", "aopw", "acs", "aeld", "nostif", "nosiif", "norafif", "nowoif", "noeval-if", "no-fetch-if", "no-xhr-if", "remove-cookie", "refresh-defuser"]);
const PLAIN_VALUE = /^(?:undefined|null|true|false|yes|''|\[\]|\{\}|emptyArr|emptyObj|noopFunc|trueFunc|falseFunc|throwFunc|-?\d{1,5})?$/;
const isPlain = (name, tool, args) => !name.startsWith("trusted-") && (tool === "set" ? args.length <= 2 && PLAIN_VALUE.test(args[1]) :
  PLAIN.has(tool) && (!/^no-(?:fetch|xhr)-if$|^nowoif$/.test(tool) || args.length <= 1));

/* Whether a person agrees to something is theirs to say: no list may tell a site that they did, only take the question or an answer away. */
const ANSWERS = /^(?:trusted-)?(?:set|set-attr|set-cookie(?:-reload)?|set-(?:local|session)-storage-item|click-element|json-edit.*|json-override)$/;
const ABOUT_CONSENT = /consent|cmplz|gdpr|didomi|onetrust|cookiebot|usercentrics|iubenda|tcf/i;
const TAKES_AWAY = /^(?:false|0|no|off|undefined|null|''|\{\}|\[\]|noopFunc|falseFunc|emptyObj|emptyArr|throwFunc|\$remove\$)?$/;
const agrees = (tool, args) => ANSWERS.test(tool) && ABOUT_CONSENT.test(args.join(" ")) && (/click-element$/.test(tool) || !TAKES_AWAY.test(args[1] ?? ""));

const quoted = text => text.startsWith("/") && text.endsWith("/") ? text : `/${text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}/g`;

/* The names in the second way of writing, with what turns their arguments into those of the tools. */
const SNIPPETS = {
  "abort-on-property-read": ([chain]) => ["aopr", chain],
  "abort-on-property-write": ([chain]) => ["aopw", chain],
  "abort-current-inline-script": ([chain, text = ""]) => ["acs", chain, text],
  "override-property-read": ([chain, value]) => ["set", chain, value === "emptyObj" ? "{}" : value === "" ? "''" : value],
  "prevent-listener": ([type, text = "", elements]) => elements ? ["aeld", type, text, "elements", elements] : ["aeld", type, text],
  "prevent-window-open": (args) => ["nowoif", ...args],
  "cookie-remover": ([name]) => ["remove-cookie", name],
  "json-prune": args => ["json-prune", ...args.slice(0, 2)],
  "json-override": args => ["json-override", ...args],
  "replace-fetch-response": ([text, by = "", needed = ""]) => ["rpfr", text, by, "", "includes", needed],
  "replace-xhr-response": ([text, by = "", needed = ""]) => ["rpxr", text, by, "", "includes", needed],
  "replace-outbound-value": ([chain, text = "", by = ""]) => ["trusted-replace-outbound-text", chain, text, by],
  "replace-argument": ([chain, at, text, by = ""]) => ["trusted-replace-argument", chain, at,
    `repl:${quoted(text).replace(/\/([a-z]*)$/, (_, flags) => `/${by.replaceAll("/", "\\/")}/${flags}`)}`, "condition", text],
  "prevent-element-src-loading": ([name, text]) => ["prevent-src", name, text]
};

/* Arguments between commas; a whole one may stand in quotes, and \, is a comma of its own. */
export function splitCall(text) {
  const args = [];
  let rest = text.trim();
  while (rest) {
    const mark = /^["'`]/.exec(rest)?.[0];
    const whole = mark && new RegExp(`^${mark}((?:[^${mark}\\\\]|\\\\.)*)${mark}\\s*(?:,|$)`, "s").exec(rest);
    const found = whole || /^((?:[^\\,]|\\.)*)(?:,|$)/s.exec(rest);
    if (!found)
      return null;
    const arg = whole ? found[1].replaceAll(`\\${mark}`, mark) : found[1].trim().replaceAll("\\,", ",");
    args.push(arg);
    const ended = found[0].endsWith(",");
    rest = rest.slice(found[0].length).trimStart();
    if (ended && !rest)
      args.push("");
  }
  return args;
}

/* Snippets are written like a shell's commands: words, '...' for a word with blanks, ; between two. */
export function splitSnippets(text) {
  const calls = [[]];
  for (const [part, inQuotes] of text.matchAll(/'((?:[^'\\]|\\.)*)'|(?:[^\s;'\\]|\\.)+|;/gs)) {
    if (part === ";")
      calls.push([]);
    else
      calls.at(-1).push((inQuotes ?? part).replace(/\\(?:u\{([0-9a-f]+)\}|u([0-9a-f]{4})|([nrt])|(.))/gis, (_, wide, code, letter, other) =>
        wide || code ? String.fromCodePoint(parseInt(wide || code, 16)) : letter ? {n: "\n", r: "\r", t: "\t"}[letter] : other));
  }
  return calls.filter(call => call.length);
}

/* The class or text tests among the snippets do what element filters do. */
function elementSelector([name, ...args]) {
  if (name === "hide-if-matches-xpath" && args[0])
    return `:xpath(${args[0]})`;
  if (name === "hide-if-contains" && args.length > 1 && !args.some(arg => arg.includes("^^sh^^")))
    return args[2] && args[2] !== args[1] ? `${args[2]}:has-text(${args[0]}):upward(${args[1]})` : `${args[1]}:has-text(${args[0]})`;
  return null;
}

/*
 * What filters of the lists come to: rules, each [tool, argument, ...], for the names of sites,
 * and element filters as text. `tools` are the names src/counter.js has.
 */
export class CounterTables {
  constructor(tools, spared) {
    this.tools = tools;
    this.spared = spared;
    this.rules = [];
    this.index = new Map();
    this.hosts = new Map();
    this.off = new Map();
    this.offWhole = new Set();
    this.selectors = [];
    this.skipped = new Map();
  }

  skip(reason) {
    this.skipped.set(reason, (this.skipped.get(reason) || 0) + 1);
  }

  number(rule) {
    const key = JSON.stringify(rule);
    if (!this.index.has(key))
      this.index.set(key, this.rules.push(rule) - 1);
    return this.index.get(key);
  }

  static put(map, key, value) {
    if (!map.has(key))
      map.set(key, new Set());
    map.get(key).add(value);
  }

  ruleOf(args, trusted) {
    const name = args[0].replace(/\.js$/, ""), tool = ALIASES[name] || ALIASES[args[0]] || name;
    if (!this.tools.has(tool))
      return this.skip(`counter-script ${name}`);
    while (args.length > 1 && args.at(-1) === "")
      args.pop();
    if (!trusted && !isPlain(name, tool, args.slice(1)))
      return this.skip("counter-script that only a trusted list may use");
    if (agrees(tool, args.slice(1)))
      return this.skip("answer to a question about consent");
    return [tool, ...args.slice(1)];
  }

  add(filter, trusted = true) {
    if (filter.exception && !filter.call.trim()) {
      filter.domains.include.forEach(name => this.offWhole.add(name));
      return;
    }
    const calls = filter.snippets ? splitSnippets(filter.snippets) : [splitCall(filter.call)];
    for (const call of calls) {
      if (!call?.length) {
        this.skip("arguments that cannot be split");
        continue;
      }
      const selector = filter.snippets && elementSelector(call);
      if (selector) {
        this.selectors.push({domains: filter.domains, selector});
        continue;
      }
      if (filter.snippets && !Object.hasOwn(SNIPPETS, call[0])) {
        this.skip(`snippet ${call[0]}`);
        continue;
      }
      const rule = this.ruleOf(filter.snippets ? SNIPPETS[call[0]](call.slice(1)).map(arg => arg ?? "") : call, trusted);
      if (rule)
        this.place(rule, filter);
    }
  }

  place(rule, {exception, domains}) {
    const own = names => names.filter(name => !this.spared.some(host => name === host || name.endsWith(`.${host}`)));
    const include = own(domains.include), id = this.number(rule);
    if (!include.length)
      return this.skip(domains.odd ? "an expression for the name of a site" : domains.include.length ? "sites with a script of their own" : "a rule for every site");
    if (exception)
      include.forEach(name => CounterTables.put(this.off, name, id));
    else
      include.forEach(name => CounterTables.put(this.hosts, name, id));
    domains.exclude.forEach(name => CounterTables.put(this.off, name, id));
    return undefined;
  }

  /*
   * One table for all sites, in the parts that src/counter.js reads one by one: the names, spread by
   * `partOf` over `count` texts, each with the number of its set of rules; the sets, most sites sharing
   * one with others; the rules; and the names a rule does not hold for. `part` sets or rules make a text.
   */
  table({partOf, PART: part}, count) {
    const sets = [], numbers = new Map(), names = Array.from({length: count}, () => []);
    const setOf = ids => {
      const key = ids.join();
      if (!numbers.has(key))
        numbers.set(key, sets.push(ids) - 1);
      return numbers.get(key);
    };
    const listed = [...this.hosts.keys()].filter(host => !this.offWhole.has(host) && !/[\s:]/.test(host)).sort();
    for (const name of listed)
      names[partOf(name, count)].push(`${name}:${setOf([...this.hosts.get(name)].sort((a, b) => a - b))}`);
    const cut = list => Array.from({length: Math.ceil(list.length / part)}, (_, at) => JSON.stringify(list.slice(at * part, (at + 1) * part)));
    return {
      sites: listed.length, names: names.map(found => ` ${found.join(" ")} `), sets: cut(sets), rules: cut(this.rules),
      off: JSON.stringify([...this.off].map(([name, ids]) => [name, [...ids]]))
    };
  }
}

/* A text as JavaScript writes it, in the letters every browser stores in one byte each. */
const literal = text => `'${text.replace(/[\\']/g, "\\$&").replace(/[^\x20-\x7e]/g, letter => `\\u${letter.charCodeAt().toString(16).padStart(4, "0")}`)}'`;

/* The file that hands a table to src/counter.js. A browser reads the inside of a function only when it is called. */
export function tableFile({names, sets, rules, off}) {
  const parts = texts => `[${texts.map(text => `()=>${literal(text)}`).join(",\n")}]`;
  return `titerCounters(${[names, sets, rules].map(parts).join(",\n")},\n()=>${literal(off)});\ndelete self.titerCounters;\n`;
}
