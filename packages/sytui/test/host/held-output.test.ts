import { assert, describe, expect, it, vi } from "vitest";

import {
  HeldBytes,
  holdStderr,
  lendStderr,
  MAX_HELD_BYTES,
  plainRow,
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

describe("holdStderr", () => {
  it("takes a size that cannot be read for no failure, until release", () => {
    const sizeFailure = Object.assign(new Error("getWindowSize ENOTTY"), {
      syscall: "getWindowSize",
    });
    const other = new Error("write EIO");
    const before = process.stderr.listeners("error");
    process.stderr.removeAllListeners("error");
    try {
      holdStderr(false);
      expect(() => process.stderr.emit("error", sizeFailure)).not.toThrow();
      expect(() => process.stderr.emit("error", other)).toThrow(other);
      releaseStderr();
      expect(() => process.stderr.emit("error", sizeFailure)).toThrow(sizeFailure);
    } finally {
      releaseStderr();
      for (const listener of before) {
        process.stderr.on(
          "error",
          (cause) => void Reflect.apply(listener, process.stderr, [cause]),
        );
      }
    }
  });
});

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
      Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: tty?.value });
    }
    expect(Object.hasOwn(process.stderr, "write")).toBe(false);
  });
});

describe("lendStderr", () => {
  it("leaves a standard error that was never moved alone", () => {
    try {
      holdStderr(true);
      lendStderr();
      expect(Object.hasOwn(process.stderr, "write")).toBe(false);
    } finally {
      releaseStderr();
    }
  });
});

describe("plainRow", () => {
  it("removes the eight-bit controls as it does the escape sequences", () => {
    expect(plainRow("a\u009b2Jb\u009d0;title\u009cc \u001b[31mred")).toBe(
      "a2Jb0;titlec \u001b[31mred",
    );
  });
});
