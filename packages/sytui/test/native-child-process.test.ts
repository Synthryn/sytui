import { describe, expect, it } from "vitest";
import { nativeChildProcessProvider } from "../src/host/native-child-process.ts";

describe("child process bytes", () => {
  it("lends native code a private copy of bytes another thread could change", () => {
    const received: unknown[] = [];
    const Native = class {
      poll(): void {}
      screen(): void {}
      resize(): void {}
      close(): void {}
      write(bytes: unknown): void {
        received.push(bytes);
      }
    };
    const child = nativeChildProcessProvider(Native, "artifact").spawn({
      executable: "sh",
      args: [],
      columns: 80,
      rows: 24,
    });
    const shared = new Uint8Array(new SharedArrayBuffer(3));
    shared.set([1, 2, 3]);
    const plain = Uint8Array.of(4);

    child.write(shared);
    child.write(plain);

    expect(received).toStrictEqual([Uint8Array.of(1, 2, 3), plain]);
    expect(received[0]).not.toBe(shared);
    expect(received[1]).toBe(plain);
  });
});
