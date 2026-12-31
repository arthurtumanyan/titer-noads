/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {test} from "node:test";
import {routerStatus} from "../src/lib/router.js";

const row = (host, denied) => ({host, conns: 9, denied, up: 0, down: 0});

test("the router's refusals are sorted, and what it let through is left out", async () => {
  globalThis.fetch = async url => {
    assert.equal(url, "http://192.168.1.1:9100/stats?top=1000");
    return Response.json({version: "1.0.0", connections: {accepted: 30, denied: 9}, hosts: [row("a.example", 2), row("b.example", 0), row("c.example", 7)]});
  };
  const {denied, refused} = await routerStatus("http://192.168.1.1:9100");
  assert.deepEqual([denied, refused.map(({host}) => host)], [9, ["c.example", "a.example"]]);
});

test("a router that asks for a login or is away gives a reason", async () => {
  globalThis.fetch = async () => new Response("", {status: 401});
  assert.match((await routerStatus("http://192.168.1.1:9100")).error, /login/);
  globalThis.fetch = async () => Promise.reject(new TypeError("away"));
  assert.equal((await routerStatus("http://192.168.1.1:9100")).error, "away");
});

test("rows of a router that name no host are left out", async () => {
  globalThis.fetch = async () => Response.json({version: "1", connections: {accepted: 1, denied: 1}, hosts: [null, {host: 5, denied: 3}, {host: "a.example", denied: "9"}, row("b.example", 1)]});
  assert.deepEqual((await routerStatus("http://192.168.1.1:9100")).refused.map(({host}) => host), ["b.example"]);
});

const ADDRESS = "http://192.168.1.1:9100";
const answers = (body, init) => async () => Response.json(body, init);
const sound = more => ({version: "1", connections: {accepted: 1, denied: 1}, hosts: [row("a.example", 1)], ...more});

test("the question follows no redirect and takes nothing from a cache", async () => {
  let asked;
  globalThis.fetch = async (_url, options) => {
    asked = options;
    return Response.json(sound());
  };
  await routerStatus(ADDRESS);
  assert.deepEqual([asked.redirect, asked.cache, asked.credentials], ["error", "no-store", "omit"]);
});

test("an answer that is not a good one is not read", async () => {
  globalThis.fetch = answers(sound(), {status: 500});
  assert.match((await routerStatus(ADDRESS)).error, /500/);
});

test("an answer without end is cut off", async () => {
  let sent = 0, stopped = false;
  globalThis.fetch = async () => new Response(new ReadableStream({
    pull: source => {
      sent += 1 << 16;
      source.enqueue(new Uint8Array(1 << 16).fill(32));
      if (sent > 1 << 26)
        source.close();
    },
    cancel: () => { stopped = true; }
  }));
  assert.match((await routerStatus(ADDRESS)).error, /too long/);
  assert.deepEqual([stopped, sent < 1 << 23], [true, true]);
});

test("as many rows as were asked for fit, and no more are taken", async () => {
  const long = at => ({host: `${at}.${"a".repeat(240)}.example`, conns: 1e12, denied: 1e12, up: 1e15, down: 1e15});
  globalThis.fetch = answers(sound({hosts: Array.from({length: 1200}, (_, at) => long(at))}));
  assert.equal((await routerStatus(ADDRESS)).refused.length, 1000);
});

test("a version or numbers of another kind are no answer of titer", async () => {
  for (const wrong of [{version: {}}, {version: "x".repeat(101)}, {connections: {accepted: "1", denied: 1}}, {connections: {accepted: 1}}, {connections: null}, {hosts: {}}]) {
    globalThis.fetch = answers(sound(wrong));
    assert.match((await routerStatus(ADDRESS)).error, /not one of titer/, JSON.stringify(wrong));
  }
});
