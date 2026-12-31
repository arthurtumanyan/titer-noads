/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Runs src/youtube.js in a page of its own against answers built after those YouTube gives.
 */
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {gunzipSync, gzipSync} from "node:zlib";
import {JSDOM} from "jsdom";

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const SCRIPT = read("src/youtube.js").replace("__SHAPE__", () => read("shapes/youtube.json"));

const video = id => ({richItemRenderer: {content: {videoRenderer: {videoId: id}}, trackingParams: "t"}});
const tile = () => ({richItemRenderer: {content: {adSlotRenderer: {fulfillmentContent: {}}}, trackingParams: "t", rowIndex: 0}});
const player = (id = "v1", more = {}) => ({
  responseContext: {}, playabilityStatus: {status: "OK"}, videoDetails: {videoId: id}, streamingData: {formats: [{itag: 18}]}, ...more
});
const ads = {adPlacements: [{adPlacementRenderer: {}}], playerAds: [{playerLegacyDesktopWatchAdsRenderer: {}}], adSlots: [{adSlotRenderer: {}}]};
const request = {context: {client: {clientName: "WEB"}}, videoId: "v1", playbackContext: {contentPlaybackContext: {}}};

function open({url = "https://www.youtube.com/watch?v=v1", answer = () => "{}"} = {}) {
  const {window} = new JSDOM("<!doctype html><body></body>", {url, runScripts: "outside-only", pretendToBeVisual: true});
  const sent = [];
  Object.assign(window, {Response, Request, ReadableStream, TextDecoder, TextEncoder, CompressionStream, DecompressionStream});
  window.fetch = async (resource, options) => {
    sent.push({url: String(resource.url || resource), body: options?.body, resource});
    const made = answer(sent.at(-1), sent.length);
    return made instanceof Response ? made : new Response(typeof made === "string" ? made : JSON.stringify(made));
  };
  window.eval(SCRIPT);
  return {window, sent, plain: value => JSON.parse(JSON.stringify(value))};
}

const PLAYER = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const post = (page, url, body) => page.window.fetch(url, {method: "POST", body: JSON.stringify(body)});

test("the first answers of a page lose their ads and keep the rest", () => {
  const page = open();
  page.window.eval(`var ytInitialPlayerResponse = ${JSON.stringify(player("v1", ads))};
    var ytInitialData = ${JSON.stringify({contents: {richGridRenderer: {contents: [tile(), video("a"), tile(), video("b")]}}})};`);
  assert.deepEqual(page.plain(page.window.ytInitialPlayerResponse), player("v1"));
  assert.deepEqual(page.plain(page.window.ytInitialData), {contents: {richGridRenderer: {contents: [video("a"), video("b")]}}});
  page.window.close();
});

test("an entry that held only an ad goes, an empty one that never did stays", async () => {
  const source = {
    results: [{itemSectionRenderer: {contents: [{adSlotRenderer: {}}], trackingParams: "t"}},
      {itemSectionRenderer: {contents: [{adSlotRenderer: {}}, {videoRenderer: {videoId: "a"}}]}}],
    onResponseReceivedActions: [{appendContinuationItemsAction: {continuationItems: [tile(), video("c")]}}],
    chatInputViewModel: {image: {sources: [{}]}}
  };
  const page = open({answer: () => source});
  const answer = await (await post(page, "https://www.youtube.com/youtubei/v1/next", {})).json();
  assert.deepEqual(answer, {
    results: [{itemSectionRenderer: {contents: [{videoRenderer: {videoId: "a"}}]}}],
    onResponseReceivedActions: [{appendContinuationItemsAction: {continuationItems: [video("c")]}}],
    chatInputViewModel: {image: {sources: [{}]}}
  });
  page.window.close();
});

test("advertising shorts leave the sequence", async () => {
  const entry = isAd => ({command: {reelWatchEndpoint: {videoId: "s", adClientParams: {isAd}}}});
  const page = open({answer: () => ({entries: [entry(true), entry(false)]})});
  const answer = await (await post(page, "https://www.youtube.com/youtubei/v1/reel/reel_watch_sequence", {})).json();
  assert.deepEqual(answer, {entries: [entry(false)]});
  page.window.close();
});

