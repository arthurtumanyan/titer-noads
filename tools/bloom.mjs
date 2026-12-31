/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * A Bloom filter of the ids and classes the lists know. The page script carries it, so that a page
 * without any of them never wakes the background worker. The hash is the one of src/page.js.
 */
const BITS_PER_NAME = 12, HASHES = 4;

export function hash(text, seed) {
  let h = seed;
  for (let i = 0; i < text.length; i++)
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h ^ (h >>> 15)) >>> 0;
}

export function bloom(names, bitsPerName = BITS_PER_NAME, hashes = HASHES) {
  const bytes = Buffer.alloc(Math.max(1, Math.ceil(names.length * bitsPerName / 8)));
  for (const name of names) {
    for (let seed = 1; seed <= hashes; seed++) {
      const bit = hash(name, seed * 0x9e3779b1 >>> 0) % (bytes.length * 8);
      bytes[bit >> 3] |= 1 << (bit & 7);
    }
  }
  return {hashes, bits: bytes.toString("base64")};
}
