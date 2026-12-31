/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * List updates between two versions of the plugin. A release is a directory with
 * manifest.json with the size and SHA-256 of every file, and its Ed25519 signature in
 * signify's file format. The plugin's files are in its directory browser/. Everything in them is
 * data; nothing of it is ever run.
 *
 * data/update.json holds the address and the public key. Without them (the default of the build)
 * the plugin asks no server for lists. A release fits one set of packaged lists, whose name
 * (data/base.json) is the last part of its address.
 */
import {commit} from "./apply.js";
import {checkContents, checkManifest, MAX_FILE, timeOf} from "./safe.js";
import {packaged, parted, storedRelease} from "./stored.js";

export const UPDATE_ALARM = "lists";
const PERIOD_MINUTES = 720;
/*
 * A browser may stop a worker whose request gets no answer for half a minute, so a server that says nothing for
 * QUIET_MS is given up before that, and one that trickles after RELEASE_MS for all files together.
 */
const QUIET_MS = 20000, RELEASE_MS = 240000, AWAKE_MS = 10000;
const MAX_MANIFEST = 1 << 16, MAX_SIGNATURE = 1 << 10;
const FILES = ["rules", "cosmetic", "popups", "youtube", "lists"];

/* Why there are no newer lists, for the settings page: away, incomplete, refused, base or browser. */
const failure = (kind, message) => Object.assign(new Error(message), {kind});

async function named(kind, job) {
  try {
    return await job();
  } catch (error) {
    throw error.kind ? error : failure(kind, String(error?.message || error));
  }
}

/* A signify file: a comment line, then "Ed", an 8-byte key number and the key or signature. */
export function readSignify(text, size) {
  const lines = text.split("\n");
  const raw = Uint8Array.from(atob(lines[1] || ""), c => c.charCodeAt(0));
  if (!lines[0].startsWith("untrusted comment:") || raw.length !== 10 + size || raw[0] !== 0x45 || raw[1] !== 0x64)
    throw new Error("not a signify key or signature");
  return {number: raw.slice(2, 10).toString(), value: raw.slice(10)};
}

export async function verifySignature(publicKey, signature, bytes) {
  const key = readSignify(publicKey, 32), made = readSignify(signature, 64);
  if (key.number !== made.number)
    throw new Error("signed by another key");
  const imported = await crypto.subtle.importKey("raw", key.value, {name: "Ed25519"}, false, ["verify"]);
  if (!await crypto.subtle.verify({name: "Ed25519"}, imported, made.value, bytes))
    throw new Error("signature does not match");
}

async function sha256(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("");
}