test("a player answer inside a list, and one read with JSON.parse, are cleaned too", async () => {
  const page = open({answer: () => [{playerResponse: player("v1", ads)}, {watchNextResponse: {}}]});
  const answer = await (await post(page, "https://www.youtube.com/youtubei/v1/get_watch", {})).json();
  assert.deepEqual(answer, [{playerResponse: player("v1")}, {watchNextResponse: {}}]);
  assert.deepEqual(page.plain(page.window.JSON.parse(JSON.stringify(player("v2", ads)))), player("v2"));
  page.window.close();
});

test("a video is asked for without ads", async () => {
  const page = open({answer: () => player("v1")});
  await post(page, PLAYER, request);
  assert.deepEqual(page.sent.map(({body}) => JSON.parse(body)), [{...request, params: "eAFgAQ"}]);
  page.window.close();
});

test("a video that is opened starts with sound, a preview stays silent", async () => {
  const audio = more => player("v1", {playerConfig: {audioConfig: {loudnessDb: 1, ...more}}});
  const asked = graftUrl => ({...request, context: {client: {clientName: "WEB", mainAppWebInfo: {graftUrl}}}});
  const page = open({answer: () => audio({muteOnStart: true})});
  for (const address of ["/shorts/v1", "https://www.youtube.com/watch?v=v1"])
    assert.deepEqual(await (await post(page, PLAYER, asked(address))).json(), audio());
  assert.deepEqual(await (await post(page, PLAYER, asked("https://www.youtube.com/watch?v=other"))).json(), audio({muteOnStart: true}));
  page.window.close();
  const inList = open({answer: () => [{playerResponse: audio({muteOnStart: true})}, {watchNextResponse: {}}]});
  const {context, ...playerRequest} = asked("/watch?v=v1");
  const answer = await (await post(inList, "https://www.youtube.com/youtubei/v1/get_watch", {context, playerRequest})).json();
  assert.deepEqual(answer, [{playerResponse: audio()}, {watchNextResponse: {}}]);
  inList.window.close();
});

const WATCH = "https://www.youtube.com/youtubei/v1/get_watch?prettyPrint=false";
const asksToWatch = {context: {client: {clientName: "WEB", mainAppWebInfo: {graftUrl: "/watch?v=v1"}}}, playerRequest: {videoId: "v1", playbackContext: {contentPlaybackContext: {}}}};

/* An answer that comes in parts, each when the test says so. */
function inParts() {
  let out;
  const bytes = new TextEncoder(), stream = new ReadableStream({start: controller => void (out = controller)});
  return {answer: new Response(stream, {headers: {"content-type": "application/json"}}), send: text => out.enqueue(bytes.encode(text)), end: () => out.close(), fail: error => out.error(error)};
}

const late = {late: true}, soon = promise => Promise.race([promise, new Promise(done => setTimeout(done, 500, late))]);

test("what the player needs is passed on before the rest of the answer is there, and both without ads", async () => {
  const parts = inParts(), page = open({answer: () => parts.answer});
  const asked = post(page, WATCH, asksToWatch);
  const first = JSON.stringify({playerResponse: player("v1", {...ads, title: 'a "}],[{" \\', playerConfig: {audioConfig: {muteOnStart: true}}})}), middle = first.indexOf("\\") + 1;
  parts.send(`[${first.slice(0, middle)}`);
  parts.send(first.slice(middle));
  const answer = await soon(asked);
  assert.notEqual(answer, late, "the answer waits for its end");
  const reader = answer.body.getReader(), text = new TextDecoder();
  const begin = text.decode((await soon(reader.read())).value);
  assert.deepEqual(JSON.parse(`${begin}]`), [{playerResponse: player("v1", {title: 'a "}],[{" \\', playerConfig: {audioConfig: {}}})}]);
  parts.send(`,\r\n${JSON.stringify({watchNextResponse: {contents: [tile(), video("ü")]}})}\r\n]`);
  parts.end();
  let rest = "";
  for (let part; !(part = await reader.read()).done;)
    rest += text.decode(part.value, {stream: true});
  assert.deepEqual(JSON.parse(begin + rest)[1], {watchNextResponse: {contents: [video("ü")]}});
  assert.equal(page.sent.length, 1);
  page.window.close();
});

