/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Who is behind the names that are blocked most often. Only the menu loads this, when it lists them.
 */
import {nameAndParents} from "./names.js";

const COMPANIES = {
  Adobe: "demdex.net omtrdc.net 2o7.net everesttech.net adobedtm.com",
  Amazon: "amazon-adsystem.com assoc-amazon.com",
  AppNexus: "adnxs.com adnxs-simple.com",
  ByteDance: "analytics.tiktok.com byteoversea.com ibytedtos.com",
  Cloudflare: "cloudflareinsights.com",
  Comscore: "scorecardresearch.com zqtk.net",
  Criteo: "criteo.com criteo.net",
  Google: "doubleclick.net googlesyndication.com googleadservices.com googletagmanager.com googletagservices.com google-analytics.com 2mdn.net adservice.google.com admob.com app-measurement.com",
  Hotjar: "hotjar.com hotjar.io",
  "Index Exchange": "casalemedia.com indexww.com",
  "Integral Ad Science": "adsafeprotected.com",
  DoubleVerify: "doubleverify.com",
  LiveRamp: "rlcdn.com pippio.com",
  "Mail.ru": "mail.ru mradx.net vk-portal.net",
  Magnite: "rubiconproject.com",
  Meta: "facebook.net connect.facebook.com",
  Microsoft: "clarity.ms bat.bing.com ads.microsoft.com adsymptotic.com",
  "New Relic": "nr-data.net newrelic.com",
  Nielsen: "imrworldwide.com",
  OpenX: "openx.net",
  Oracle: "bluekai.com addthis.com moatads.com",
  Outbrain: "outbrain.com outbrainimg.com zemanta.com",
  PubMatic: "pubmatic.com",
  Quantcast: "quantserve.com quantcount.com",
  Rambler: "rambler.ru",
  Segment: "segment.com segment.io",
  Sentry: "sentry.io sentry-cdn.com",
  Snap: "sc-static.net tr.snapchat.com",
  Taboola: "taboola.com taboolasyndication.com",
  "The Trade Desk": "adsrvr.org",
  X: "ads-twitter.com analytics.twitter.com",
  Yahoo: "advertising.com adtechus.com yieldmanager.com",
  Yandex: "an.yandex.ru mc.yandex.ru mc.yandex.com yandexadexchange.net adfox.ru yastatic.net"
};
const OWNER = new Map(Object.entries(COMPANIES).flatMap(([company, names]) => names.split(" ").map(name => [name, company])));

const ownerOf = host => nameAndParents(host).map(name => OWNER.get(name)).find(Boolean);

/* [host, count] pairs joined under their company; a name whose company is not known stands for itself. */
export function byCompany(pairs, others = "other sites") {
  const sums = new Map();
  for (const [host, count] of pairs) {
    const name = ownerOf(host) || host.replace(/^www\./, "") || others;
    sums.set(name, (sums.get(name) || 0) + count);
  }
  return [...sums].sort(([, a], [, b]) => b - a);
}
