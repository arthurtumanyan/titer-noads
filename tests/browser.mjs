/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The parts of a browser's extension interface the background worker uses, kept in memory. What it answers has the form
 * that Chromium 145 gave when it was asked: lists of matches sorted and without doubles, what is empty left out, and
 * `persistAcrossSessions` lost by a change that does not name it.
 *
 * `calls.fault(name, stage)` is asked "before" and "after" each call that changes something: it may throw, or never
 * answer, as for a worker that the browser stops there. restart() forgets the listeners of the worker that was stopped.
 */
import {readFileSync} from "node:fs";

const events = [];
const event = () => {
  const listeners = [];
  events.push(listeners);
  return {addListener: listener => listeners.push(listener), fire: (...args) => listeners.map(listener => listener(...args))};
};

/* The texts are files of the plugin, so they are read from it. */
const textsAt = url => /_locales\/\w+\/messages\.json$/.exec(String(url))?.[0];

const sorted = list => [...new Set(list)].sort();
const kept = ({excludeMatches = [], matches, ...script}) => ({
  allFrames: false, matchOriginAsFallback: false, persistAcrossSessions: true, runAt: "document_idle", world: "ISOLATED", ...script,
  matches: sorted(matches), ...excludeMatches.length ? {excludeMatches: sorted(excludeMatches)} : {}
});

const LISTS = ["ads", "regional", "privacy", "detection", "malware-1", "malware-2"];