test("an answer in parts is cut anywhere, even within a letter, and comes out whole", async () => {
  const list = [{watchNextResponse: {title: "é€😀 \"[{"}}, {playerResponse: player("v1", ads)}, {other: []}, 5], bytes = new TextEncoder().encode(JSON.stringify(list));
  const cut = new ReadableStream({start(controller) {
    bytes.forEach(byte => controller.enqueue(new Uint8Array([byte])));
    controller.close();
  }});
  const page = open({answer: () => new Response(cut, {headers: {"content-type": "application/json"}})});
  assert.deepEqual(await (await post(page, WATCH, asksToWatch)).json(), [list[0], {playerResponse: player("v1")}, {other: []}, 5]);
  page.window.close();
});

test("a refused video is asked for again though its answer comes in parts, and later ads give up the way of asking", async () => {
  const page = open({answer: ({body}) => /eAFgAQ/.test(body) ? [{playerResponse: {playabilityStatus: {status: "UNPLAYABLE"}}}, {watchNextResponse: {}}] : [{playerResponse: player("v1", ads)}, {watchNextResponse: {}}]});
  assert.deepEqual(await (await post(page, WATCH, asksToWatch)).json(), [{playerResponse: player("v1")}, {watchNextResponse: {}}]);
  assert.equal(page.sent.length, 2);
  page.window.close();
  const other = open({answer: () => [{playerResponse: player("v1")}, {watchNextResponse: {results: 1, ...ads}}]});
  assert.deepEqual(await (await post(other, WATCH, asksToWatch)).json(), [{playerResponse: player("v1")}, {watchNextResponse: {results: 1}}]);
  await post(other, WATCH, asksToWatch);
  assert.equal(JSON.parse(other.sent[1].body).playerRequest.playbackContext.contentPlaybackContext.isInlinePlaybackNoAd, true);
  other.window.close();
});

test("a connection lost after the first part is heard of by the page, and one the page gives up is closed", async () => {
  const parts = inParts(), page = open({answer: () => parts.answer});
  parts.send(`[${JSON.stringify({playerResponse: player("v1")})}`);
  const answer = await soon(post(page, WATCH, asksToWatch));
  assert.notEqual(answer, late);
  parts.fail(new TypeError("lost"));
  await assert.rejects(answer.text(), /lost/);
  assert.equal(page.sent.length, 1);
  page.window.close();
  let closed = false;
  const stream = new ReadableStream({start: controller => controller.enqueue(new TextEncoder().encode(`[${JSON.stringify({playerResponse: player("v1")})},`)), cancel: () => void (closed = true)});
  const left = open({answer: () => new Response(stream)}), given = await soon(post(left, WATCH, asksToWatch));
  await given.body.cancel();
  await wait(20);
  assert.equal(closed, true);
  left.window.close();
});

test("a request packed with gzip is changed and packed again, and a heartbeat is no ad", async () => {
  const page = open({answer: () => player("v1", {adBreakHeartbeatParams: "x"})});
  const packed = () => new Request(PLAYER, {method: "POST", headers: {"content-encoding": "gzip"}, body: gzipSync(JSON.stringify(request))});
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await (await page.window.fetch(packed())).json(), player("v1"));
  for (const {resource} of page.sent)
    assert.equal(JSON.parse(gunzipSync(await resource.arrayBuffer())).params, "eAFgAQ");
  assert.equal(page.sent.length, 2);
  page.window.close();
});

