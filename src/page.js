/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Runs in every frame, apart from the page's own scripts: asks the background worker what to
 * hide, reports ids and classes the lists know, and closes the gaps that blocked frames and
 * images leave. NAMES and
 * SKIPS are put in by the build (tools/build.mjs).
 */
(() => {
  "use strict";

  const NAMES = __NAMES__, SKIPS = __SKIPS__;
  /* An expression with several gaps takes long to say no to a longer one. */
  const MAX_ADDRESS = 1000;
  /* An expression looks at no more of a text than this, so that none takes long. */
  const MAX_TESTED = 10000;
  /* Between two looks at a page that changes: at least so long, and ten times what the last look took. */
  const BATCH_MS = 60, MAX_BATCH_MS = 500, REST = 10;
  /* A page may have ever new names and addresses, so of each only so many are kept. */
  const MAX_NAMES = 10000, MAX_GONE = 2000, MAX_NAME = 300;
  const LABELS = /^(?:advert(?:isement|ising)?s?|ads?|sponsored|reklama|реклама|գովազդ|anzeige|publicidad|publicité)?[\s:.-]*$/i;
  const HOLDERS = 4;
  const BAIT_HEIGHT = 30;

  function readBits({hashes, bits}) {
    const text = atob(bits), bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++)
      bytes[i] = text.charCodeAt(i);
    return {hashes, bits: bytes};
  }
  const filters = [readBits(NAMES)];
  /* `asked` has the names that the worker was told of, `unknown` those lately seen that no list has. */
  const asked = new Set(), unknown = new Set(), gone = new Set(), held = new WeakSet();
  /* `on` is not set until the worker said whether blocking is on here; without its word nothing is touched. */
  let steps = [], waiting = false, genericOn = false, on, pause = BATCH_MS;

  function inFilter({hashes, bits}, name) {
    for (let seed = 1; seed <= hashes; seed++) {
      let h = seed * 0x9e3779b1 >>> 0;
      for (let i = 0; i < name.length; i++)
        h = Math.imul(h ^ name.charCodeAt(i), 16777619);
      const bit = ((h ^ (h >>> 15)) >>> 0) % (bits.length * 8);
      if (!(bits[bit >> 3] & 1 << (bit & 7)))
        return false;
    }
    return true;
  }

  const known = name => filters.some(filter => inFilter(filter, name));

  function send(message) {
    return chrome.runtime.sendMessage(message).catch(() => null);
  }

  /* Text tests are written as part of a text, or as /expression/flags. */
  const tests = new Map();

  function textTest(text) {
    if (!tests.has(text))
      tests.set(text, makeTest(text));
    return tests.get(text);
  }

  function makeTest(text) {
    const found = /^\/(.+)\/([dgimsuvy]*)$/.exec(text);
    if (!found)
      return value => value.includes(text);
    const pattern = new RegExp(found[1], found[2].replace(/[gy]/g, ""));
    return value => pattern.test(String(value).slice(0, MAX_TESTED));
  }

  function byPath(node, expression) {
    const list = document.evaluate(expression, node, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    return Array.from({length: list.snapshotLength}, (_, i) => list.snapshotItem(i)).filter(at => at.nodeType === Node.ELEMENT_NODE);
  }

  function parentOf(node, goal) {
    if (typeof goal === "string")
      return node.parentElement?.closest(goal);
    let at = node;
    for (let i = 0; i < goal && at; i++)
      at = at.parentElement;
    return at;
  }

  function hasAttribute(node, {key, value}) {
    const keyTest = key.startsWith("/") ? textTest(key) : name => name === key;
    const valueTest = value.startsWith("/") ? textTest(value) : text => !value || text === value;
    return [...node.attributes].some(attribute => keyTest(attribute.name) && valueTest(attribute.value));
  }

  function looksSo(node, {of, property, value}) {
    const now = getComputedStyle(node, of ? `::${of}` : null).getPropertyValue(property);
    return value.startsWith("/") ? textTest(value)(now) : now === value;
  }

  /* Matches of a selector that starts with a combinator, seen from a node. */
  function related(node, css) {
    if (!/^\s*[+~]/.test(css))
      return node.querySelectorAll(`:scope ${css}`);
    const parent = node.parentElement;
    return parent ? parent.querySelectorAll(`:scope > :nth-child(${1 + [...parent.children].indexOf(node)}) ${css}`) : [];
  }

  /* The steps are described in src/lib/tables.js. */
  function select(root, list) {
    let nodes = [root];
    for (const step of list) {
      if (step.css)
        nodes = nodes.length ? [...document.querySelectorAll(step.css)] : [];
      else if (step.also)
        nodes = nodes.filter(node => node.matches(step.also));
      else if (step.from)
        nodes = [...new Set(nodes.flatMap(node => [...related(node, step.from)]))];
      else if (step.text)
        nodes = nodes.filter(node => textTest(step.text)(node.textContent));
      else if (step.xpath)
        nodes = [...new Set(nodes.flatMap(node => byPath(node, step.xpath)))];
      else if (step.upward)
        nodes = [...new Set(nodes.map(node => parentOf(node, step.upward)).filter(Boolean))];
      else if (step.path)
        nodes = textTest(step.path)(location.pathname + location.search) ? nodes : [];
      else if (step.looks)
        nodes = nodes.filter(node => looksSo(node, step.looks));
      else if (step.attribute)
        nodes = nodes.filter(node => hasAttribute(node, step.attribute));
      else if (step.longer)
        nodes = nodes.filter(node => node.textContent.length >= step.longer);
      else
        nodes = nodes.filter(node => step.not ? !select(node, step.not).length : select(node, step.has).length);
    }
    return nodes;
  }

  function hide(node) {
    node.style.setProperty("display", "none", "important");
  }

  /* Names to take away are written as a|b or as /expression/. */
  function wholeTest(names) {
    return names.startsWith("/") ? textTest(names) : name => names.split("|").includes(name);
  }

  function dropAttributes(node, names) {
    node.getAttributeNames().filter(wholeTest(names)).forEach(name => node.removeAttribute(name));
  }

  /* Taking off nothing would still count as a change, after which all of this is done again. */
  function dropClasses(node, names) {
    const found = [...node.classList].filter(wholeTest(names));
    if (found.length)
      node.classList.remove(...found);
  }

  function applySteps() {
    steps = steps.filter(entry => {
      try {
        for (const node of select(document, entry.steps)) {
          if (entry.remove)
            node.remove();
          else if (entry.style)
            node.style.cssText += `;${entry.style}`;
          else if (entry.attribute)
            dropAttributes(node, entry.attribute);
          else if (entry.className)
            dropClasses(node, entry.className);
          else
            hide(node);
        }
        return true;
      } catch {
        return false;
      }
    });
  }

  /*
   * A site that wants to know whether ads are blocked puts up an element with a name from the
   * lists, empty and where nobody sees it, and looks whether it is still there. Hiding it does
   * nothing for the reader and tells the site, so it is left alone until something is put in it.
   */
  function isBait(node) {
    if (node.firstElementChild || /[^\s\u00a0]/.test(node.textContent) || ["IFRAME", "IMG", "INS", "OBJECT", "EMBED", "VIDEO"].includes(node.tagName))
      return false;
    const {width, height, right, bottom} = node.getBoundingClientRect();
    return (width > 0 || height > 0) && (height < BAIT_HEIGHT || width < BAIT_HEIGHT || right + scrollX <= 0 || bottom + scrollY <= 0);
  }

  /* The names a node brought that the lists know; of all below it too when it is new itself. */
  function newNames(root, whole) {
    const found = [];
    const read = node => {
      const names = [...node.classList].map(name => `.${name}`);
      if (node.id)
        names.push(`#${node.id}`);
      const unseen = names.filter(name => name.length <= MAX_NAME && !asked.has(name) && !unknown.has(name)), listed = unseen.filter(known);
      if (listed.length && isBait(node)) {
        held.add(node);
        return;
      }
      if (unknown.size > MAX_NAMES)
        unknown.clear();
      for (const name of unseen) {
        if (!listed.includes(name))
          unknown.add(name);
        else if (asked.size < MAX_NAMES)
          found.push(name), asked.add(name);
      }
    };
    if (root.nodeType === Node.ELEMENT_NODE)
      read(root);
    if (whole)
      root.querySelectorAll("[id],[class]").forEach(read);
    return found;
  }

  function hidden(node) {
    return getComputedStyle(node).display === "none" || ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "LINK"].includes(node.tagName);
  }

  function ownText(node) {
    return [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.data).join("").trim();
  }

  /*
   * A holder is closed only when nothing but its label is left in it. The body, the page's
   * landmarks and anything a person can use are never closed.
   */
  function onlyHeldAd(node) {
    if (["BODY", "HTML", "MAIN", "ARTICLE", "HEADER", "FOOTER", "NAV", "TD", "TR"].includes(node.tagName) || !LABELS.test(ownText(node)))
      return false;
    return [...node.children].every(child => hidden(child) ||
      (!child.children.length && ownText(child) !== "" && LABELS.test(ownText(child)) &&
       !["INPUT", "BUTTON", "TEXTAREA", "SELECT", "CANVAS", "VIDEO"].includes(child.tagName)));
  }

  /* Hides a node; what is returned gives it back the display that it had. */
  function close(node) {
    const value = node.style.getPropertyValue("display"), rank = node.style.getPropertyPriority("display");
    hide(node);
    return () => value ? node.style.setProperty("display", value, rank) : node.style.removeProperty("display");
  }

  /* A site may put something else where a blocked address was: then the box opens again, and what held it once there is more in it. */
  function collapse(node) {
    const openNode = close(node), holders = [];
    let holder = node.parentElement;
    for (let i = 0; i < HOLDERS && holder && onlyHeldAd(holder); i++) {
      holders.push([holder, close(holder)]);
      holder = holder.parentElement;
    }
    let nodeClosed = true;
    const watcher = new MutationObserver(records => {
      if (nodeClosed && records.some(({type, target}) => type === "attributes" && target === node)) {
        nodeClosed = false;
        openNode();
      }
      while (holders.length && !onlyHeldAd(holders[0][0]))
        holders.shift()[1]();
      if (!nodeClosed && !holders.length)
        watcher.disconnect();
    });
    watcher.observe(node, {attributes: true, attributeFilter: ["src", "srcset", "data"]});
    holders.forEach(([each]) => watcher.observe(each, {childList: true, characterData: true, subtree: true}));
  }

  const BOXES = "iframe[src],img,object[data],embed[src]";

  function closeGaps(root) {
    if (!gone.size)
      return;
    for (const node of [...root.matches?.(BOXES) ? [root] : [], ...root.querySelectorAll(BOXES)]) {
      const address = node.currentSrc || node.src || node.data;
      if (gone.has(address) && node.style.display !== "none")
        collapse(node);
    }
  }

  /* A node that came along with one above it is read with that one. */
  function readWith(nodes, node) {
    for (let at = node.parentNode; at; at = at.parentNode) {
      if (nodes.get(at))
        return true;
    }
    return false;
  }

  /* Takes a map of nodes; the value says whether the node is new or only got other names. */
  function work(nodes) {
    const names = genericOn ? [...nodes].flatMap(([node, whole]) => node.isConnected && !readWith(nodes, node) ? newNames(node, whole) : []) : [];
    if (names.length)
      send({type: "names", names});
    if (steps.length)
      applySteps();
    /* A box that was there before is looked for when its address is blocked. */
    for (const [node, whole] of nodes) {
      if (whole && (node === document || node.isConnected))
        closeGaps(node);
    }
  }

  /* The first blocked address is looked for at once, those that follow closely all together. */
  let resting = false, more = false;
  function lookForGaps() {
    if (resting) {
      more = true;
      return;
    }
    closeGaps(document);
    resting = true;
    setTimeout(() => {
      resting = false;
      if (more) {
        more = false;
        lookForGaps();
      }
    }, BATCH_MS);
  }

  function watch() {
    let nodes = new Map();
    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "attributes" || held.delete(record.target))
          nodes.set(record.target, nodes.get(record.target) || false);
        if (record.type === "childList")
          record.addedNodes.forEach(node => node.nodeType === Node.ELEMENT_NODE && nodes.set(node, true));
      }
      if (waiting || !nodes.size)
        return;
      waiting = true;
      setTimeout(() => {
        const batch = nodes;
        nodes = new Map();
        waiting = false;
        const started = performance.now();
        work(batch);
        pause = Math.min(MAX_BATCH_MS, Math.max(BATCH_MS, REST * (performance.now() - started)));
      }, pause);
    }).observe(document, {childList: true, subtree: true, attributes: true, attributeFilter: ["class", "id"]});
  }

  chrome.runtime.onMessage.addListener(message => {
    if (message.type !== "blocked" || on === false)
      return;
    gone.delete(message.url);
    gone.add(message.url);
    if (gone.size > MAX_GONE)
      gone.delete(gone.values().next().value);
    if (on)
      lookForGaps();
  });

  /*
   * A link to a page that only counts the click and then goes on to the address in its own is made to
   * lead there at once. Nothing but the address that the link holds itself is ever put in.
   */
  let skips = null;
  function straight(address) {
    if (address.length > MAX_ADDRESS)
      return "";
    skips ??= SKIPS.map(([source, name]) => [new RegExp(source, "i"), name]);
    const found = skips.find(([pattern, name]) => pattern.test(address) && URL.canParse(address) && new URL(address).searchParams.has(name));
    const goal = found && new URL(address).searchParams.get(found[1]);
    return goal && URL.canParse(goal) && /^https?:$/.test(new URL(goal).protocol) ? goal : "";
  }

  function leadStraight(event) {
    const link = event.isTrusted && event.composedPath().find(node => node.localName === "a" && node.href);
    const goal = link && straight(String(link.href));
    if (goal)
      link.href = goal;
  }

  send({type: "page", url: location.href, host: location.hostname || self.origin.replace(/^[a-z]+:\/\//, "").replace(/:\d+$/, "")}).then(answer => {
    on = Boolean(answer?.steps);
    if (!on) {
      gone.clear();
      return;
    }
    steps = answer.steps;
    genericOn = answer.generic || answer.names.length > 0;
    if (!answer.generic)
      filters.length = 0;
    filters.push(...answer.names.map(readBits));
    for (const type of ["click", "auxclick"])
      addEventListener(type, leadStraight, true);
    work(new Map([[document, true]]));
    watch();
  });
})();
