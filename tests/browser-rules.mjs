/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Loads Firefox's own rule matcher (toolkit/components/extensions/ExtensionDNR.sys.mjs, MPL-2.0,
 * not part of this repository) with the few browser services it asks for, so that rules are
 * judged and matched by a browser's code instead of a copy of it.
 */
import {readFileSync} from "node:fs";

class Uri {
  constructor(spec) {
    this.url = new URL(spec);
    this.spec = this.url.href;
    this.scheme = this.url.protocol.slice(0, -1);
    this.host = this.url.hostname;
    this.query = this.url.search.slice(1);
  }

  /* Of a rule's changes to an address the plugin only uses the one to its query. */
  mutate() {
    const made = new URL(this.spec);
    return {setQuery(query) { made.search = query; }, finalize: () => new Uri(made.href)};
  }

  schemeIs(name) {
    return this.scheme === name;
  }
}

/* baseDomain(host) gives the registrable domain, or null where there is none. */
export function loadMatcher(path, baseDomain) {
  const source = readFileSync(path, "utf8")
    .replace(/^import \{[^}]*\} from "[^"]*";$/gm, "")
    .replace("export const ExtensionDNR =", "const ExtensionDNR =")
    .replaceAll("export class ", "class ");
  const services = {
    io: {newURI: spec => new Uri(spec)},
    startup: {shuttingDown: false},
    eTLD: {getBaseDomain(uri) {
      const base = baseDomain(uri.host);
      if (!base)
        throw new Error("no base domain");
      return base;
    }}
  };
  const lazy = {
    ExtensionDNRLimits: {
      GUARANTEED_MINIMUM_STATIC_RULES: 30000, MAX_NUMBER_OF_REGEX_RULES: 1000, MAX_NUMBER_OF_STATIC_RULESETS: 100,
      MAX_NUMBER_OF_ENABLED_STATIC_RULESETS: 20
    },
    WebRequest: {setDNRHandlingEnabled() {}}, gInvalidateCacheTimeout: -1, gNavigationCache: false
  };
  class DefaultWeakMap extends WeakMap {
    constructor(make) {
      super();
      this.make = make;
    }

    get(key) {
      if (!this.has(key))
        this.set(key, this.make(key));
      return super.get(key);
    }
  }
  const scope = {
    XPCOMUtils: {declareLazy: () => lazy},
    ExtensionUtils: {DefaultWeakMap, ExtensionError: Error, isExtensionUrl: () => false},
    Services: services, ChromeUtils: {invalidateResourceCache() {}},
    WebExtensionPolicy: {ACCESS_WITHOUT_HOST_PERMISSIONS: 1, ACCESS_FILE_ALWAYS: 2, ACCESS_OWN_EXTENSION: 4, isRestrictedURI: () => false}
  };
  const {ExtensionDNR} = new Function(...Object.keys(scope), `${source}\nreturn {ExtensionDNR};`)(...Object.values(scope));
  return {
    /* {rules, failures} as Firefox reads a ruleset of a package. */
    validate(rules) {
      const validator = new ExtensionDNR.RuleValidator([]);
      validator.addRules(rules.map(rule => normalized(rule)));
      return {rules: validator.getValidatedRules(), failures: validator.getFailures()};
    },
    /* A function that answers with the rule deciding a request, or null. */
    matcher(rulesets, dynamicRules = []) {
      const extension = {policy: {canAccessURI: () => true}, hasPermission: () => true, uuid: "plugin"};
      const manager = ExtensionDNR.getRuleManager(extension);
      manager.setEnabledStaticRulesets(Object.entries(rulesets).map(([id, rules]) => ({id, rules, disabledRuleIds: null})));
      manager.setDynamicRules(dynamicRules);
      return ({url, initiator, type}) => {
        const from = initiator ? new Uri(initiator) : null;
        const matched = ExtensionDNR.getMatchedRulesForRequest(
          {requestURI: new Uri(url), initiatorURI: from, documentURI: from, type, method: "get", tabId: 1}, extension);
        return matched.length ? {list: matched[0].ruleset.id, rule: matched[0].rule} : null;
      };
    }
  };
}

/* The browser's schema step before the validator: every absent member is present as null. */
function normalized(rule) {
  const members = ["urlFilter", "regexFilter", "isUrlFilterCaseSensitive", "initiatorDomains", "excludedInitiatorDomains",
    "requestDomains", "excludedRequestDomains", "topDomains", "excludedTopDomains", "resourceTypes", "excludedResourceTypes",
    "requestMethods", "excludedRequestMethods", "domainType", "tabIds", "excludedTabIds"];
  const condition = Object.fromEntries(members.map(name => [name, rule.condition[name] ?? null]));
  const action = {redirect: null, requestHeaders: null, responseHeaders: null, ...rule.action};
  if (action.redirect)
    action.redirect = {extensionPath: null, transform: null, url: null, regexSubstitution: null, ...action.redirect};
  return {id: rule.id, priority: rule.priority ?? 1, condition, action};
}

/* A function for registrable domains, from the file of publicsuffix.org. */
export function suffixList(path) {
  const rules = new Set(readFileSync(path, "utf8").split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("//")));
  return host => {
    const labels = host.split(".");
    if (labels.length < 2 || /^[\d.]+$|:/.test(host))
      return null;
    for (let i = 0; i < labels.length; i++) {
      const name = labels.slice(i).join("."), above = labels.slice(i + 1).join(".");
      if (rules.has(`!${name}`))
        return name;
      if (rules.has(name) || rules.has(`*.${above}`))
        return i ? labels.slice(i - 1).join(".") : null;
    }
    return labels.slice(-2).join(".");
  };
}