test("a refused way of asking falls back to the page's own request and is not used again", async () => {
  const refused = {playabilityStatus: {status: "UNPLAYABLE"}};
  const page = open({answer: ({body}) => /eAFgAQ/.test(body) ? refused : player("v1", ads)});
  assert.deepEqual(await (await post(page, PLAYER, request)).json(), player("v1"));
  assert.deepEqual(JSON.parse(page.sent[1].body), request);
  await post(page, PLAYER, request);
  assert.equal(page.sent.length, 3);
  assert.equal(JSON.parse(page.sent[2].body).playbackContext.contentPlaybackContext.isInlinePlaybackNoAd, true);
  page.window.close();
});

test("a way of asking that brings ads all the same is left for the next", async () => {
  const page = open({answer: () => player("v1", ads)});
  for (let i = 0; i < 3; i++)
    assert.deepEqual(await (await post(page, PLAYER, request)).json(), player("v1"));
  const changes = page.sent.map(({body}) => JSON.parse(body))
    .map(body => body.params || body.playbackContext.contentPlaybackContext.isInlinePlaybackNoAd);
  assert.deepEqual(changes, ["eAFgAQ", true, undefined]);
  page.window.close();
});

test("a refused answer that announces ads gives up one way of asking, not two", async () => {
  const refused = {...ads, playabilityStatus: {status: "UNPLAYABLE"}};
  const page = open({answer: ({body}) => /eAFgAQ/.test(body) ? refused : player("v1")});
  await post(page, PLAYER, request);
  await post(page, PLAYER, request);
  assert.equal(JSON.parse(page.sent[2].body).playbackContext.contentPlaybackContext.isInlinePlaybackNoAd, true);
  page.window.close();
});

test("a video that is refused either way keeps YouTube's own answer", async () => {
  const refused = {playabilityStatus: {status: "LOGIN_REQUIRED"}, adSlots: []};
  const page = open({answer: () => refused});
  assert.equal((await (await post(page, PLAYER, request)).json()).playabilityStatus.status, "LOGIN_REQUIRED");
  page.window.close();
});

test("what is not understood passes through", async () => {
  const page = open({answer: () => 'not json "adSlots"'});
  assert.equal(await (await post(page, PLAYER, request)).text(), 'not json "adSlots"');
  const failed = open({answer: () => new Response("no", {status: 503})});
  const answer = await post(failed, PLAYER, request);
  assert.deepEqual([answer.status, await answer.text()], [503, "no"]);
  const other = open({answer: () => '{"adSlots":[1]}'});
  assert.equal(await (await post(other, "https://www.youtube.com/youtubei/v1/log_event", {})).text(), '{"adSlots":[1]}');
  [page, failed, other].forEach(({window}) => window.close());
});

test("the rebuilt answer keeps its status, headers and address", async () => {
  const page = open({answer: () => new Response(JSON.stringify(player("v1", ads)), {status: 200, headers: {"x-a": "b"}})});
  const answer = await post(page, PLAYER, request);
  assert.deepEqual([answer.status, answer.headers.get("x-a"), answer.ok], [200, "b", true]);
  page.window.close();
});

function withPlayer(page, {state = 3} = {}) {
  const {document} = page.window, element = document.createElement("div"), media = document.createElement("video");
  const calls = [];
  element.id = "movie_player";
  Object.assign(element, {
    getPlayerState: () => state, getPlayerResponse: () => player("v1"), loadVideoById: (...args) => calls.push(args)
  });
  Object.defineProperty(media, "buffered", {value: {length: 0}});
  Object.defineProperty(media, "duration", {value: 15});
  element.append(media);
  document.body.append(element);
  return {element, media, calls};
}

const wait = ms => new Promise(done => setTimeout(done, ms));

