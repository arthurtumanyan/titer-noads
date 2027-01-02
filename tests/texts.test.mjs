/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The plugin's own texts: each is there in every language, with the same values and elements, and a person's choice is followed.
 */
import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {fakeBrowser} from "./browser.mjs";

const SRC = new URL("../src/", import.meta.url), read = name => readFileSync(new URL(name, SRC), "utf8");
const PAGES = ["options.html", "popup.html", "welcome.html", "blocked.html"];
const scripts = [...readdirSync(SRC), ...readdirSync(new URL("lib/", SRC)).map(name => `lib/${name}`)].filter(name => name.endsWith(".js"));
const messages = language => Object.fromEntries(Object.entries(JSON.parse(read(`_locales/${language}/messages.json`))).map(([key, {message}]) => [key, message]));

const browser = fakeBrowser({cosmetic: {selectors: [], broad: [], generic: {}, hosts: {}, lifted: {}, pages: []}, popups: [], base: {base: "b1", groups: []}, update: {url: "", key: ""}, lists: {rulesets: [], leftOut: 0}});
const {LANGUAGES, languageFor, speak, told, withValues} = await import("../src/lib/language.js");
const texts = Object.fromEntries(Object.keys(LANGUAGES).map(language => [language, messages(language)]));
const english = texts.en;
const marks = text => text.match(/\$[1-9]|<\/?[1-9]>/g)?.sort() || [];

test("each language has every text, with the same values and elements", () => {
  assert.deepEqual(readdirSync(new URL("_locales/", SRC)).sort(), Object.keys(LANGUAGES).sort());
  for (const [language, own] of Object.entries(texts)) {
    assert.deepEqual(Object.keys(own).sort(), Object.keys(english).sort(), language);
    for (const [key, text] of Object.entries(own)) {
      assert.ok(text.trim() === text && text, `${language} ${key}`);
      assert.deepEqual(marks(text), marks(english[key]), `${language} ${key}`);
      assert.deepEqual([...text.matchAll(/<([1-9])>.*?<\/\1>/g)].length * 2, marks(text).filter(mark => mark.startsWith("<")).length, `${language} ${key}`);
    }
  }
});

test("no text was left in English", () => {
  /* Words that a language shares with English. */
  const shared = {de: ["version"], fr: ["version"], it: ["privacy_title"], nl: ["privacy_title", "privacy", "list_privacy", "th_filters"]};
  for (const [language, own] of Object.entries(texts))
    if (language !== "en")
      assert.deepEqual(Object.keys(own).filter(key => own[key] === english[key]).sort(), (shared[language] || []).sort(), language);
});

test("Russian and Ukrainian have no letter of the other, or a Latin one within a word", () => {
  for (const [language, wrong] of [["ru", /[іїєґІЇЄҐ]/], ["uk", /[ыэъёЫЭЪЁ]/]])
    for (const [key, text] of Object.entries(texts[language])) {
      assert.doesNotMatch(text, wrong, `${language} ${key}`);
      assert.doesNotMatch(text, /[а-яёіїєґ][a-z]|[a-z][а-яёіїєґ]/i, `${language} ${key}`);
    }
});

test("the stores take the names and descriptions", () => {
  for (const [language, {app_name: name, app_description: description}] of Object.entries(texts))
    assert.ok(name.startsWith("TiterNoAds") && name.length <= 45 && description.length <= 132, `${language} ${name.length} ${description.length}`);
});