/* Reads no more than `limit` bytes, however many the server sends or says it sends. */
async function read(answer, limit, url, heard) {
  const parts = [];
  let size = 0;
  if (!answer.body)
    return new Uint8Array();
  for (const reader = answer.body.getReader(); ;) {
    const {done, value} = await reader.read();
    if (done)
      break;
    heard();
    size += value.length;
    if (size > limit) {
      reader.cancel().catch(() => null);
      throw failure("refused", `${url}: too large`);
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/* One look at the server: `get` for its files, which all share the time that a release may take. */
function visit() {
  const all = AbortSignal.timeout(RELEASE_MS);
  return async function get(url, limit = MAX_FILE) {
    const quiet = new AbortController();
    let timer, awake = Date.now();
    const heard = () => {
      /* A worker counts as idle while it only reads; a question to the browser says that it is not. */
      if (Date.now() - awake > AWAKE_MS) {
        awake = Date.now();
        chrome.runtime.getPlatformInfo().catch(() => null);
      }
      clearTimeout(timer);
      timer = setTimeout(() => quiet.abort(new Error(`${url}: the server says nothing`)), QUIET_MS);
    };
    heard();
    try {
      const answer = await fetch(url, {cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.any([all, quiet.signal])});
      if (!answer.ok)
        throw Object.assign(failure(answer.status === 404 ? "incomplete" : "away", `${url}: ${answer.status}`), {status: answer.status});
      return await read(answer, limit, url, heard);
    } finally {
      clearTimeout(timer);
    }
  };
}

/*
 * The files of a release, once the signature and every checksum hold; nothing if it is not newer than
 * `have`, which its signed manifest already tells, or if there is none at all.
 */
export async function fetchRelease({url, key}, load = visit(), have = "") {
  const text = new TextDecoder();
  let raw;
  try {
    raw = await load(`${url}/manifest.json`, MAX_MANIFEST);
  } catch (error) {
    /* No release has been made yet for the lists of this version. Where there was one, and for any other file, it is a fault. */
    if (error.status === 404 && !have)
      return undefined;
    throw error;
  }
  const signature = await load(`${url}/manifest.json.sig`, MAX_SIGNATURE);
  const manifest = await named("refused", async () => {
    await verifySignature(key, text.decode(signature), raw);
    return checkManifest(JSON.parse(text.decode(raw)), FILES);
  });
  if (manifest.version <= have)
    return undefined;
  const release = {version: manifest.version};
  for (const name of FILES) {
    const file = `browser/${name}.json`, stated = manifest.files[file], bytes = await load(`${url}/${file}`, stated.bytes);
    await named("refused", async () => {
      if (bytes.length !== stated.bytes || await sha256(bytes) !== stated.sha256)
        throw new Error(`${file}: size or SHA-256 differs from the manifest`);
      release[name] = JSON.parse(text.decode(bytes));
    });
  }
  await named("refused", async () => checkContents(release));
  return release;
}

/* A server can keep newer lists back but not make old ones look new: the day of a release is in what is signed. New ones come every day. */
const OLD_MS = 14 * 86400000;
export const isOld = (version, now = Date.now()) => Boolean(version) && now - timeOf(version) > OLD_MS;

/* Where no release was ever taken in, those of the package count, whose lists tell their days. */
async function packagedOld() {
  const {rulesets} = await packaged("lists"), days = rulesets.flatMap(({lists}) => lists.map(({date}) => Date.parse(date)).filter(Number.isFinite));
  return days.length > 0 && Date.now() - Math.max(...days) > OLD_MS;
}

/*
 * What the settings page says of the lists: `tried` and `failed` are the last look for newer ones and what went wrong
 * with it, `checked` the last that succeeded, and `updated` when a release was last taken in. `unused` is how many of its
 * rules this browser cannot take.
 */
export async function listState() {
  const {checked, tried, failed, updated, unused = 0} = await chrome.storage.local.get(["checked", "tried", "failed", "updated", "unused"]);
  const {url} = await packaged("update"), release = await storedRelease();
  return {asks: Boolean(url), checked, tried, failed: failed || undefined, updated, unused, release: release?.version, old: release ? isOld(release.version) : Boolean(url) && await packagedOld(), lists: release?.lists};
}

/*
 * Gets a newer release and looks through all of it. Nothing is changed by it, so it needs not wait for changes of the
 * settings, nor they for a server that is slow.
 */
async function stage() {
  const {url, key} = await packaged("update"), {base, groups} = await packaged("base"), current = await storedRelease();
  const release = await named("away", () => fetchRelease({url: `${url}/${base}`, key}, undefined, current?.version));
  if (!release)
    return undefined;
  if (release.rules.base !== base)
    throw failure("base", "the release is for the lists of another version");
  if (!groups.every(id => Object.hasOwn(release.cosmetic.groups, id)))
    throw failure("incomplete", "the release lacks a list of this version");
  return release;
}

/* Settings and lists may have changed since the release was asked for, so both are looked at again. */
async function take(release) {
  const current = await storedRelease(), {base} = await packaged("base");
  if (release.rules.base !== base || release.version <= (current?.version || ""))
    return;
  const shape = JSON.stringify(await packaged("youtube")) === JSON.stringify(release.youtube) ? null : release.youtube;
  await commit({rules: release.rules.lists, shape}, {...parted(release), shape, updated: Date.now()});
}

/* `inTurn` lets the change wait for those that are going on. */
export async function checkForUpdate(inTurn = job => job()) {
  if (!(await packaged("update")).url)
    return {configured: false};
  await chrome.storage.local.set({tried: Date.now()});
  try {
    const release = await stage();
    if (release)
      await inTurn(() => named("browser", () => take(release)));
  } catch (error) {
    await chrome.storage.local.set({failed: {kind: error.kind || "away", error: String(error.message)}});
    throw error;
  }
  await chrome.storage.local.set({checked: Date.now(), failed: null});
  return {configured: true, version: (await storedRelease())?.version};
}

export async function planUpdates() {
  if ((await packaged("update")).url)
    await chrome.alarms.create(UPDATE_ALARM, {delayInMinutes: 1, periodInMinutes: PERIOD_MINUTES});
}