test("a video the page announced with ads is asked for once more, others are not", async () => {
  const start = more => `ytInitialPlayerResponse = ${JSON.stringify(player("v1", more))}`;
  const held = open(), clean = open(), playing = open(), later = open(), list = open({url: "https://www.youtube.com/watch?v=v1&list=x"});
  const players = [held, clean, playing, list, later].map(page => withPlayer(page, page === playing ? {state: 1} : {}));
  held.window.eval(start(ads));
  clean.window.eval(start({adBreakHeartbeatParams: "x"}));
  playing.window.eval(start(ads));
  list.window.eval(start(ads));
  later.window.eval(start({...ads, playerConfig: {playbackStartConfig: {startSeconds: 63}}}));
  /* A video that is not held back arrives in this time, and asking anew would throw it away. */
  await wait(400);
  assert.deepEqual(players.map(({calls}) => calls.length), [0, 0, 0, 0, 0]);
  await wait(500);
  assert.deepEqual(players.map(({calls}) => calls.length), [1, 0, 0, 0, 0]);
  assert.deepEqual(players[0].calls[0], ["v1"]);
  [held, clean, playing, list, later].forEach(({window}) => window.close());
});

test("an ad that plays all the same is run to its end, the video is not touched", async () => {
  const page = open(), {element, media} = withPlayer(page, {state: 1});
  await wait(400);
  assert.equal(media.currentTime, 0);
  element.classList.add("ad-showing");
  await wait(50);
  assert.deepEqual([media.currentTime, media.muted], [15, true]);
  element.classList.add("ad-interrupting");
  await wait(50);
  element.classList.remove("ad-showing", "ad-interrupting");
  media.dispatchEvent(new page.window.Event("loadeddata"));
  assert.equal(media.muted, false);
  page.window.close();
});

test("a newer description takes the place of the packaged one", async () => {
  const page = open({answer: () => ({newAds: [1], a: 1})});
  const detail = JSON.stringify({members: ["newAds"]});
  page.window.dispatchEvent(new page.window.CustomEvent("titer-shape", {detail}));
  assert.deepEqual(await (await post(page, "https://www.youtube.com/youtubei/v1/browse", {})).json(), {a: 1});
  page.window.close();
});

test("an empty answer can still be read, and one that is not text comes as it was", async () => {
  const bytes = new Uint8Array([0, 255, 254, 128, 10]);
  const page = open({answer: ({url}) => url.includes("browse") ? new Response(bytes, {headers: {"content-type": "application/x-protobuf"}}) :
    url.includes("guide") ? new Response(null, {status: 204}) : new Response("", {headers: {"content-type": "application/json"}})});
  for (const name of ["next", "player"])
    assert.equal(await (await post(page, `https://www.youtube.com/youtubei/v1/${name}`, request)).text(), "", name);
  assert.equal((await post(page, "https://www.youtube.com/youtubei/v1/guide", {})).status, 204);
  assert.deepEqual(new Uint8Array(await (await post(page, "https://www.youtube.com/youtubei/v1/browse", {})).arrayBuffer()), bytes);
  page.window.close();
});

test("an answer without ads is the browser's own", async () => {
  const made = [];
  const page = open({answer: () => made[made.push(new Response(JSON.stringify(player()), {headers: {"content-type": "application/json"}})) - 1]});
  const answer = await post(page, "https://www.youtube.com/youtubei/v1/next", {});
  assert.equal(answer, made[0]);
  assert.deepEqual(await answer.json(), player());
  page.window.close();
});

test("a description that cannot be used as a whole changes nothing, and a sound one after it is taken", async () => {
  const page = open({answer: () => ({newAds: [1], adPlacements: [{a: 1}], rest: 1})});
  const hand = detail => page.window.dispatchEvent(new page.window.CustomEvent("titer-shape", {detail: typeof detail === "string" ? detail : JSON.stringify(detail)}));
  const next = async () => (await post(page, "https://www.youtube.com/youtubei/v1/next", {})).json();
  for (const wrong of ["{", "null", "[]", {members: ["newAds"], answers: "("}, {members: ["newAds"], flags: 5}, {members: ["new|Ads"]}, {members: []}, {members: ["newAds"], player: "#a{"},
    {members: ["newAds"], answers: "(a+)+$"}, {members: ["newAds"], variants: [[["__proto__", "x", 1]]]}]) {
    hand(wrong);
    assert.deepEqual(await next(), {newAds: [1], rest: 1}, JSON.stringify(wrong));
  }
  hand({members: ["newAds"]});
  assert.deepEqual(await next(), {adPlacements: [{a: 1}], rest: 1});
  hand({members: ["rest"]});
  assert.deepEqual(await next(), {adPlacements: [{a: 1}], rest: 1}, "and only one");
  page.window.close();
});