test("the pages hold the English texts, and every text in them has a key", () => {
  const plain = html => html.replace(/\s+/g, " ").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&").trim();
  for (const page of PAGES) {
    const html = read(page);
    let count = 0;
    const rest = html.replace(/<(\w+)([^>]*?) data-t="(\w+)"([^>]*)>([\s\S]*?)<\/\1>/g, (_all, _tag, _before, key, _after, body) => {
      let at = 0;
      const text = plain(body.replace(/<(\w+)[^>]*>([\s\S]*?)<\/\1>/g, (_inner, _name, words) => { at++; return `<${at}>${words}</${at}>`; }));
      assert.equal(text, english[key], `${page} ${key}`);
      count++;
      return "";
    });
    for (const [, label, key] of html.matchAll(/aria-label="([^"]+)" data-t-label="(\w+)"/g))
      assert.equal(label, english[key], page);
    assert.ok(count && !/data-t="/.test(rest), page);
    assert.deepEqual(rest.replace(/<[^>]*>/g, "\n").split("\n").map(line => line.trim()).filter(line => /[a-z]{2}/i.test(line) && !/^TiterNoAds$/.test(line)), [], page);
  }
});

test("every key that is asked for is there, and every text is used", () => {
  const code = scripts.map(read).join("\n"), manifest = read("manifest.json");
  const asked = new Set([...PAGES.flatMap(page => [...read(page).matchAll(/data-t(?:-label)?="(\w+)"/g)].map(([, key]) => key)),
    ...[...code.matchAll(/\bt\("(\w+)"/g)].map(([, key]) => key), ...[...code.matchAll(/(?:told: \[|\? \[|\.", |switched", |`, |: \[\], )\[+"(\w+)"/g)].map(([, key]) => key),
    ...[...manifest.matchAll(/__MSG_(\w+)__/g)].map(([, key]) => key)]);
  const composed = key => /^(why|pick|closed|list)_/.test(key);
  for (const key of asked)
    assert.ok(key in english, `no text for ${key}`);
  assert.deepEqual(Object.keys(english).filter(key => !asked.has(key) && !composed(key)), []);
  const lists = JSON.parse(readFileSync(new URL("../lists/lists.json", import.meta.url), "utf8"));
  for (const {id, title} of lists)
    assert.equal(english[`list_${id.replaceAll("-", "_")}`], title);
});

test("the language is the chosen one, or the browser's, or English", () => {
  for (const [chosen, ui, text, locale] of [["", "de-AT", "de", "de-AT"], ["", "pt_BR", "pt", "pt-BR"], ["", "uk", "uk", "uk"], ["", "ja", "en", "en"], ["", "en-GB", "en", "en"], ["", undefined, "en", "en"],
    ["ru", "de-AT", "ru", "ru"], ["en", "de", "en", "en"], ["xx", "fr", "fr", "fr"], ["constructor", "fr", "fr", "fr"], [undefined, "constructor", "en", "en"]])
    assert.deepEqual(languageFor(chosen, ui), {text, locale}, `${chosen} ${ui}`);
});

test("values are put in as they are", () => {
  assert.equal(withValues("$2 of $1", ["$2", "b"]), "b of $2");
  assert.equal(withValues("||a^$font $1", [7]), "||a^$font 7");
});

test("an error is told in the person's language, and one that only the browser knows in its own words", async () => {
  browser.store.settings = {language: "de"};
  const {say, t, number} = await speak(), error = told("English", ["loaded_partly"], ["no_room", "ads"]);
  assert.equal(error.message, "English");
  assert.equal(say({error: error.message, told: error.told}), `${texts.de.loaded_partly} ${texts.de.no_room.replace("$1", "ads")}`);
  assert.equal(say({error: "QuotaExceeded"}), "QuotaExceeded");
  assert.equal(t("no such key"), "");
  assert.equal(number(12345), "12.345");
});

test("a choice is kept beside the settings, changes the browser's menu, and reaches the tool for hiding", async () => {
  delete browser.store.settings;
  await import("../src/background.js");
  const page = {url: "chrome-extension://plugin/options.html"}, listener = (message, sender = page) => new Promise(done => chrome.runtime.onMessage.fire(message, sender, done));
  assert.equal((await listener({type: "language", language: "xx"})).error, "not a language of the plugin");
  assert.equal((await listener({type: "language", language: "fr"}))?.error, undefined);
  assert.deepEqual(browser.store.settings, {language: "fr"}, "which lists start switched on is not written down");
  assert.equal(browser.calls.menu.title, texts.fr.hide_here);
  const {settings} = await listener({type: "state"});
  assert.equal(settings.language, "fr");
  await listener({type: "change", settings: {signal: true}});
  assert.equal(browser.store.settings.language, "fr", "another change keeps it");
  const given = [], before = chrome.scripting.executeScript;
  chrome.scripting.executeScript = async details => void given.push(details);
  await listener({type: "pick", tabId: 3});
  chrome.scripting.executeScript = before;
  assert.equal(given[0].args[0].hide, texts.fr.pick_hide);
  assert.ok(Object.values(given[0].args[0]).every(Boolean));
  assert.deepEqual(given[1].files, ["picker.js"]);
  assert.equal((await listener({type: "language", language: ""}))?.error, undefined);
  assert.equal(browser.calls.menu.title, english.hide_here);
});
