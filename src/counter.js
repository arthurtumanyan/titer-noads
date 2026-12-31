/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The counter-scripts: small changes to what a page's own scripts see, by which a site's test for
 * an ad blocker, its pop-ups or its ads come to nothing. Runs in the page's world before its
 * scripts. This file only gives the tools; the table the build makes (tools/counters.mjs) runs
 * right after it and names which of them a site gets. Its one global name goes before the page's
 * first script runs.
 * Names and arguments are those that the filter lists use.
 */
(() => {
  "use strict";

  const {apply, construct, defineProperty, get: getProperty, getOwnPropertyDescriptor, getPrototypeOf} = Reflect;
  const {parse, stringify} = JSON;
  const NativeError = Error, NativeResponse = Response, setTimer = setTimeout, stopTimer = clearTimeout;
  const nativeSourceOf = Function.prototype.toString;
  const DAY_S = 86400, CLICK_TIMEOUT_MS = 10000, BODY_LIMIT = 500000;
  /* So many sets or rules are in one part of the table. */
  const PART = 32;
  const noop = () => undefined;
  const isObject = value => value !== null && (typeof value === "object" || typeof value === "function");

  /* ---- patterns ---- */

  /* A part of a text or /an expression/, turned round by a leading `!`. No pattern passes all. */
  function matcher(pattern) {
    if (!pattern)
      return () => true;
    if (pattern.length > 1 && pattern[0] === "!") {
      const inner = matcher(pattern.slice(1));
      return text => !inner(text);
    }
    const found = /^\/(.+)\/([dimsu]*)$/s.exec(pattern);
    if (!found)
      return text => text.includes(pattern);
    try {
      const expression = new RegExp(found[1], found[2]);
      return text => expression.test(text);
    } catch {
      return () => false;
    }
  }

  /* What is to be replaced: every place a text stands at, or an expression with its own flags. */
  function searcher(pattern) {
    const found = /^\/(.+)\/([dgimsuy]*)$/s.exec(pattern);
    if (found)
      return new RegExp(found[1], found[2]);
    return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
  }

  /* Named arguments behind the fixed ones: name, value, name, value. */
  function named(list) {
    const found = {};
    for (let i = 0; i + 1 < list.length; i += 2)
      found[list[i]] = list[i + 1];
    return found;
  }

  function delayMatcher(text = "") {
    const range = /^(!?)(\d*)(-?)(\d*)$/.exec(text.trim());
    if (!text.trim() || !range)
      return () => true;
    const [, not, from, dash, to] = range;
    const low = from ? Number(from) : 0, high = dash ? (to ? Number(to) : Infinity) : low;
    return delay => (delay >= low && delay <= high) !== Boolean(not);
  }

  /* Conditions on a request, all of which must hold: patterns for its address, or name:pattern. */
  function requestMatcher(text = "") {
    const tests = text.split(/\s+(?=\S)/).filter(Boolean).map(part => {
      const field = /^(url|method|mode|credentials|cache|redirect|referrer|referrerPolicy|integrity|body):(.+)$/.exec(part);
      return field ? [field[1], matcher(field[2])] : ["url", matcher(part === "*" ? "" : part)];
    });
    return request => tests.every(([name, test]) => test(String(request[name] ?? "")));
  }

  function sourceOf(value) {
    if (typeof value === "function")
      return apply(nativeSourceOf, value, []);
    return isObject(value) && typeof value.handleEvent === "function" ? sourceOf(value.handleEvent) : String(value);
  }

  /* ---- stack traces ---- */

  function frames() {
    const limit = NativeError.stackTraceLimit;
    NativeError.stackTraceLimit = 40;
    const {stack} = new NativeError();
    NativeError.stackTraceLimit = limit;
    return stack.split("\n").map(line => /^\s*(?:at (?:(.*?) \()?|(.*?)@)(.*?)(?::(\d+))?(?::\d+)?\)?$/.exec(line)).filter(Boolean);
  }

  const OWN_FILE = frames()[0]?.[3] || "";

  /* One line for each caller: its name, the address of its script and the line in it. */
  function stackText() {
    const page = location.href.replace(/#.*$/, "");
    const lines = frames().filter(frame => frame[3] !== OWN_FILE).map(([, name, other, file, line]) => {
      const where = file.replace(/#.*$/, "") === page ? "inlineScript" : file.replace(/^<anonymous>$|^.* line \d+ > .*$/, "injectedScript");
      return `${name || other || ""} ${where}:${line || 0}:1`.trim();
    });
    return [`stackDepth:${lines.length}`, ...lines].join("\t");
  }

  /* ---- ending a script ---- */

  /* The error carries a mark of this page only, and is kept from the page's own error report. */
  const MARK = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  let quiet = false;

  function abort() {
    if (!quiet) {
      quiet = true;
      addEventListener("error", event => {
        if (String(event.error?.message ?? event.message).includes(MARK)) {
          event.stopImmediatePropagation();
          event.preventDefault();
        }
      }, true);
    }
    throw new ReferenceError(MARK);
  }

  /* ---- properties ---- */

  function describe(owner, key) {
    for (let at = owner; at !== null; at = getPrototypeOf(at)) {
      const found = getOwnPropertyDescriptor(at, key);
      if (found)
        return found;
    }
    return undefined;
  }

  function whenParsed(action, state = "interactive") {
    const reached = () => document.readyState === "complete" || document.readyState === state;
    if (reached())
      action();
    else
      addEventListener(state === "complete" ? "load" : "DOMContentLoaded", () => action(), {once: true, capture: true});
  }

  /*
   * Finds the object that holds the last name of a chain such as a.b.c and hands it to `install`,
   * as soon as the page has made it and each time the page puts another in its place. What a chain
   * puts on Object.prototype is not listed when a page goes through the names of an object, and a
   * value given to one object stays with that object.
   */
  function onChain(chain, install, owner = window) {
    const at = chain.indexOf(".");
    if (at < 0) {
      install(owner, chain);
      return;
    }
    const name = chain.slice(0, at), rest = chain.slice(at + 1);
    if (owner === window && (name === "window" || name === "self")) {
      onChain(rest, install);
      return;
    }
    const value = owner[name];
    if (isObject(value)) {
      onChain(rest, install, value);
      return;
    }
    const own = getOwnPropertyDescriptor(owner, name);
    if (!own && describe(owner, name)) {
      /* document.body and its like: the browser fills them in while it reads the page. */
      if (document.readyState === "loading")
        whenParsed(() => isObject(owner[name]) && onChain(rest, install, owner[name]));
      return;
    }
    if (own && !own.configurable)
      return;
    let held = value;
    defineProperty(owner, name, {
      configurable: true, enumerable: owner !== Object.prototype,
      get: () => own?.get ? apply(own.get, owner, []) : held,
      set(next) {
        if (own?.set)
          apply(own.set, owner, [next]);
        else if (this !== owner && isObject(this))
          defineProperty(this, name, {value: next, configurable: true, enumerable: true, writable: true});
        else
          held = next;
        if (isObject(next))
          onChain(rest, install, next);
      }
    });
  }

  /*
   * Puts `reading` and `writing` in front of a property. Each gets the way on as its argument, and
   * may throw, or answer something else. Returns false where the page's object is sealed.
   */
  function guard(owner, key, {reading = next => next(), writing = (next, value) => next(value), firm = false}) {
    if (getOwnPropertyDescriptor(owner, key)?.configurable === false)
      return false;
    const found = describe(owner, key);
    let value = found && !found.get && !found.set ? found.value : undefined;
    return defineProperty(owner, key, {
      configurable: !firm, enumerable: found?.enumerable ?? owner !== Object.prototype,
      get() {
        return reading(() => found?.get ? apply(found.get, this, []) : value);
      },
      set(next) {
        writing(given => {
          if (found?.set)
            apply(found.set, this, [given]);
          else if (this !== owner && isObject(this))
            defineProperty(this, key, {value: given, configurable: true, enumerable: true, writable: true});
          else
            value = given;
        }, next);
      }
    });
  }

  /*
   * Puts `handle` in front of a function, called with new or without. It gets {self, args, fresh}
   * and the way on. A Proxy keeps the function's name, length and source text as they were.
   */
  function wrap(chain, handle) {
    /* A tool may use the very function it changes (RegExp.prototype.test), and then gets the browser's own. */
    let deciding = false;
    const during = (state, work) => {
      const before = deciding;
      deciding = state;
      try {
        return work();
      } finally {
        deciding = before;
      }
    };
    const run = (call, native) => deciding ? native(call) : during(true, () => handle(call, changed => during(false, () => native(changed))));
    const proxy = target => new Proxy(target, {
      apply: (_, self, args) => run({self, args, fresh: false}, call => apply(target, call.self, call.args)),
      construct: (_, args, maker) => run({self: null, args, fresh: true}, call => construct(target, call.args, maker))
    });
    onChain(chain, (owner, key) => {
      const found = describe(owner, key);
      if (typeof found?.value === "function") {
        if (getOwnPropertyDescriptor(owner, key)?.configurable !== false)
          defineProperty(owner, key, {...found, value: proxy(found.value)});
      } else if (!found) {
        const made = new WeakMap();
        guard(owner, key, {reading(next) {
          const value = next();
          if (typeof value !== "function")
            return value;
          if (!made.has(value))
            made.set(value, proxy(value));
          return made.get(value);
        }});
      }
    });
  }

  /* ---- values ---- */

  const NAMED_VALUES = {
    undefined: () => undefined, null: () => null, true: () => true, false: () => false, "": () => "", "''": () => "",
    "[]": () => [], emptyArr: () => [], "{}": () => ({}), emptyObj: () => ({}), noopFunc: () => () => undefined,
    trueFunc: () => () => true, falseFunc: () => () => false, throwFunc: () => () => { throw new NativeError(); }, yes: () => "yes"
  };

  /* A value as the lists write it; `free` also takes a text or json:... */
  function valueOf(text, free) {
    if (Object.hasOwn(NAMED_VALUES, text))
      return NAMED_VALUES[text]();
    if (/^-?\d+(?:\.\d+)?$/.test(text) && !free)
      return Number(text);
    if (text.startsWith("json:"))
      return parse(text.slice(5));
    if (free && /^\{.*\}$/s.test(text))
      return parse(text).value;
    return free ? text : NAMED_VALUES;
  }

  function setConstant(chain, text, rest, free) {
    const {as = "", runAt = "1"} = named(rest);
    let value;
    try {
      value = valueOf(text, free);
    } catch {
      return;
    }
    if (value === NAMED_VALUES)
      return;
    const plain = value;
    if (as === "function")
      value = () => plain;
    else if (as === "callback")
      value = () => () => plain;
    else if (as === "resolved")
      value = Promise.resolve(plain);
    else if (as === "rejected")
      value = Promise.reject(plain);
    const alike = other => value === undefined || value === null || other === undefined || other === null || typeof other === typeof value;
    const install = () => onChain(chain, (owner, key) => {
      let given = false, page;
      if (!alike(owner[key]))
        return;
      guard(owner, key, {
        firm: true,
        reading: () => given ? page : value,
        writing(keep, next) {
          if (owner === Object.prototype) {
            if (!alike(next))
              keep(next);
            return;
          }
          given = !alike(next);
          page = next;
        }
      });
    });
    if (/^(?:interactive|end|2)$/.test(runAt))
      whenParsed(install);
    else if (/^(?:complete|idle|3)$/.test(runAt))
      whenParsed(install, "complete");
    else
      install();
  }

  /* ---- paths into data ---- */

  /*
   * The older notation, a list of a.b.c: [] and * go through all entries, [-] and {-} take away the
   * entry itself in which the rest of the path is found.
   */
  function holders(root, path) {
    const names = path.split(".");
    let found = [{owner: root, chain: []}];
    names.slice(0, -1).forEach((name, i) => {
      if (name === "[-]" || name === "{-}") {
        const rest = names.slice(i + 1).join(".");
        found = found.flatMap(({owner}) => isObject(owner) ? Object.keys(owner).filter(key => isObject(owner[key]) && present(owner[key], rest))
          .map(key => ({owner, key, done: true})) : []);
      } else {
        found = found.flatMap(entry => {
          if (entry.done || !isObject(entry.owner))
            return entry.done ? [entry] : [];
          const keys = name === "[]" || name === "*" ? Object.keys(entry.owner) : name in entry.owner ? [name] : [];
          return keys.map(key => ({owner: entry.owner[key]}));
        });
      }
    });
    const last = names.at(-1);
    return found.flatMap(({owner, key, done}) => {
      if (done)
        return [{owner, key}];
      if (!isObject(owner))
        return [];
      return (last === "*" || last === "[]" ? Object.keys(owner) : last in owner ? [last] : []).map(name => ({owner, key: name}));
    });
  }

  function present(root, path) {
    return holders(root, path).length > 0;
  }

  function removeFrom(places) {
    /* From the back, so that the numbers of the entries before stay right. */
    for (const {owner, key} of places.reverse()) {
      if (Array.isArray(owner))
        owner.splice(Number(key), 1);
      else
        delete owner[key];
    }
  }

  function pruner(prune = "", needed = "") {
    const paths = prune.split(/\s+/).filter(Boolean), needs = needed.split(/\s+/).filter(Boolean);
    return root => {
      if (!isObject(root) || !paths.length || !needs.every(path => present(root, path)))
        return false;
      const places = paths.map(path => holders(root, path)).filter(found => found.length);
      places.forEach(removeFrom);
      return places.length > 0;
    };
  }

  /* Reads one step of a JSONPath from `text` and returns it with what is left. */
  function readStep(text) {
    const name = /^(?:\/((?:[^\\/]|\\.)+)\/|(\*)|([\w$-]+)(?![\w$-]))/.exec(text);
    if (name)
      return [name[1] ? {test: new RegExp(name[1])} : name[2] ? {all: true} : {keys: [name[3]]}, text.slice(name[0].length)];
    if (text[0] !== "[")
      throw new SyntaxError(text);
    let depth = 0, quote = "", end = -1;
    for (let i = 0; i < text.length && end < 0; i++) {
      if (text[i] === "\\")
        i++;
      else if (quote)
        quote = text[i] === quote ? "" : quote;
      else if (/["'/]/.test(text[i]))
        quote = text[i];
      else if (text[i] === "[")
        depth++;
      else if (text[i] === "]" && !--depth)
        end = i;
    }
    if (end < 0)
      throw new SyntaxError(text);
    const body = text.slice(1, end), left = text.slice(end + 1);
    if (body[0] === "?") {
      /* `?@.a` keeps the entries of what was found so far, the older `?.a` keeps that itself. */
      const entries = body[1] === "@", found = /^(.*?)(?:(==|!=|<=|>=|\^=|\$=|\*=|=(?=\/)|<|>)(.*))?$/s.exec(body.slice(entries ? 2 : 1));
      const value = found[2] === "=" ? new RegExp(found[3].slice(1, -1)) : found[2] ? parse(found[3].replace(/^'(.*)'$/s, "\"$1\"")) : undefined;
      return [{entries, where: readSteps(found[1])[0], operator: found[2], value}, left];
    }
    if (body === "*")
      return [{all: true}, left];
    if (body[0] === "/")
      return [{test: new RegExp(body.slice(1, -1))}, left];
    return [{keys: body.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+/g).map(key => key.replace(/^(["'])(.*)\1$/s, "$2"))}, left];
  }

  function readSteps(text) {
    const steps = [];
    let rest = text.replace(/^[$@]/, "");
    while (/^(?:\.|\[)/.test(rest)) {
      const deep = rest.startsWith("..");
      const [step, left] = readStep(rest.replace(/^\.+/, ""));
      steps.push({...step, deep});
      rest = left;
    }
    return [steps, rest];
  }

  const COMPARE = {
    "==": (a, b) => a === b, "!=": (a, b) => a !== b, "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b,
    ">=": (a, b) => a >= b, "^=": (a, b) => String(a).startsWith(b), "$=": (a, b) => String(a).endsWith(b),
    "*=": (a, b) => String(a).includes(b), "=": (a, b) => b.test(String(a))
  };

  const passes = (step, value) => lookUp(step.where, value).some(place => !step.operator || COMPARE[step.operator](place.owner[place.key], step.value));

  function lookUp(steps, root) {
    let places = [{owner: {root}, key: "root"}];
    for (const step of steps) {
      const next = [];
      const visit = place => {
        const value = place.owner[place.key];
        const entries = isObject(value) ? Object.keys(value).map(key => ({owner: value, key})) : [];
        if (step.where && !step.entries)
          next.push(...passes(step, value) ? [place] : []);
        else if (step.where)
          next.push(...entries.filter(({owner, key}) => passes(step, owner[key])));
        else if (step.keys && isObject(value))
          next.push(...step.keys.map(key => Array.isArray(value) && key < 0 ? String(value.length + Number(key)) : key).filter(key => key in value).map(key => ({owner: value, key})));
        else if (!step.keys)
          next.push(...step.test ? entries.filter(({key}) => step.test.test(key)) : entries);
        if (step.deep)
          entries.forEach(visit);
      };
      places.forEach(visit);
      places = next;
    }
    return places;
  }

  /*
   * An edit by JSONPath as the lists write it: what the path finds is removed, or gets the value
   * behind `=`, or the properties behind `+=`. Paths before the last, divided by `;`, say how
   * often something has to be there. Returns a function that says whether it changed anything.
   */
  function editor(text) {
    const queries = text.replace(/^v2:/, "").split(/;(?=\$)/).map(query => {
      const [steps, rest] = readSteps(query.startsWith("$") || /^[.[]/.test(query) ? query : `.${query}`);
      return {steps, rest};
    });
    const {steps, rest} = queries.pop();
    const needs = queries.map(query => {
      const [, low, comma, high] = /^\{(\d*)(,?)(\d*)\}$/.exec(query.rest) || [null, "1", ",", ""];
      return {steps: query.steps, low: Number(low || 0), high: comma ? Number(high || Infinity) : Number(low)};
    });
    const action = /^(\+?=)(.+)$/s.exec(rest);
    if (rest && !action)
      throw new SyntaxError(rest);
    const change = action?.[2].startsWith("repl(") ? parse(action[2].slice(5, -1)) : null;
    const value = action && !change ? parse(action[2]) : undefined;
    return root => {
      if (!isObject(root) || !needs.every(need => {
        const {length} = lookUp(need.steps, root);
        return length >= need.low && length <= need.high;
      }))
        return false;
      const places = lookUp(steps, root).filter(({key}) => action || key !== "root");
      if (!action) {
        removeFrom(places);
      } else {
        for (const {owner, key} of places) {
          if (change)
            owner[key] = String(owner[key]).replace(change.regex ? searcher(/^\//.test(change.regex) ? change.regex : `/${change.regex}/`) : change.pattern, change.replacement);
          else if (action[1] === "=")
            owner[key] = isObject(value) ? parse(stringify(value)) : value;
          else if (isObject(owner[key]))
            Object.assign(owner[key], value);
        }
      }
      return places.length > 0;
    };
  }

  /* ---- answers from the network ---- */

  function requestOf(args) {
    const [target, init] = args;
    const request = typeof Request === "function" && target instanceof Request ? target : null;
    const from = name => init?.[name] ?? request?.[name];
    return {
      url: request ? request.url : String(target), method: from("method") || "GET", mode: from("mode"), credentials: from("credentials"),
      cache: from("cache"), redirect: from("redirect"), referrer: from("referrer"), referrerPolicy: from("referrerPolicy"),
      integrity: from("integrity"), body: typeof init?.body === "string" ? init.body : ""
    };
  }

  function randomText(length) {
    let text = "";
    while (text.length < length)
      text += Math.random().toString(36).slice(2);
    return text.slice(0, length);
  }

  /* The body of a made-up answer. Words in place of a file make a script that does nothing. */
  function madeBody(directive = "", free = false) {
    const length = /^length:(\d+)(?:-(\d+))?$/.exec(directive);
    if (length) {
      const low = Number(length[1]), high = Number(length[2] || low);
      return randomText(Math.min(low + Math.floor(Math.random() * (high - low + 1)), BODY_LIMIT));
    }
    if (directive === "true")
      return randomText(10);
    const fixed = {"": "", emptyStr: "", emptyObj: "{}", emptyArr: "[]"};
    if (Object.hasOwn(fixed, directive))
      return fixed[directive];
    if (directive.startsWith("war:"))
      return "(function(){\"use strict\";})();";
    if (free && directive.startsWith("join:")) {
      const mark = directive.slice(5, 7);
      return directive.slice(7).split(mark).map(part => madeBody(part, true)).join("");
    }
    return free ? directive : "";
  }

  function dress(response, facts) {
    for (const [name, value] of Object.entries(facts))
      defineProperty(response, name, {value, configurable: true});
    return response;
  }

  function preventFetch(conditions, directive, kind = "", free = false) {
    if (!conditions)
      return;
    const test = requestMatcher(conditions);
    wrap("fetch", (call, next) => {
      const request = requestOf(call.args);
      if (!test(request))
        return next(call);
      let facts = {};
      try {
        facts = kind.startsWith("{") ? parse(kind) : kind ? {type: kind} : {};
      } catch {
        facts = {};
      }
      const {type = request.mode === "no-cors" ? "opaque" : "basic", ...others} = facts;
      const hidden = type === "opaque" ? {ok: false, status: 0, statusText: ""} : {ok: true};
      return Promise.resolve(dress(new NativeResponse(type === "opaque" ? null : madeBody(directive, free), {status: 200, statusText: "OK"}),
        {url: type === "opaque" ? "" : new URL(request.url, location.href).href, type, ...hidden, ...others}));
    });
  }

  /* `edit` gets the text of an answer and returns it changed, or the same. */
  function alterFetch(test, edit) {
    wrap("fetch", (call, next) => {
      const request = requestOf(call.args), answer = next(call);
      if (!test(request))
        return answer;
      return answer.then(response => response.type === "opaque" ? response : response.clone().text().then(text => {
        const changed = edit(text);
        if (changed === text)
          return response;
        const {status, statusText, headers, url, type, redirected} = response;
        return dress(new NativeResponse(changed, {status, statusText, headers}), {url, type, redirected});
      }).catch(() => response));
    });
  }

  const xhrFacts = new WeakMap();

  /* Notes the address of each XMLHttpRequest; `opened` may then prepare the object. */
  function onXhr(opened) {
    wrap("XMLHttpRequest.prototype.open", (call, next) => {
      const [method, url] = call.args;
      const request = {method: String(method), url: String(url)};
      xhrFacts.set(call.self, request);
      opened(call.self, request);
      return next(call);
    });
  }

  function preventXhr(conditions, directive, free = false) {
    if (!conditions)
      return;
    const test = requestMatcher(conditions), stopped = new WeakSet();
    onXhr((xhr, request) => test(request) ? stopped.add(xhr) : stopped.delete(xhr));
    wrap("XMLHttpRequest.prototype.send", (call, next) => {
      const xhr = call.self;
      if (!stopped.has(xhr))
        return next(call);
      const {url} = xhrFacts.get(xhr), text = madeBody(directive, free);
      const bodies = {
        "": () => text, text: () => text, arraybuffer: () => new TextEncoder().encode(text).buffer, blob: () => new Blob([text]),
        json: () => { try { return parse(text); } catch { return null; } },
        document: () => new DOMParser().parseFromString(text, "text/html")
      };
      const response = bodies[xhr.responseType]();
      const facts = {readyState: 4, status: 200, statusText: "OK", responseURL: new URL(url, location.href).href, response};
      if (/^(?:text)?$/.test(xhr.responseType))
        facts.responseText = text;
      setTimer(() => {
        dress(xhr, facts);
        for (const name of ["readystatechange", "load", "loadend"])
          xhr.dispatchEvent(name === "readystatechange" ? new Event(name) : new ProgressEvent(name, {loaded: text.length, total: text.length}));
      }, 1);
      return undefined;
    });
  }

  function alterXhr(test, edit) {
    const {get: readResponse} = getOwnPropertyDescriptor(XMLHttpRequest.prototype, "response");
    const {get: readText} = getOwnPropertyDescriptor(XMLHttpRequest.prototype, "responseText");
    onXhr((xhr, request) => {
      if (!test(request))
        return;
      let seen = null, made = null;
      const answer = raw => {
        if (xhr.readyState !== 4 || raw === seen)
          return xhr.readyState === 4 ? made : raw;
        seen = raw;
        made = raw;
        try {
          if (typeof raw === "string")
            made = edit(raw);
          else if (xhr.responseType === "json" && isObject(raw))
            made = parse(edit(stringify(raw)));
          else if (raw instanceof ArrayBuffer)
            made = alterBytes(raw, edit);
        } catch {
          made = raw;
        }
        return made;
      };
      defineProperty(xhr, "response", {configurable: true, get: () => answer(apply(readResponse, xhr, []))});
      defineProperty(xhr, "responseText", {configurable: true, get: () => answer(apply(readText, xhr, []))});
    });
  }

  function alterBytes(bytes, edit) {
    const text = new TextDecoder().decode(bytes), changed = edit(text);
    return changed === text ? bytes : new TextEncoder().encode(changed).buffer;
  }

  /* An edit of data as an edit of its text; `lines` for one piece of data on each line. */
  function editText(change, lines = false) {
    const one = text => {
      try {
        const data = parse(text);
        return change(data) ? stringify(data) : text;
      } catch {
        return text;
      }
    };
    return lines ? text => text.split("\n").map(one).join("\n") : one;
  }

  function editXml(selector, needed = "") {
    const find = (root, query) => {
      const path = /^xpath\((.+)\)$/s.exec(query);
      if (!path)
        return [...root.querySelectorAll(query)];
      const found = root.evaluate(path[1], root, null, 7, null);
      return Array.from({length: found.snapshotLength}, (_, i) => found.snapshotItem(i));
    };
    return text => {
      if (!/^\s*</.test(text))
        return text;
      const root = new DOMParser().parseFromString(text, "text/xml");
      if (root.querySelector("parsererror") || (needed && !find(root, needed).length))
        return text;
      const nodes = find(root, selector);
      nodes.forEach(node => node.ownerElement ? node.ownerElement.removeAttributeNode(node) : node.remove());
      return nodes.length ? new XMLSerializer().serializeToString(root) : text;
    };
  }

  /* Takes ad segments out of a playlist: a segment is its #EXTINF line and all up to its address. */
  function editPlaylist(pattern) {
    const whole = /^\/.+\/[a-z]*m[a-z]*$/s.test(pattern);
    return text => {
      if (!/^\s*#EXTM3U/.test(text))
        return text;
      if (whole)
        return text.replace(searcher(pattern), "");
      const test = matcher(pattern), out = [];
      let segment = [];
      for (const line of text.split("\n")) {
        segment.push(line);
        if (line.startsWith("#EXTINF") || (line.startsWith("#") && segment.some(part => part.startsWith("#EXTINF"))))
          continue;
        if (!segment.some(part => part.startsWith("#EXTINF")) || !test(segment.join("\n")))
          out.push(...segment);
        segment = [];
      }
      return [...out, ...segment].join("\n");
    };
  }

  /* An edit for whatever comes out of JSON.parse() and Response.json(). */
  function alterJson(change, textTest) {
    wrap("JSON.parse", (call, next) => {
      const data = next(call);
      if (isObject(data) && (!textTest || textTest(String(call.args[0]))))
        change(data);
      return data;
    });
    wrap("Response.prototype.json", (call, next) => next(call).then(data => {
      if (isObject(data) && (!textTest || textTest(stringify(data))))
        change(data);
      return data;
    }));
  }

  /* ---- the page's elements ---- */

  function watchTree(action, options = {}) {
    const observer = new MutationObserver(records => action(records.flatMap(record => [...record.addedNodes]), observer));
    observer.observe(document, {childList: true, subtree: true, ...options});
    return observer;
  }

  /* Does `change` to each element a selector finds: once the page is read, or as `when` says. */
  function onElements(selector, change, when = "") {
    const run = () => {
      try {
        document.querySelectorAll(selector).forEach(change);
      } catch {
        /* A selector this browser does not know finds nothing. */
      }
    };
    const start = () => {
      run();
      if (/\bstay\b/.test(when)) {
        let waiting = false;
        watchTree(() => {
          if (waiting)
            return;
          waiting = true;
          requestAnimationFrame(() => {
            waiting = false;
            run();
          });
        }, {attributes: true});
      }
    };
    if (/\basap\b/.test(when)) {
      const observer = watchTree(run);
      whenParsed(() => {
        observer.disconnect();
        run();
      });
      start();
    } else {
      whenParsed(start, /\bcomplete\b/.test(when) ? "complete" : "interactive");
    }
  }

  let policy = null;

  /* A page may demand that the text of scripts comes from a policy it can name. */
  function putText(node, text) {
    try {
      node.textContent = text;
    } catch {
      try {
        policy ??= trustedTypes.createPolicy(randomText(8), {createScript: given => given});
        node.textContent = policy.createScript(text);
      } catch {
        node.remove();
      }
    }
  }

  /* Changes the text of nodes as the browser reads them, before it runs them. */
  function editNodeText(nodeName, pattern, replacement, rest) {
    const options = named(rest);
    const nameTest = /^\/.+\/$/.test(nodeName) ? matcher(nodeName) : given => given === nodeName.toLowerCase();
    const includes = matcher(options.includes ?? options.condition), excludes = options.excludes ? matcher(options.excludes) : () => false;
    const test = matcher(pattern), search = replacement === null ? null : searcher(pattern);
    let left = Number(options.sedCount || 0) || Infinity;
    const handle = node => {
      if (left <= 0 || !nameTest(node.nodeName.toLowerCase()) || node === document.currentScript)
        return;
      const text = node.textContent;
      if (!test(text) || !includes(text) || excludes(text))
        return;
      const changed = search ? text.replace(search, replacement) : "";
      if (changed !== text) {
        putText(node, changed);
        left--;
      }
    };
    const observer = watchTree(nodes => nodes.forEach(handle));
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    while (walker.nextNode())
      handle(walker.currentNode);
    if (!options.stay)
      whenParsed(() => setTimer(() => observer.disconnect(), Number(options.quitAfter || 0)));
  }

  /* ---- cookies and storage ---- */

  const PLAIN_WORDS = /^(?:|''|""|\{\}|\[\]|undefined|null|true|false|t|f|on|off|y|n|yes|no|ok|necessary|required|(?:un)?set|approved?|disapproved?|accept(?:ed)?|reject(?:ed)?|allow(?:ed)?|den(?:y|ied)|disallow(?:ed)?|enabled?|disabled?|dismiss(?:ed)?|close[d]?|hidden?|hide|essential|nonessential|checked|unchecked|forbidden|forever|emptyarr|emptyobj|-?\d{1,5})$/i;

  function datedValue(text) {
    const now = new Date();
    return text.replaceAll("$now$", String(now.getTime())).replaceAll("$currentDate$", now.toUTCString()).replaceAll("$currentISODate$", now.toISOString());
  }

  function setCookie(name, given, {free = false, maxAge = "", path = "", reload = false, rest = []}) {
    if (!free && !PLAIN_WORDS.test(given))
      return;
    const value = free ? datedValue(given) : given.replace(/^(''|"")$/, "");
    const encoded = name.includes("=") || /[;\s]/.test(name) ? encodeURIComponent(name) : name;
    if (document.cookie.split(/;\s*/).includes(`${encoded}=${value}`))
      return;
    const seconds = /^1year$/i.test(maxAge) ? 365 * DAY_S : /^1day$/i.test(maxAge) ? DAY_S : parseInt(maxAge, 10);
    const {domain} = named(rest);
    document.cookie = [`${encoded}=${value}`, `path=${path === "none" ? "" : path || "/"}`, ...seconds ? [`max-age=${seconds}`] : [],
      ...domain ? [`domain=${domain}`] : [], ...name.startsWith("__Secure-") || name.startsWith("__Host-") ? ["Secure"] : []].join("; ");
    if (reload && document.cookie.includes(`${encoded}=${value}`))
      location.reload();
  }

  function removeCookies(pattern, rest) {
    const test = matcher(pattern), {when = ""} = named(rest);
    const run = () => {
      const names = document.cookie.split(";").map(part => part.split("=")[0].trim()).filter(name => name && test(name));
      const labels = location.hostname.split(".");
      const domains = ["", location.hostname, ...labels.map((_, i) => `.${labels.slice(i).join(".")}`).slice(0, -1)];
      for (const name of names) {
        for (const domain of domains) {
          for (const path of ["", "/"])
            document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT${domain && `; domain=${domain}`}${path && `; path=${path}`}`;
        }
      }
    };
    run();
    addEventListener("beforeunload", run);
    let timer = 0;
    for (const name of when.split(/\s+/).filter(kind => ["scroll", "keydown"].includes(kind))) {
      document.addEventListener(name, () => {
        stopTimer(timer);
        timer = setTimer(run, 500);
      }, {passive: true});
    }
  }

  function setStored(area, key, given, free) {
    if (!free && given !== "$remove$" && !PLAIN_WORDS.test(given))
      return;
    try {
      const store = window[area];
      if (given === "$remove$") {
        const test = /^\/.+\/[a-z]*$/.test(key) ? matcher(key) : name => name === key;
        Object.keys(store).filter(test).forEach(name => store.removeItem(name));
      } else {
        const fixed = {"''": "", "\"\"": "", emptyarr: "[]", emptyobj: "{}"};
        store.setItem(key, free ? datedValue(given) : fixed[given.toLowerCase()] ?? given);
      }
    } catch {
      /* Storage may be full or barred to this frame. */
    }
  }

  /* ---- the tools by the names of the lists ---- */

  function preventTimer(name, pattern, delay) {
    if (pattern === undefined && delay === undefined)
      return;
    const test = matcher(pattern), delayTest = delayMatcher(delay);
    wrap(name, (call, next) => {
      const [action, wait = 0] = call.args;
      if (test(sourceOf(action)) && delayTest(Number(wait) || 0))
        call.args[0] = noop;
      return next(call);
    });
  }

  function hurryTimer(name, pattern, wait = "", factor = "") {
    const test = matcher(pattern), hurry = Math.min(Math.max(parseFloat(factor) || 0.05, 0.001), 50);
    const wanted = wait === "*" ? null : parseInt(wait, 10) || 1000;
    wrap(name, (call, next) => {
      if ((wanted === null || Number(call.args[1]) === wanted) && test(sourceOf(call.args[0])))
        call.args[1] *= hurry;
      return next(call);
    });
  }

  function preventOpen(pattern = "", seconds = "", decoy = "") {
    const test = matcher(pattern);
    wrap("open", (call, next) => {
      if (!test(call.args.join(" ")))
        return next(call);
      if (decoy === "blank") {
        call.args[0] = "about:blank";
        return next(call);
      }
      if (!(parseInt(seconds, 10) > 0))
        return null;
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;top:-1px;left:-1px;width:1px;height:1px;border:0;opacity:0;pointer-events:none";
      document.documentElement.append(frame);
      setTimer(() => frame.remove(), parseInt(seconds, 10) * 1000);
      const held = frame.contentWindow;
      defineProperty(held, "closed", {value: false, configurable: true});
      return held;
    });
  }

  function abortScript(chain, pattern, source) {
    const test = matcher(pattern), sourceTest = matcher(source);
    const textOf = script => {
      if (!script.src)
        return script.textContent;
      const data = /^data:[^,]*?(;base64)?,(.*)$/s.exec(script.src);
      if (!data)
        return script.textContent;
      try {
        return data[1] ? atob(data[2]) : decodeURIComponent(data[2]);
      } catch {
        return "";
      }
    };
    const check = () => {
      const script = document.currentScript;
      if (script instanceof HTMLScriptElement && (!source || sourceTest(script.src)) && test(textOf(script)))
        abort();
    };
    onChain(chain, (owner, key) => guard(owner, key, {
      reading(next) { check(); return next(); },
      writing(next, value) { check(); next(value); }
    }));
  }

  function preventListener(type = "", pattern = "", ...rest) {
    if (!type && !pattern)
      return;
    const typeTest = matcher(type), test = matcher(pattern), {runAt = "", elements = ""} = named(rest);
    const isMeant = node => {
      if (!elements)
        return true;
      if (node === window || node === undefined || node === null)
        return elements === "window";
      if (node === document)
        return elements === "document";
      return Boolean(node.matches?.(elements));
    };
    const install = () => wrap("EventTarget.prototype.addEventListener", (call, next) => {
      const [name, action] = call.args;
      return typeTest(String(name)) && action && test(sourceOf(action)) && isMeant(call.self) ? undefined : next(call);
    });
    if (/end|interactive/.test(runAt))
      whenParsed(install);
    else if (/idle|complete/.test(runAt))
      whenParsed(install, "complete");
    else
      install();
  }

  function replaceArgument(chain, position, given, ...rest) {
    const test = matcher(named(rest).condition), at = parseInt(position, 10);
    const swap = /^repl:\/((?:[^\\/]|\\.)+)\/((?:[^\\/]|\\.)*)\/([a-z]*)$/s.exec(given);
    const change = old => swap ? String(old).replace(new RegExp(swap[1], swap[3]), swap[2].replaceAll("\\/", "/")) : valueOf(given.replace(/^(['"])\1$/, ""), true);
    wrap(chain, (call, next) => {
      if (position === "this") {
        if (test(String(call.self)))
          call.self = change(call.self);
        return next(call);
      }
      const i = at < 0 ? call.args.length + at : at;
      const old = call.args[i];
      if (i >= 0 && i < call.args.length && test(typeof old === "function" ? sourceOf(old) : isObject(old) ? Object.prototype.toString.call(old) : String(old)))
        call.args[i] = change(old);
      return next(call);
    });
  }

  function suppressMethod(chain, signature, how = "abort", stack = "") {
    const parts = signature.match(/(?:\/(?:[^\\/]|\\.)+\/|"(?:[^"\\]|\\.)*"|\{.*?\}|\[.*?\]|[^|])+|(?<=\||^)(?=\||$)/g) || [];
    const tests = parts.map(part => {
      const text = part.trim();
      if (!text)
        return () => true;
      if (/^\/.+\/$/s.test(text))
        return value => matcher(text)(String(value));
      if (/^".*"$/s.test(text))
        return text === "\"\"" ? value => value === "" : value => typeof value === "string" && value.includes(text.slice(1, -1));
      if (/^[[{]/.test(text)) {
        const wanted = parse(text);
        return value => isObject(value) && Object.entries(wanted).every(([key, inner]) =>
          Array.isArray(wanted) ? Array.isArray(value) && value.includes(inner) : value[key] === inner);
      }
      if (Object.hasOwn(NAMED_VALUES, text) || !Number.isNaN(Number(text)))
        return value => value === valueOf(text, false);
      return value => String(value).includes(text);
    });
    const stackTest = matcher(stack);
    wrap(chain, (call, next) => {
      if (call.args.length < tests.length || !tests.every((test, i) => test(call.args[i])) || (stack && !stackTest(stackText())))
        return next(call);
      return how === "prevent" ? undefined : abort();
    });
  }

  /* A frame without an address of its own has fresh, unchanged functions; it gets the page's. */
  function shareWithFrames(chain, target = "") {
    wrap(chain, (call, next) => {
      const result = next(call);
      for (const frame of call.args.filter(node => node instanceof HTMLIFrameElement && node.contentWindow)) {
        try {
          if (!target) {
            defineProperty(frame, "contentWindow", {value: window, configurable: true});
            continue;
          }
          const names = target.split("."), last = names.pop();
          const from = names.reduce((at, name) => at[name], window), to = names.reduce((at, name) => at[name], frame.contentWindow);
          defineProperty(to, last, {value: from[last], configurable: true, writable: true});
        } catch {
          /* A frame of another site shares nothing. */
        }
      }
      return result;
    });
  }

  function overrideMethod(chain, selector = "", disposition = "") {
    wrap(chain, (call, next) => {
      if (selector && !call.self?.matches?.(selector))
        return next(call);
      if (disposition === "throw")
        return abort();
      const value = disposition ? valueOf(disposition, false) : undefined;
      return value === NAMED_VALUES ? undefined : value;
    });
  }

  function replaceResult(chain, pattern, replacement = "", ...rest) {
    if (!pattern)
      return;
    const {condition, encoding} = named(rest), test = matcher(condition), search = searcher(pattern);
    const made = replacement.startsWith("json:") ? parse(replacement.slice(5)) : replacement;
    wrap(chain, (call, next) => {
      const result = next(call);
      if (typeof result !== "string")
        return result;
      try {
        const text = encoding === "base64" ? atob(result) : result;
        const changed = test(text) ? text.replace(search, made) : text;
        return changed === text ? result : encoding === "base64" ? btoa(changed) : changed;
      } catch {
        return result;
      }
    });
  }

  function editArgument(chain, position, path) {
    const change = editor(path);
    wrap(chain, (call, next) => {
      const value = call.args[Number(position)];
      if (isObject(value))
        change(value);
      return next(call);
    });
  }

  function cleanLinks(selector, source = "text") {
    const steps = source.split(/\s+/).filter(Boolean);
    const addressOf = link => {
      let found = link.href;
      for (const step of steps) {
        if (step === "text")
          found = link.textContent.trim().replace(/^[^\x21-\x7e]+|[^\x21-\x7e]+$/g, "");
        else if (/^\[.+\]$/.test(step))
          found = link.getAttribute(step.slice(1, -1)) || "";
        else if (step.startsWith("?"))
          found = step.slice(1).split("?").reduce((address, name) => new URL(address, location.href).searchParams.get(name) || "", found);
        else if (step === "-base64")
          found = atob(found);
        else if (step === "+https")
          found = found.replace(/^(?:https?:)?\/\//, "https://");
        else if (step === "-uricomponent")
          found = decodeURIComponent(found);
        else
          return "";
      }
      return found;
    };
    onElements(selector, link => {
      try {
        const address = addressOf(link);
        if (link.localName === "a" && link.hasAttribute("href") && /^https?:\/\//.test(address) && address !== link.href)
          link.setAttribute("href", new URL(address).href);
      } catch {
        /* What stands there is no address. */
      }
    }, "stay");
  }

  async function clickElements(list, conditions = "", delay = "") {
    const holds = text => {
      const found = /^(!?)(cookie|localStorage):(.+)$/.exec(text.trim());
      if (!found)
        return true;
      const [key, value] = /^\/.+\/$/.test(found[3]) ? [found[3], ""] : found[3].split(/=(.*)/s);
      const keyTest = matcher(key), valueTest = matcher(value);
      const pairs = found[2] === "cookie" ? document.cookie.split(/;\s*/).map(part => part.split(/=(.*)/s)) : Object.entries(localStorage);
      return pairs.some(([name, held = ""]) => (keyTest(name) || keyTest(`${name}=${held}`)) && valueTest(held)) !== Boolean(found[1]);
    };
    if (conditions && !conditions.split(/,\s*(?=!?(?:cookie|localStorage):)/).every(holds))
      return;
    const pause = ms => new Promise(done => setTimer(done, ms));
    const find = text => {
      const visible = text.startsWith("when-visible:"), query = text.replace(/^when-visible:/, "");
      let node = null;
      if (query.startsWith("xpath:")) {
        node = document.evaluate(query.slice(6), document, null, 9, null).singleNodeValue;
      } else {
        node = query.split(/\s*>>>\s*/).reduce((root, part) => (root?.shadowRoot || root)?.querySelector(part), document);
      }
      return node && (!visible || node.checkVisibility?.() !== false) ? node : null;
    };
    await pause(parseInt(delay, 10) || 1);
    const end = Date.now() + CLICK_TIMEOUT_MS;
    for (const step of list.split(/,\s*(?![^[(]*[\])])/)) {
      if (/^\d+$/.test(step)) {
        await pause(Number(step));
        continue;
      }
      let node = null;
      while (!(node = find(step))) {
        if (Date.now() > end)
          return;
        await pause(100);
      }
      node.click();
    }
  }

  function spoofStyle(selector, ...pairs) {
    const wanted = named(pairs);
    const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const styles = Object.fromEntries(Object.entries(wanted).map(([name, value]) => [camel(name), value]));
    wrap("getComputedStyle", (call, next) => {
      const style = next(call);
      if (!call.args[0]?.matches?.(selector))
        return style;
      return new Proxy(style, {get(target, name) {
        if (name === "getPropertyValue")
          return key => styles[camel(key)] ?? target.getPropertyValue(key);
        const value = Object.hasOwn(styles, name) ? styles[name] : getProperty(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      }});
    });
    wrap("Element.prototype.getBoundingClientRect", (call, next) => {
      const rect = next(call);
      if (!call.self.matches(selector))
        return rect;
      const size = (own, name, now) => parseFloat(wanted[own] ?? wanted[name]) || now;
      return new DOMRect(size("_rectx", "", rect.x), size("_recty", "", rect.y), size("_rectw", "width", rect.width), size("_recth", "height", rect.height));
    });
  }

  /* Stands in for the known detection libraries: whoever asks them learns that nothing is blocked. */
  function calmDetectors() {
    class Detector {
      check() { return true; }
      clearEvent() { return this; }
      emitEvent() { return this; }
      setOption() { return this; }
      on(detected, action) {
        if (!detected && typeof action === "function")
          setTimer(action, 1);
        return this;
      }
      onDetected() { return this; }
      onNotDetected(action) { return this.on(false, action); }
    }
    for (const name of ["FuckAdBlock", "BlockAdBlock", "SniffAdBlock"]) {
      const lower = name[0].toLowerCase() + name.slice(1), instance = new Detector();
      guard(window, name, {firm: true, reading: () => Detector, writing: noop});
      guard(window, lower, {firm: true, reading: () => instance, writing: noop});
    }
  }

  const requestTest = list => requestMatcher(named(list).propsToMatch);
  const textTestOf = pattern => pattern ? matcher(pattern) : null;

  const TOOLS = {
    set: (chain, value, ...rest) => setConstant(chain, value, rest, false),
    "trusted-set": (chain, value, ...rest) => setConstant(chain, value, rest, true),
    aopr: chain => onChain(chain, (owner, key) => guard(owner, key, {firm: true, reading: abort, writing: noop})),
    aopw: chain => onChain(chain, (owner, key) => guard(owner, key, {firm: true, writing: abort})),
    acs: (chain, pattern, source) => abortScript(chain, pattern, source),
    aost(chain, pattern) {
      const test = matcher(pattern);
      onChain(chain, (owner, key) => guard(owner, key, {reading: next => pattern && test(stackText()) ? abort() : next()}));
    },
    nostif: (pattern, delay) => preventTimer("setTimeout", pattern, delay),
    nosiif: (pattern, delay) => preventTimer("setInterval", pattern, delay),
    norafif: pattern => preventTimer("requestAnimationFrame", pattern),
    "nano-stb": (pattern, wait, factor) => hurryTimer("setTimeout", pattern, wait, factor),
    "nano-sib": (pattern, wait, factor) => hurryTimer("setInterval", pattern, wait, factor),
    aeld: preventListener,
    nowoif: preventOpen,
    "no-fetch-if": (conditions, body, kind) => preventFetch(conditions, body, kind),
    "trusted-prevent-fetch": (conditions, body, kind) => preventFetch(conditions, body, kind, true),
    "no-xhr-if": (conditions, body) => preventXhr(conditions, body),
    "trusted-prevent-xhr": (conditions, body) => preventXhr(conditions, body, true),
    "json-prune"(prune, needed, stack) {
      const change = pruner(prune, needed), test = matcher(stack);
      alterJson(data => (!stack || test(stackText())) && change(data));
    },
    "json-prune-fetch-response": (prune, needed, ...rest) => alterFetch(requestTest(rest), editText(pruner(prune, needed))),
    "json-prune-xhr-response": (prune, needed, ...rest) => alterXhr(requestTest(rest), editText(pruner(prune, needed))),
    "json-edit": (path, ...rest) => alterJson(editor(path), textTestOf(named(rest).matches)),
    "json-edit-fetch-response": (path, ...rest) => alterFetch(requestTest(rest), editText(editor(path))),
    "json-edit-xhr-response": (path, ...rest) => alterXhr(requestTest(rest), editText(editor(path))),
    "jsonl-edit-xhr-response": (path, ...rest) => alterXhr(requestTest(rest), editText(editor(path), true)),
    "json-edit-fetch-request"(path, ...rest) {
      const change = editText(editor(path)), request = requestTest(rest);
      wrap("fetch", (call, next) => {
        if (typeof call.args[1]?.body === "string" && request(requestOf(call.args)))
          call.args[1] = {...call.args[1], body: change(call.args[1].body)};
        return next(call);
      });
    },
    "edit-inbound-object": editArgument,
    "edit-object-on-setter"(chain, path) {
      const change = editor(path);
      onChain(chain, (owner, key) => guard(owner, key, {writing(next, value) {
        if (isObject(value))
          change(value);
        next(value);
      }}));
    },
    "json-override"(paths, value, needed = "", pattern = "") {
      const names = paths.split(/\s+/), needs = needed.split(/\s+/).filter(Boolean);
      alterJson(data => {
        if (needs.every(path => present(data, path)))
          names.flatMap(path => holders(data, path)).forEach(({owner, key}) => { owner[key] = valueOf(value, false); });
      }, textTestOf(pattern));
    },
    rpfr: (pattern, replacement = "", conditions = "", ...rest) => alterFetch(requestMatcher(conditions), replacer(pattern, replacement, rest)),
    rpxr: (pattern, replacement = "", conditions = "", ...rest) => alterXhr(requestMatcher(conditions), replacer(pattern, replacement, rest)),
    "xml-prune"(selector, needed, conditions) {
      alterFetch(requestMatcher(conditions), editXml(selector, needed));
      alterXhr(requestMatcher(conditions), editXml(selector, needed));
    },
    "m3u-prune"(pattern, conditions) {
      alterFetch(requestMatcher(conditions), editPlaylist(pattern));
      alterXhr(requestMatcher(conditions), editPlaylist(pattern));
    },
    noeval: () => wrap("eval", noop),
    "noeval-if"(pattern) {
      const test = matcher(pattern);
      wrap("eval", (call, next) => pattern && test(String(call.args[0])) ? undefined : next(call));
    },
    nobab() {
      const marks = [/bab_elementid|blockadblock/, /getElementsByTagName\('script'\).*?screen\.width|String\.fromCharCode\(Math\.floor/s];
      wrap("eval", (call, next) => marks.some(mark => mark.test(String(call.args[0]))) ? undefined : next(call));
      wrap("setTimeout", (call, next) => {
        if (typeof call.args[0] === "string" && /\.bab_elementid.$/.test(call.args[0]))
          call.args[0] = noop;
        return next(call);
      });
    },
    nofab: calmDetectors,
    "popads-dummy"() {
      guard(window, "PopAds", {firm: true, reading: () => ({}), writing: noop});
      guard(window, "popns", {firm: true, reading: () => ({}), writing: noop});
    },
    "popads.net": () => ["PopAds", "popns"].forEach(name => TOOLS.aopw(name)),
    nowebrtc() {
      for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"].filter(kind => kind in window))
        wrap(name, call => new Proxy(call, {get: (_, key) => key === "then" ? undefined : key === "createDataChannel" ? () => ({}) : noop, set: () => true}));
    },
    rmnt: (name, pattern, ...rest) => editNodeText(name, pattern, null, rest),
    rpnt: (name, pattern, replacement = "", ...rest) => editNodeText(name, pattern, replacement, rest),
    ra(names, selector = "", when = "") {
      const list = names.split(/\s*\|\s*/);
      onElements(selector || list.map(name => `[${CSS.escape(name)}]`).join(","), node => list.forEach(name => node.removeAttribute(name)), when);
    },
    rc(names, selector = "", when = "") {
      const list = names.split(/\s*\|\s*/);
      onElements(selector || list.map(name => `.${CSS.escape(name)}`).join(","), node => node.classList.remove(...list), when);
    },
    "set-attr"(selector, name, value = "") {
      const copied = /^\[(.+)\]$/.exec(value);
      onElements(selector, node => {
        const wanted = copied ? node.getAttribute(copied[1]) : value.replace(/^''$/, "");
        if (wanted !== null && node.getAttribute(name) !== wanted && !/^on/i.test(name))
          node.setAttribute(name, wanted);
      }, "stay");
    },
    "href-sanitizer": cleanLinks,
    "set-cookie": (name, value, path) => setCookie(name, value, {path}),
    "trusted-set-cookie": (name, value, maxAge, path, ...rest) => setCookie(name, value, {free: true, maxAge, path, rest}),
    "trusted-set-cookie-reload": (name, value, maxAge, path, ...rest) => setCookie(name, value, {free: true, maxAge, path, rest, reload: true}),
    "remove-cookie": (pattern, ...rest) => removeCookies(pattern, rest),
    "set-local-storage-item": (key, value) => setStored("localStorage", key, value, false),
    "set-session-storage-item": (key, value) => setStored("sessionStorage", key, value, false),
    "trusted-set-local-storage-item": (key, value) => setStored("localStorage", key, value, true),
    "trusted-set-session-storage-item": (key, value) => setStored("sessionStorage", key, value, true),
    "trusted-replace-argument": replaceArgument,
    "trusted-suppress-native-method": suppressMethod,
    "trusted-prevent-dom-bypass": shareWithFrames,
    "trusted-override-element-method": overrideMethod,
    "trusted-replace-outbound-text": replaceResult,
    "trusted-click-element": clickElements,
    "prevent-innerHTML"(selector = "", pattern = "") {
      const test = matcher(pattern);
      onChain("Element.prototype.innerHTML", (owner, key) => {
        const {get, set} = getOwnPropertyDescriptor(owner, key);
        defineProperty(owner, key, {configurable: true, enumerable: true, get, set(value) {
          if ((selector && !this.matches(selector)) || !test(String(value)))
            apply(set, this, [value]);
        }});
      });
    },
    "prevent-src"(name, pattern) {
      const test = matcher(pattern), kind = {script: HTMLScriptElement, img: HTMLImageElement, iframe: HTMLIFrameElement}[name];
      if (!kind)
        return;
      const blank = {script: "data:text/javascript,", img: "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=", iframe: "about:blank"}[name];
      const {get, set} = getOwnPropertyDescriptor(kind.prototype, "src");
      defineProperty(kind.prototype, "src", {configurable: true, enumerable: true, get, set(value) {
        apply(set, this, [test(String(value)) ? blank : value]);
      }});
      wrap("Element.prototype.setAttribute", (call, next) => {
        if (call.self instanceof kind && /^src$/i.test(call.args[0]) && test(String(call.args[1])))
          call.args[1] = blank;
        return next(call);
      });
    },
    "spoof-css": spoofStyle,
    "disable-newtab-links": () => document.addEventListener("click", event => event.target.closest?.("a[target]") && event.preventDefault(), true),
    "refresh-defuser": seconds => whenParsed(() => {
      const wait = parseFloat(seconds) || parseFloat(document.querySelector("meta[http-equiv=\"refresh\" i][content]")?.content);
      if (Number.isFinite(wait))
        setTimer(() => stop(), Math.max(wait * 1000 - 100, 0));
    }),
    "alert-buster": () => wrap("alert", noop),
    "prevent-clipboard-write": () => wrap("navigator.clipboard.writeText", () => Promise.resolve())
  };

  function replacer(pattern, replacement, rest) {
    const includes = matcher(named(rest).includes);
    if (pattern === "*")
      return text => includes(text) ? replacement : text;
    const search = searcher(pattern);
    return text => includes(text) ? text.replace(search, replacement) : text;
  }

  /* ---- choosing ---- */

  function namesOf(host) {
    const labels = host.split("."), names = labels.map((_, i) => labels.slice(i).join("."));
    return [...names, ...names.flatMap(name => {
      const own = name.split(".");
      return [1, 2].filter(drop => own.length > drop).map(drop => `${own.slice(0, -drop).join(".")}.*`);
    })];
  }

  const hostOfOrigin = origin => origin.replace(/^[a-z-]+:\/\//, "").replace(/:\d+$/, "");

  /* Which of `count` parts of the table a name is in; the build asks the same. */
  function partOf(name, count) {
    let h = 0x811c9dc5;
    for (let i = 0; i < name.length; i++)
      h = Math.imul(h ^ name.charCodeAt(i), 16777619);
    return ((h ^ (h >>> 15)) >>> 0) % count;
  }

  /*
   * The one table for all sites comes in parts, each a function that gives a text, so that a page
   * only reads the few parts its own name points to, and the browser leaves the others unread.
   * `names` give " name:set name:set " for the names that fall to them, `sets` the numbers of the
   * rules in each set, `rules` the rules, and `off` the names with the rules that do not hold there.
   * A name with `>` before it is for the frames inside of a site.
   */
  function choose(names, sets, rules, off) {
    const host = location.hostname || hostOfOrigin(self.origin), own = namesOf(host);
    const above = self === top ? [] : [...location.ancestorOrigins || [document.referrer.replace(/^([a-z]+:\/\/[^/]+).*$/, "$1")]]
      .flatMap(origin => namesOf(hostOfOrigin(origin))).map(name => `>${name}`);
    const found = [];
    for (const name of [...own, ...above]) {
      const text = names[partOf(name, names.length)](), at = text.indexOf(` ${name}:`);
      if (at >= 0)
        found.push(parseInt(text.slice(at + name.length + 2), 10));
    }
    if (!found.length)
      return;
    const read = (parts, number) => parse(parts[Math.floor(number / PART)]())[number % PART];
    const lifts = new Map(parse(off())), lifted = new Set(own.flatMap(name => lifts.get(name) || []));
    const chosen = new Set(found.flatMap(set => read(sets, set)).filter(id => !lifted.has(id)));
    for (const id of chosen) {
      const [name, ...args] = read(rules, id);
      try {
        TOOLS[name](...args);
      } catch {
        /* One rule that does not work here keeps no other from its work. */
      }
    }
  }

  /* The build reads the names of the tools from here, to know which rules it can carry over, and how the table is cut. */
  defineProperty(self, "titerCounters", {configurable: true, value: Object.assign(choose, {tools: Object.keys(TOOLS), partOf, PART})});

  /* The table is the next file, which takes the name away. Should that file not run, it goes with the page's first element, before a script in it runs. */
  new MutationObserver((_records, observer) => {
    observer.disconnect();
    delete self.titerCounters;
  }).observe(document, {childList: true, subtree: true});
})();