test("whatever a description says, only what the player asks for is changed", async () => {
  const page = open({answer: () => player("v1", ads)});
  page.window.dispatchEvent(new page.window.CustomEvent("titer-shape", {detail: JSON.stringify({answers: "/youtubei/v1/", player_requests: "/youtubei/v1/"})}));
  const body = {...request, target: {videoId: "x"}};
  await post(page, "https://www.youtube.com/youtubei/v1/like/like", body);
  assert.deepEqual(page.sent.map(({body: text}) => JSON.parse(text)), [body]);
  page.window.close();
});

/* Answers the edited request with a rejection, as a lost connection does, and the page's own as usual. */
function losing(error, times = Infinity) {
  let lost = 0;
  return open({answer: ({body}) => {
    if (/eAFgAQ/.test(body) && lost++ < times)
      throw error;
    return player("v1", ads);
  }});
}

test("an edited request that fails is followed by the page's own, once", async () => {
  const page = losing(new TypeError("Failed to fetch"), 1);
  assert.deepEqual(await (await post(page, PLAYER, request)).json(), player("v1"));
  assert.equal(page.sent.length, 2);
  assert.deepEqual(JSON.parse(page.sent[1].body), request);
  /* A lost connection says nothing about the way of asking. */
  await post(page, PLAYER, request);
  assert.equal(JSON.parse(page.sent[2].body).params, "eAFgAQ");
  page.window.close();
});

test("when both fail, the page hears of it after two tries", async () => {
  const page = open({answer: () => {
    throw new TypeError("offline");
  }});
  await assert.rejects(post(page, PLAYER, request), /offline/);
  assert.equal(page.sent.length, 2);
  page.window.close();
});

test("a request that the page called off is not sent again", async () => {
  for (const asRequest of [false, true]) {
    const stop = new AbortController(), page = open({answer: () => {
      stop.abort();
      throw stop.signal.reason;
    }});
    const options = {method: "POST", body: JSON.stringify(request), signal: stop.signal};
    await assert.rejects(asRequest ? page.window.fetch(new Request(PLAYER, options)) : page.window.fetch(PLAYER, options), {name: "AbortError"});
    assert.equal(page.sent.length, 1);
    page.window.close();
  }
});

test("JSON.parse leaves what is no answer of YouTube's player or browse interface as it is", () => {
  const page = open(), parsed = value => page.plain(page.window.JSON.parse(JSON.stringify(value)));
  for (const other of [{test: true, adSlots: []}, {playerAds: [1], settings: {adSlotRenderer: {}}}, [{adPlacements: [{}]}], {data: {contents: [tile()]}}, {response: {adSlots: [1]}}])
    assert.deepEqual(parsed(other), other);
  page.window.close();
});

test("JSON.parse cleans every kind of answer of YouTube", () => {
  const page = open(), parsed = value => page.plain(page.window.JSON.parse(JSON.stringify(value)));
  const context = {responseContext: {}}, grid = items => ({contents: {richGridRenderer: {contents: items}}});
  assert.deepEqual(parsed({...context, ...grid([tile(), video("a")])}), {...context, ...grid([video("a")])});
  assert.deepEqual(parsed({playabilityStatus: {status: "OK"}, ...ads}), {playabilityStatus: {status: "OK"}});
  assert.deepEqual(parsed({playerResponse: {...context, ...ads}}), {playerResponse: context});
  assert.deepEqual(parsed([{page: "watch"}, {playerResponse: player("v1", ads)}, {response: {...context, ...grid([tile(), video("b")])}}]),
    [{page: "watch"}, {playerResponse: player("v1")}, {response: {...context, ...grid([video("b")])}}]);
  page.window.close();
});
