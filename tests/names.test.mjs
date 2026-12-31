/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Under which name a site is switched off, so that no other site goes with it.
 */
import assert from "node:assert/strict";
import {test} from "node:test";
import {namesIn, siteOf} from "../src/lib/names.js";

const sites = (cases, message) => {
  for (const [host, name] of Object.entries(cases))
    assert.equal(siteOf(`https://${host}/a`), name, `${host}: ${message}`);
};

test("www. is left out only where what stays is one site", () => {
  sites({"www.example.com": "example.com", "www.bbc.co.uk": "bbc.co.uk", "www.me.github.io": "me.github.io", "www.news.example": "news.example"}, "the site with all below it");
  sites({"www.co.uk": "www.co.uk", "www.github.io": "www.github.io", "www.blogspot.com": "www.blogspot.com", "www.com": "www.com"}, "strangers have sites under the rest");
  sites({"www.localhost": "www.localhost", "www.xn--p1ai": "www.xn--p1ai"}, "one label is no site of its own");
  sites({"m.example.com": "m.example.com", "www2.example.com": "www2.example.com", "localhost": "localhost", "127.0.0.1": "127.0.0.1", "[::1]": "[::1]", "www.пример.рф": "xn--e1afmkfd.xn--p1ai"}, "as it is");
});

test("the endings with a star and the names taken out of them are known", () => {
  sites({"www.anything.ck": "www.anything.ck", "www.www.ck": "www.ck"}, "*.ck and !www.ck");
});

test("an ending under which strangers have sites is no site", () => {
  sites({"co.uk": "", "github.io": "", "com": ""}, "nothing");
  assert.deepEqual(namesIn("com co.uk *.github.io example.com https://www.co.uk/x localhost 192.0.2.1 [::1] пример.рф http://a..b/ .. a b.c.d"),
    ["example.com", "www.co.uk", "localhost", "192.0.2.1", "[::1]", "xn--e1afmkfd.xn--p1ai", "a", "b.c.d"]);
});
