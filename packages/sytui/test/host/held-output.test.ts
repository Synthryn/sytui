import { assert, describe, expect, it } from "vitest";

import { HeldBytes, MAX_HELD_BYTES } from "../../src/host/held-output.ts";

describe("HeldBytes", () => {
  it("keeps the newest bytes up to the bound, cutting the oldest write", () => {
    const held = new HeldBytes();
    held.add(new Uint8Array(MAX_HELD_BYTES - 1).fill(1));
    held.add(new Uint8Array([2, 3, 4]));
    const bytes = held.take();
    assert(bytes !== null);
    expect(bytes.byteLength).toBe(MAX_HELD_BYTES);
    expect(Array.from(bytes.subarray(-4))).toEqual([1, 2, 3, 4]);
    expect(held.take()).toBeNull();
  });

  it("keeps the end of a single write larger than the bound", () => {
    const held = new HeldBytes();
    const large = new Uint8Array(MAX_HELD_BYTES + 2);
    large.set([7, 8], MAX_HELD_BYTES);
    held.add(large);
    const bytes = held.take();
    assert(bytes !== null);
    expect(bytes.byteLength).toBe(MAX_HELD_BYTES);
    expect(Array.from(bytes.subarray(-2))).toEqual([7, 8]);
  });
});
