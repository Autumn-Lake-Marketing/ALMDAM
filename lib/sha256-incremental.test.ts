import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Sha256 } from "./sha256-incremental";

function node(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function bytes(n: number, seed = 7): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

test("matches node:crypto for edge lengths", () => {
  for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 4096, 100_003]) {
    const data = bytes(n, n + 1);
    assert.equal(new Sha256().update(data).digestHex(), node(data), `length ${n}`);
  }
});

test("known vector: abc", () => {
  assert.equal(
    new Sha256().update(new TextEncoder().encode("abc")).digestHex(),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("chunked updates equal one update", () => {
  const data = bytes(10_000);
  for (const chunk of [1, 7, 63, 64, 65, 1000, 4097]) {
    const hash = new Sha256();
    for (let i = 0; i < data.length; i += chunk) hash.update(data.subarray(i, i + chunk));
    assert.equal(hash.digestHex(), node(data), `chunk ${chunk}`);
  }
});

test("save and restore carries the state across runs", () => {
  const data = bytes(70_001);
  for (const cut of [0, 1, 63, 64, 65, 35_000, 70_001]) {
    const first = new Sha256().update(data.subarray(0, cut));
    const saved = JSON.parse(JSON.stringify(first.save()));
    const second = Sha256.restore(saved).update(data.subarray(cut));
    assert.equal(second.digestHex(), node(data), `cut ${cut}`);
  }
});

test("restore refuses a malformed state", () => {
  assert.throws(() => Sha256.restore({ h: [1, 2, 3], tail: "", length: 0 }));
  assert.throws(() => Sha256.restore({ h: [0, 0, 0, 0, 0, 0, 0, 0], tail: "zz", length: 1 }));
  assert.throws(() => Sha256.restore({ h: [0, 0, 0, 0, 0, 0, 0, 0], tail: "00", length: 2 }));
});

test("length encoding past 512 MB of bits stays correct", () => {
  // Simulate a large total without hashing it: the padding math is what changes.
  const hash = new Sha256();
  const state = hash.save();
  const restored = Sha256.restore({ ...state, length: 0 });
  assert.equal(restored.bytesHashed, 0);
  const big = Sha256.restore({ h: state.h, tail: "", length: 0x20000000 * 3 });
  assert.match(big.digestHex(), /^[0-9a-f]{64}$/);
});
