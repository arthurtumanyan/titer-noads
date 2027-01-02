# TiterNoAds

**Free, open-source, privacy-first ad blocker. Your web. Your rules.**

TiterNoAds is a free, open-source, privacy-first browser extension that blocks advertisements, trackers, and known malicious websites. It works independently of the Titer network gateway and requires no account to use its filtering features.

https://noads.titer.network

## What it does

- Blocks requests to ad servers and trackers before they are sent
- Hides ads that are built into a page, and closes the gaps
- Takes ads out of YouTube's videos, home page, search and Shorts
- Closes tabs that ads open
- Closes malware, phishing and fake shop sites, with a page that says why
- Lets a person point at anything on a page and hide it
- If switched on: hides cookie notices, AI summaries, newsletter boxes, app and notification prompts and social buttons, blocks support chats, blocks what AI services and the companies behind them collect, closes pornography and gambling sites, makes the browser harder to recognise, and tells sites not to sell or share data
- Speaks nine languages: English, German, French, Spanish, Italian, Portuguese, Dutch, Russian and Ukrainian. It follows the browser, or the choice in the settings
- Makes no paid exceptions: advertisers cannot pay to bypass the filtering rules

## Browsers

Chrome 137 or later and Firefox 142 or later; both packages use Manifest V3. Measured with Chrome 158 and Firefox 162. Edge, Brave, Opera and Vivaldi are built on the same base as Chrome, and Firefox for Android takes the Firefox package: it is expected to work there.

## Install

https://noads.titer.network says where to get it. The plugin built from this source alone blocks next to nothing: see below.

## The lists

titer has its own lists. They come with the plugin, which looks for newer ones twice a day, and are not part of this repository: `lists/` holds a few made-up filters, enough to build the plugin and to test it. Replace them with lists of your own in the same syntax to use what you build.

## Privacy

Filtering takes place locally in the browser. TiterNoAds does not transmit browsing history or page content to Titer servers, and no account is needed. Usage statistics are optional and disabled by default; the settings say what they hold. The plugin asks adblock.titer.network for newer lists twice a day, which is part of the filtering. Privacy policy: https://titer.network/privacy/

## Business model

TiterNoAds is free and open source. We do not sell user data, and advertisers cannot pay us to bypass our filtering rules.

## The Titer ecosystem

TiterNoAds is the browser-level component of the Titer ecosystem. It works independently and does not require a separate Titer gateway. When used together with a locally deployed [Titer](https://github.com/arthurtumanyan/titer) gateway, it can also display network-level filtering statistics.

## Build

```sh
make            # builds build/plugin
make dist       # the packages for both browsers, in dist/
make check      # eslint and the tests; those about titer's whole lists are left out
```

Node.js 22.15 or later, git and zip are needed; the tests also take jsdom and eslint from npm.

## Help

A site that breaks or an ad that stays: open an issue, or write to support@titer.network. For a change of the code see CONTRIBUTING.md, for a vulnerability SECURITY.md.

## Licence

AGPL-3.0-only (LICENSE).
