/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * What the titer router of the network says of itself: its /stats, read while a page of the plugin
 * is open and nowhere else.
 */
const TIMEOUT_MS = 3000;
/* A row takes a few hundred bytes at most, so this leaves much room for those asked for. */
const ROWS = 1000, MAX_BYTES = 2 << 20;

/* Read piece by piece: an answer that does not end must not fill the memory. */
async function readJson(answer) {
  const reader = answer.body.getReader(), decoder = new TextDecoder();
  let text = "", size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > MAX_BYTES) {
      reader.cancel().catch(() => null);
      throw new Error("its answer is too long");
    }
    text += decoder.decode(part.value, {stream: true});
  }
  return JSON.parse(text + decoder.decode());
}

export async function routerStatus(address) {
  try {
    /* No redirect: only the address that a person entered is asked. */
    const answer = await fetch(`${address}/stats?top=${ROWS}`, {credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS)});
    if (answer.status === 401)
      return {error: "it asks for a login, which the plugin does not keep", told: [["router_login"]]};
    if (!answer.ok)
      return {error: `it answers with status ${answer.status}`, told: [["router_status", answer.status]]};
    const {version, connections, hosts} = await readJson(answer);
    if (typeof version !== "string" || version.length > 100 || !Number.isFinite(connections?.accepted) || !Number.isFinite(connections.denied) || !Array.isArray(hosts))
      return {error: "its answer is not one of titer", told: [["router_other"]]};
    return {
      version, accepted: connections.accepted, denied: connections.denied,
      refused: hosts.slice(0, ROWS).filter(row => typeof row?.host === "string" && Number.isFinite(row.denied) && row.denied > 0).sort((one, other) => other.denied - one.denied)
    };
  } catch (error) {
    return {error: error.message};
  }
}
