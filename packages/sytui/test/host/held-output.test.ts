import { assert, describe, expect, it, vi } from "vitest";

import {
  HeldBytes,
  holdStderr,
  MAX_HELD_BYTES,
  releaseStderr,
} from "../../src/host/held-output.ts";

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

vi.mock("../../src/host/native-loader.ts", () => ({
  loadNativeBinding: () => ({ heldStderr: { hold: () => false, release: () => null } }),
}));

describe("holdStderr on Windows", () => {
  it("keeps stream writes until release when the descriptor cannot be held", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    const tty = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
    assert(platform !== undefined);
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: true });
    const written = vi.fn<() => void>();
    try {
      holdStderr(true);
      expect(Object.hasOwn(process.stderr, "write")).toBe(true);
      process.stderr.write("", written);
    } finally {
      releaseStderr();
      Object.defineProperty(process, "platform", platform);
      if (tty === undefined) Reflect.deleteProperty(process.stderr, "isTTY");
      else Object.defineProperty(process.stderr, "isTTY", tty);
    }
    expect(Object.hasOwn(process.stderr, "write")).toBe(false);
  });
});
