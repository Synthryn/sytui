import type * as NodeFs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { guardTerminalUntilExit } from "../src/terminal-exit-guard.ts";

const gone = vi.hoisted(() => (): never => {
  throw new Error("the console is gone");
});
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFs>()),
  writeSync: gone,
}));
vi.mock("../src/host/native-loader.ts", () => ({ restoreNativeConsole: gone }));

describe("the exit guard", () => {
  // A listener that throws skips the later ones and changes the exit code.
  it("lets the exit go on when neither the restore nor its report can be written", () => {
    const before = process.listeners("exit");
    const release = guardTerminalUntilExit(true);
    const [restore] = process.listeners("exit").filter((listener) => !before.includes(listener));
    release();
    expect(restore).toBeTypeOf("function");
    expect(() => restore?.call(process, 0)).not.toThrow();
  });
});
