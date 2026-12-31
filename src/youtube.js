/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Runs among YouTube's own scripts, before them. YouTube sends its ads in the same answers as the
 * videos, so they are taken out of the answers. SHAPE (shapes/youtube.json, put in by the build)
 * says where they stand. An answer that is not understood is passed on as it came.
 */
(() => {
  "use strict";

  let shape, names, announced, answers, playerRequests;

  const MAX_NODES = 400000;
  const PAGE_CHECK_MS = 250, HOLD_CHECK_MS = 50, HOLD_AFTER_MS = 600, HOLD_GIVE_UP_MS = 15000;
  const BUFFERING = 3;
  /* Whatever a description says, no other request is changed. */
  const PLAYER = /\/youtubei\/v1\/(?:player|get_watch)(?:[/?]|$)/, isPlayer = url => PLAYER.test(url) && playerRequests.test(url);

  const nativeFetch = window.fetch, nativeParse = JSON.parse, nativeStringify = JSON.stringify;

  /* Which way of asking for a video without ads is in use. */
  let variant = 0;

  function memberPattern({members, flags}) {
    return new RegExp(`"(?:${members.join("|")}|${flags.map(path => path.at(-1)).join("|")})"`);
  }

  /* An answer that announces ads has them in one of these lists; the other members come without any. */
  function adPattern({announcements}) {
    return new RegExp(`"(?:${announcements.join("|")})"\\s*:\\s*\\[\\s*\\{`);
  }

  const isObject = value => typeof value === "object" && value !== null;

  /*
   * What a description may be. The worker looked at it already (src/lib/safe.js), but it comes here through an event that any
   * script of the page can send as well. All that such a script could reach is that YouTube's own page shows its ads.
   */
  const isName = value => typeof value === "string" && /^[\w-]{1,100}$/.test(value) && !["__proto__", "constructor", "prototype"].includes(value);
  const areNames = value => Array.isArray(value) && value.length > 0 && value.length <= 500 && value.every(isName);
  const isWay = path => Array.isArray(path) && areNames(path.slice(0, -1)) && ["string", "boolean", "number"].includes(typeof path.at(-1));
  const isPattern = value => typeof value === "string" && value !== "" && value.length < 4000 && !/\([^()]*[+*][^()]*\)[+*{]/.test(value.replace(/\\./g, "_"));
  const isSelector = value => typeof value === "string" && value.length < 4000 && (document.createDocumentFragment().querySelector(value), true);
  const KINDS = {
    members: areNames, announcements: areNames, holders: areNames, clients: areNames, requires: areNames, ad_classes: areNames, silent: areNames,
    flags: value => Array.isArray(value) && value.length > 0 && value.every(areNames),
    variants: value => Array.isArray(value) && value.every(change => Array.isArray(change) && change.every(isWay)),
    answers: isPattern, player_requests: isPattern, player: isSelector, skip_buttons: isSelector, warnings: isSelector, warning_holders: isSelector
  };

  /* Everything that comes of a description is made before any of it is used; one that is wrong throws. */
  function use(next) {
    if (!Object.keys(KINDS).every(name => KINDS[name](next[name])))
      throw new Error("not a description");
    const made = [next, memberPattern(next), adPattern(next), new RegExp(next.answers), new RegExp(next.player_requests)];
    [shape, names, announced, answers, playerRequests] = made;
    variant = 0;
  }

  use(__SHAPE__);

  function follow(value, path) {
    return path.reduce((at, name) => isObject(at) ? at[name] : undefined, value);
  }

  /*
   * Takes the ad members out of an answer. An entry that held nothing but an ad goes with it, or
   * YouTube draws an empty tile in its place; an object that was empty before stays.
   */
  function prune(root) {
    const members = new Set(shape.members), holders = new Set(shape.holders);
    let nodes = 0, removed = 0;

    /* True when the value has become empty by what was taken out of it. */
    const clean = value => {
      if (++nodes > MAX_NODES)
        return false;
      if (Array.isArray(value)) {
        const before = value.length;
        for (let i = value.length - 1; i >= 0; i--) {
          if (isObject(value[i]) && clean(value[i]))
            value.splice(i, 1);
        }
        return before > 0 && !value.length;
      }
      let empty = false, taken = false;
      for (const name of Object.keys(value)) {
        if (members.has(name)) {
          delete value[name];
          removed++;
          taken = true;
        } else if (isObject(value[name]) && clean(value[name])) {
          delete value[name];
          taken = true;
          empty ||= holders.has(name);
        }
      }
      if (shape.flags.some(path => follow(value, path) === true)) {
        removed++;
        return true;
      }
      return empty || (taken && !Object.keys(value).length);
    };

    clean(root);
    return removed;
  }

  /* True when the answer had ads in it. */
  function takeAds(value) {
    try {
      return isObject(value) && prune(value) > 0;
    } catch {
      return false; /* what is left of the answer is still YouTube's own */
    }
  }

  /*
   * JSON.parse reads all sorts of data on these pages, some with members named like those of ads. Every answer of YouTube's player
   * and browse interface says what it answers to or whether the video plays, or wraps one that does.
   */
  const ANSWER = ["responseContext", "playabilityStatus"], WRAPPERS = ["playerResponse", "watchNextResponse", "response"];
  const isAnswer = value => isObject(value) && (ANSWER.some(name => Object.hasOwn(value, name)) || WRAPPERS.some(name => isAnswer(value[name])));

  /* Like the native function to anyone who looks at it. */
  function replace(owner, name, apply) {
    owner[name] = new Proxy(owner[name], {apply});
  }

  /* The page's first answers stand in its HTML and are assigned to these names. */
  function guardVariable(name, onAds) {
    let kept = window[name];
    Object.defineProperty(window, name, {
      configurable: true, enumerable: true,
      get: () => kept,
      set(value) {
        kept = value;
        const brought = shape.announcements.some(list => value?.[list]?.length);
        if (takeAds(value) && brought)
          onAds(value);
      }
    });
  }

  /* --- requests --------------------------------------------------------------------------- */

  function edited(body) {
    const change = shape.variants[variant];
    if (!change || typeof body !== "string")
      return null;
    const request = nativeParse(body), player = request.playerRequest || request;
    if (!shape.requires.every(name => isObject(player[name])) || !shape.clients.includes(request.context?.client?.clientName))
      return null;
    for (const path of change) {
      const owner = follow(path[0] === "context" ? request : player, path.slice(0, -2));
      if (!isObject(owner))
        return null;
      owner[path.at(-2)] = path.at(-1);
    }
    return nativeStringify(request);
  }

  function tryEdited(body) {
    try {
      return edited(body);
    } catch {
      return null;
    }
  }

  /*
   * The way that brings no ads is that of the silent previews, so its answer starts without sound.
   * A request for a video that is being opened has the video in the page's address; a preview has not.
   */
  function isOpened(body) {
    const request = nativeParse(body), id = (request.playerRequest || request).videoId;
    return Boolean(id) && String(request.context?.client?.mainAppWebInfo?.graftUrl).includes(id);
  }

  function withSound(text) {
    if (!text.includes(shape.silent.at(-1)))
      return text;
    let value;
    try {
      value = nativeParse(text);
    } catch {
      return text;
    }
    for (const part of [value].flat())
      delete follow(part?.playerResponse || part, shape.silent.slice(0, -1))?.[shape.silent.at(-1)];
    return nativeStringify(value);
  }

  function isPlayable(text) {
    return /"playabilityStatus"\s*:\s*\{\s*"status"\s*:\s*"OK"/.test(text);
  }

  const isText = answer => answer.ok && Boolean(answer.body) && /json|text|javascript/i.test(answer.headers.get("content-type") || "text");

  /* The text of a copy, so that the answer itself can be passed on; nothing for one that is not text or cannot be read. */
  async function textOf(answer) {
    if (!isText(answer))
      return undefined;
    try {
      return await answer.clone().text();
    } catch {
      return undefined;
    }
  }

  function rebuilt(body, answer) {
    const made = new Response(body, {status: answer.status, statusText: answer.statusText, headers: answer.headers});
    for (const name of ["url", "type", "redirected"])
      Object.defineProperty(made, name, {value: answer[name]});
    return made;
  }

  /*
   * YouTube answers for a video with a list. What the player needs is its first entry; the entry for the rest of the page is
   * ready up to a second later. This gives each entry as soon as it is whole, with what stands before it: [before, entry]. What
   * follows the last one comes with an empty entry, and an answer that is no list as one entry.
   */
  async function* entriesOf(body) {
    const reader = body.getReader(), decoder = new TextDecoder();
    let text = "", at = 0, from = 0, depth = 0, quoted = false, isList = false;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        text += decoder.decode(value, {stream: !done});
        for (; at < text.length; at++) {
          const letter = text[at];
          if (quoted) {
            if (letter === "\\")
              at++; /* the next letter may still be on its way */
            else if (letter === '"')
              quoted = false;
          } else if (letter === '"') {
            quoted = true;
          } else if (letter === "[" || letter === "{") {
            if (depth === 0)
              isList = letter === "[";
            else if (depth === 1)
              from = at;
            depth++;
          } else if ((letter === "]" || letter === "}") && --depth === 1 && isList) {
            yield [text.slice(0, from), text.slice(from, at + 1)];
            text = text.slice(at + 1);
            at = -1;
          }
        }
        if (done) {
          yield isList ? [text, ""] : ["", text];
          return;
        }
      }
    } finally {
      reader.cancel().catch(() => null);
    }
  }

  /*
   * The answer without ads, passed on entry by entry from the one on that says the video plays. Nothing when no entry says so
   * or the connection is lost before.
   */
  async function inParts(answer, opened, onAds) {
    const entries = entriesOf(answer.body), encoder = new TextEncoder();
    const cleaned = ([before, entry]) => {
      if (announced.test(entry))
        onAds();
      return before + withoutAds(opened ? withSound(entry) : entry);
    };
    let ready = "";
    try {
      for (let plays = false; !plays;) {
        const {done, value} = await entries.next();
        if (done)
          return undefined;
        ready += cleaned(value);
        plays = isPlayable(value[1]);
      }
    } catch {
      return undefined;
    }
    return rebuilt(new ReadableStream({
      start: controller => controller.enqueue(encoder.encode(ready)),
      async pull(controller) {
        const {done, value} = await entries.next();
        if (done)
          controller.close();
        else
          controller.enqueue(encoder.encode(cleaned(value)));
      },
      cancel: () => void entries.return()
    }), answer);
  }

  /*
   * Asks with a change first and without one when YouTube refuses the video that way. A way that
   * brings ads all the same, or is refused where the plain request is not, is left for the next.
   */
  async function askPlayer(send, body, signal) {
    const tried = variant, changed = tryEdited(body);
    let lost = false;
    /* A changed request that gets no answer must not cost the video: the page's own is tried once, unless the page called it off. */
    const first = changed && await send(changed).catch(error => {
      if (signal?.aborted)
        throw error;
      lost = true;
      return null;
    });
    if (first && isText(first)) {
      const passed = await inParts(first, isOpened(body), () => {
        if (variant === tried)
          variant++;
      });
      if (passed)
        return passed;
    }
    const answer = await send(body), text = await textOf(answer);
    if (text === undefined)
      return answer;
    if (changed && !lost && variant === tried && isPlayable(text))
      variant++;
    return passedOn(answer, text, withoutAds(text));
  }

  /* An answer in which nothing was changed stays the browser's own. */
  const passedOn = (answer, before, after) => before === after ? answer : rebuilt(after, answer);

  function withoutAds(text) {
    if (!names.test(text))
      return text;
    try {
      const value = nativeParse(text);
      return takeAds(value) ? nativeStringify(value) : text;
    } catch {
      return text;
    }
  }

  /* YouTube sends most of its requests packed with gzip. */
  const isPacked = request => request.headers.get("content-encoding") === "gzip";

  function through(data, stream) {
    return new Response(new Response(data).body.pipeThrough(stream));
  }

  /* The text of a request, or undefined for one that is not text. Firefox has no Request.body. */
  async function bodyOf(resource, options) {
    if (options?.body !== undefined)
      return options.body;
    if (!(resource instanceof Request) || resource.bodyUsed || (resource.headers.has("content-encoding") && !isPacked(resource)))
      return undefined;
    try {
      const body = await resource.clone().arrayBuffer();
      return await (isPacked(resource) ? through(body, new DecompressionStream("gzip")) : new Response(body)).text();
    } catch {
      return undefined;
    }
  }

  async function withBody(request, text) {
    const body = isPacked(request) ? await through(text, new CompressionStream("gzip")).arrayBuffer() : text;
    return new Request(request.clone(), {body});
  }

  replace(window, "fetch", (target, self, args) => {
    const [resource, options] = args;
    let url = "";
    try {
      url = String(resource instanceof Request ? resource.url : resource);
    } catch {
      /* the native function reports it */
    }
    if (!answers.test(url))
      return Reflect.apply(target, self, args);
    return (async () => {
      if (isPlayer(url)) {
        const body = await bodyOf(resource, options);
        if (typeof body === "string") {
          const send = async text => {
            if (text === body)
              return Reflect.apply(target, self, args);
            const first = resource instanceof Request ? await withBody(resource, text) : resource;
            return nativeFetch.call(window, first, options && {...options, ...(options.body === undefined ? {} : {body: text})});
          };
          const own = options?.signal, signal = own === undefined && resource instanceof Request ? resource.signal : own;
          return askPlayer(send, body, signal);
        }
      }
      const answer = await Reflect.apply(target, self, args), text = await textOf(answer);
      return text === undefined ? answer : passedOn(answer, text, withoutAds(text));
    })();
  });

  /* Answers that come another way are read with JSON.parse. */
  replace(JSON, "parse", (target, self, args) => {
    const value = Reflect.apply(target, self, args);
    /* Some answers are lists, of which not every entry says what it is. */
    if (typeof args[0] === "string" && names.test(args[0]) && [value].flat().some(isAnswer))
      takeAds(value);
    return value;
  });

  const addresses = new WeakMap();
  replace(XMLHttpRequest.prototype, "open", (target, self, args) => {
    addresses.set(self, String(args[1]));
    return Reflect.apply(target, self, args);
  });
  /*
   * Unlike a fetch, one of these cannot be sent a second time unnoticed: the page's listeners hear of a failure at once. It is
   * changed all the same, or the videos asked for this way would come with their ads.
   */
  replace(XMLHttpRequest.prototype, "send", (target, self, args) => {
    const changed = isPlayer(addresses.get(self) || "") && tryEdited(args[0]);
    return Reflect.apply(target, self, changed ? [changed] : args);
  });

  /* --- the player ------------------------------------------------------------------------- */

  /*
   * YouTube holds back some of the videos that the page announced with ads for as long as the ads would
   * take. So once the player has waited HOLD_AFTER_MS without any data, it asks for the video again, this
   * time in the way that brings no ads. Most videos are there in half of that time, and asking for them
   * anew would start them later. Live streams, playlists and videos that start further in are left alone:
   * asked for again, a video with a later start may not start at all.
   */
  function askAgain(answer) {
    const id = answer.videoDetails?.videoId;
    if (!id || answer.videoDetails.isLive || !location.pathname.startsWith("/watch") || location.search.includes("list="))
      return;
    if (Number(answer.playerConfig?.playbackStartConfig?.startSeconds) > 0)
      return;
    const started = performance.now();
    let waitsFrom = 0;
    const timer = setInterval(() => {
      const player = document.querySelector(shape.player), video = player?.querySelector("video");
      if (performance.now() - started > HOLD_GIVE_UP_MS || video?.buffered.length)
        return clearInterval(timer);
      if (!video || document.hidden || player.getPlayerState?.() !== BUFFERING) {
        waitsFrom = 0;
        return undefined;
      }
      waitsFrom ||= performance.now();
      if (performance.now() - waitsFrom < HOLD_AFTER_MS)
        return undefined;
      clearInterval(timer);
      if (player.getPlayerResponse?.()?.videoDetails?.videoId === id)
        player.loadVideoById?.(id);
      return undefined;
    }, HOLD_CHECK_MS);
  }

  /* An ad that got through all the same is run to its end without sound. The player changes its
   * classes several times during an ad; the sound to go back to is the one before the first. */
  let ending = false;
  function endAd(player) {
    const video = player.querySelector("video");
    if (!shape.ad_classes.some(name => player.classList.contains(name)) || !video || !(video.duration > 0) || !isFinite(video.duration))
      return;
    if (!ending) {
      const muted = video.muted;
      ending = true;
      video.addEventListener("loadeddata", () => {
        ending = false;
        video.muted = muted;
      }, {once: true});
    }
    video.muted = true;
    video.currentTime = video.duration;
    player.querySelector(shape.skip_buttons)?.click();
  }

  function closeWarning() {
    const warning = document.querySelector(shape.warnings);
    if (!warning)
      return;
    (warning.closest(shape.warning_holders) || warning).remove();
    document.querySelector(`${shape.player} video`)?.play().catch(() => null);
  }

  let watched = null;
  function watchPlayer() {
    const player = document.querySelector(shape.player);
    if (player && player !== watched) {
      watched = player;
      new MutationObserver(() => endAd(player)).observe(player, {attributes: true, attributeFilter: ["class"]});
      endAd(player);
    }
    closeWarning();
  }

  guardVariable("ytInitialData", () => null);
  guardVariable("ytInitialPlayerResponse", askAgain);

  let planned = false;
  new MutationObserver(() => {
    if (planned)
      return;
    planned = true;
    setTimeout(() => {
      planned = false;
      watchPlayer();
    }, PAGE_CHECK_MS);
  }).observe(document, {childList: true, subtree: true});

  /*
   * A newer description from a signed update, handed over by src/youtube-shape.js. The first that can be used is taken; one
   * that cannot leaves the packaged one in use.
   */
  window.addEventListener("titer-shape", function take(event) {
    try {
      const next = nativeParse(event.detail);
      if (!isObject(next) || Array.isArray(next))
        return;
      use({...shape, ...next});
      window.removeEventListener("titer-shape", take);
    } catch {
      /* the one before stays in use */
    }
  });
})();
