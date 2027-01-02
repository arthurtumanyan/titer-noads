/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * The texts in the language that a person chose, or in the browser's. They are in the browser's own form,
 * _locales/LANGUAGE/messages.json, from which it takes the name of the plugin by itself; its getMessage() knows no choice,
 * so the pages read the files. $1 to $9 stand for values, <1>...</1> for the first element within a text.
 */
export const LANGUAGES = {en: "English", de: "Deutsch", es: "Español", fr: "Français", it: "Italiano", nl: "Nederlands", pt: "Português", ru: "Русский", uk: "Українська"};

/* {text, locale}: the language of the texts, and the one for numbers and dates, which may have a country. */
export function languageFor(chosen, browser) {
  if (Object.hasOwn(LANGUAGES, chosen || ""))
    return {text: chosen, locale: chosen};
  const text = (browser || "en").split(/[-_]/)[0];
  return Object.hasOwn(LANGUAGES, text) && text !== "en" ? {text, locale: browser.replaceAll("_", "-")} : {text: "en", locale: "en"};
}

export const withValues = (message, values) => message.replace(/\$([1-9])/g, (_, at) => String(values[at - 1] ?? ""));

/* An error that a page can say in its language: each part is [key, ...values]. The English text is for everything else. */
export const told = (text, ...parts) => Object.assign(new Error(text), {told: parts});

const read = async language => (await fetch(chrome.runtime.getURL(`_locales/${language}/messages.json`))).json();

/* {t, say, number, date, moment, language}. Read anew each time: the worker may outlive a change of the language. */
export async function speak() {
  const {settings} = await chrome.storage.local.get("settings"), {text, locale} = languageFor(settings?.language, chrome.i18n?.getUILanguage());
  const messages = await read(text).catch(() => read("en"));
  const t = (key, ...values) => withValues(messages[key]?.message ?? "", values);
  return {
    t, language: text,
    say: ({told: parts, error}) => parts?.map(([key, ...values]) => t(key, ...values)).join(" ") || error,
    number: value => value.toLocaleString(locale),
    date: value => value.toLocaleDateString(locale, {day: "numeric", month: "short", year: "numeric"}),
    moment: value => value.toLocaleString(locale)
  };
}

/* Puts a text into an element. The elements within it stay the same ones, with their addresses and names. */
function put(element, text) {
  const inner = [...element.children];
  element.replaceChildren(...text.split(/(<([1-9])>.*?<\/\2>)/).flatMap((part, at, parts) => {
    if (at % 3 === 2)
      return [];
    const [, number, words] = at % 3 === 1 ? /^<(\d)>(.*)<\/\d>$/.exec(part) : [];
    if (!number)
      return part ? [part] : [];
    inner[number - 1].textContent = words;
    return [inner[parts[at + 1] - 1]];
  }));
}

/* The page's own texts are English. It is not shown before they are in the right language (src/ui.css). */
export async function translate() {
  const spoken = await speak(), root = document.documentElement;
  if (spoken.language !== "en") {
    document.querySelectorAll("[data-t]").forEach(element => put(element, spoken.t(element.dataset.t)));
    for (const element of document.querySelectorAll("[data-t-label]")) {
      const label = spoken.t(element.dataset.tLabel);
      element.setAttribute("aria-label", label);
      if (element.title)
        element.title = label;
    }
    root.lang = spoken.language;
  }
  root.classList.remove("wait");
  return spoken;
}