export function fakeBrowser(files) {
  Object.defineProperty(navigator, "languages", {value: files.languages || ["en-US", "en"], configurable: true});
  const store = {}, calls = {css: [], sent: [], removed: [], tabs: {}, registered: 0, opened: [], limit: 5000};
  const rules = {enabled: new Set(LISTS), dynamic: [], disabled: {}, session: []}, session = {};
  let scripts = [];
  const changes = (name, job) => async (...args) => {
    await calls.fault?.(name, "before", ...args);
    const result = await job(...args);
    await calls.fault?.(name, "after", ...args);
    return result;
  };
  const check = added => {
    if (added.some(({id}) => id === calls.refused))
      throw new Error("refused");
  };
  const picked = (from, names) => structuredClone(Object.fromEntries([names].flat().filter(name => name in from).map(name => [name, from[name]])));
  globalThis.chrome = {
    i18n: {getUILanguage: () => files.ui || "en-US"},
    action: {setBadgeText: async ({text}) => { calls.badge = text; }},
    extension: {isAllowedIncognitoAccess: async () => Boolean(calls.windows)},
    windows: {getAll: async () => calls.windows || []},
    alarms: {create: async (...args) => calls.alarm = args, onAlarm: event()},
    declarativeNetRequest: {
      updateEnabledRulesets: changes("rulesets", async ({enableRulesetIds = [], disableRulesetIds = []}) => {
        if (enableRulesetIds.includes(calls.full))
          throw new Error("The set of enabled rulesets exceeds the rule count limit.");
        disableRulesetIds.forEach(id => rules.enabled.delete(id));
        enableRulesetIds.forEach(id => rules.enabled.add(id));
      }),
      getEnabledRulesets: async () => [...rules.enabled],
      getDynamicRules: async () => rules.dynamic,
      getSessionRules: async () => rules.session,
      updateSessionRules: async ({removeRuleIds = [], addRules = []}) => {
        if (calls.noSession)
          throw new Error("no session rules");
        rules.session = [...rules.session.filter(rule => !removeRuleIds.includes(rule.id)), ...addRules];
      },
      updateDynamicRules: changes("dynamic", async ({removeRuleIds = [], addRules = []}) => {
        const next = [...rules.dynamic.filter(rule => !removeRuleIds.includes(rule.id)), ...addRules];
        if (new Set(next.map(({id}) => id)).size < next.length)
          throw new Error("Rule does not have a unique ID.");
        if (next.length > calls.limit)
          throw new Error("too many rules");
        rules.dynamic = structuredClone(next).sort((one, other) => one.id - other.id);
      }),
      getDisabledRuleIds: async ({rulesetId}) => rules.disabled[rulesetId] || [],
      updateStaticRules: changes("static", async ({rulesetId, enableRuleIds = [], disableRuleIds = []}) => {
        rules.disabled[rulesetId] = [...new Set([...rules.disabled[rulesetId] || [], ...disableRuleIds])].filter(id => !enableRuleIds.includes(id));
      }),
      setExtensionActionOptions: async () => undefined,
      isRegexSupported: async ({regex}) => ({isSupported: regex.length < 50})
    },
    permissions: {contains: async () => !calls.noAccess, getAll: async () => calls.consent ? {data_collection: calls.consent} : {}, onAdded: event(), onRemoved: event()},
    runtime: {
      getURL: path => `chrome-extension://plugin/${path}`, getManifest: () => ({version: "0", declarative_net_request: {rule_resources: [...LISTS.map(id => ({id, enabled: true})), ...["cookies", "french"].map(id => ({id, enabled: false}))]}}),
      onInstalled: event(), onStartup: event(), onMessage: event(), getPlatformInfo: async () => ({}), setUninstallURL: async url => { calls.goodbye = url; }
    },
    scripting: {
      executeScript: async details => calls.executed = details,
      insertCSS: async details => calls.css.push(details),
      getRegisteredContentScripts: async () => scripts,
      registerContentScripts: changes("register", async added => {
        calls.registered++;
        await calls.wait?.();
        if (added.some(({id}) => scripts.some(script => script.id === id)))
          throw new Error("registered twice");
        check(added);
        scripts.push(...added.map(kept));
      }),
      updateContentScripts: changes("update", async changed => {
        await calls.wait?.();
        if (changed.some(({id}) => !scripts.some(script => script.id === id)))
          throw new Error("no such script");
        check(changed);
        scripts = scripts.map(script => {
          const change = changed.find(({id}) => id === script.id);
          return change ? kept({...script, persistAcrossSessions: false, ...change}) : script;
        });
      }),
      unregisterContentScripts: changes("unregister", async ({ids}) => { scripts = scripts.filter(script => !ids.includes(script.id)); })
    },
    storage: {local: {
      get: async names => picked(store, names),
      set: changes("store", async values => void Object.assign(store, structuredClone(values))),
      remove: changes("remove", async names => [names].flat().forEach(name => delete store[name]))
    }, session: {
      get: async names => picked(session, names),
      set: async values => Object.assign(session, structuredClone(values))
    }},
    commands: {onCommand: event()},
    contextMenus: {onClicked: event(), removeAll: done => done(), create: item => { calls.menu = item; }},
    tabs: {
      goBack: async id => { if (!calls.back) throw new Error("no page before"); calls.back.push(id); }, update: async (id, change) => { calls.updated = [id, change.url]; }, reload: async id => { calls.reloaded = id; }, query: async () => Object.values(calls.tabs),
      onCreated: event(), onUpdated: event(), onRemoved: event(), get: async id => calls.tabs[id], remove: async id => calls.removed.push(id),
      sendMessage: async (...args) => calls.sent.push(args), create: async ({url}) => calls.opened.push(url)
    },
    webRequest: {onErrorOccurred: event(), onBeforeRequest: event()}
  };
  globalThis.fetch = async url => {
    if (textsAt(url))
      return new Response(readFileSync(new URL(`../src/${textsAt(url)}`, import.meta.url)));
    const name = String(url).replace(/^chrome-extension:\/\/plugin\/(?:data\/)?|\.json$/g, "");
    return new Response(name in files ? JSON.stringify(files[name]) : null, {status: name in files ? 200 : 404});
  };
  const restart = () => events.forEach(listeners => listeners.splice(0));
  return {store, session, calls, rules, scripts: () => scripts, restart};
}
