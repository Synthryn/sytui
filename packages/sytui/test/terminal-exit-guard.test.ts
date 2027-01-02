import type * as NodeFs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { guardTerminalUntilExit } from "../src/terminal-exit-guard.ts";

const gone = vi.hoisted(() => (): never => {
  throw new Error("the console is gone");
});
const write = vi.hoisted(() => vi.fn<(descriptor: number, text: string) => void>());
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFs>()),
  writeSync: write,
}));
vi.mock("../src/host/native-loader.ts", () => ({
  restoreNativeConsole: gone,
  loadNativeBinding: () => ({ heldStderr: { changes: () => "\u001b[8l" } }),
}));

/** The listener `guardTerminalUntilExit` would run when the process exits. */
function exitRestore(
  alternateScreen: boolean,
  session: { dispose(): void } | null = null,
): NodeJS.ExitListener | undefined {
  const before = process.listeners("exit");
  const release = guardTerminalUntilExit(alternateScreen, () => session);
  const [restore] = process.listeners("exit").filter((listener) => !before.includes(listener));
  release();
  return restore;
}

/** What the listener writes to the terminal. */
function restored(alternateScreen: boolean, session: { dispose(): void } | null = null): string {
  write.mockReset();
  exitRestore(alternateScreen, session)?.call(process, 0);
  return write.mock.calls
    .filter(([descriptor]) => descriptor === 1)
    .map(([, text]) => text)
    .join("");
}

describe("the exit guard", () => {
  // A listener that throws skips the later ones and changes the exit code.
  it("lets the exit go on when neither the restore nor its report can be written", () => {
    write.mockImplementation(gone);
    const restore = exitRestore(true);
    expect(restore).toBeTypeOf("function");
    expect(() => restore?.call(process, 0)).not.toThrow();
  });

  // Freeing the scroll region homes the cursor, which would move an inline app's.
  it("gives back the margins and scroll region only on the alternate screen", () => {
    const inline = restored(false);
    expect(inline).not.toContain("\u001b[r");
    // A pane scroll cut short leaves side margins; they go before the region that homes the cursor.
    expect(restored(true)).toContain("\u001b[?69l\u001b[r\u001b[?1049l");
  });

  // The session puts back what the shell had set, which the settings may not say.
  it("resets colours and the cursor's shape only for a session that could not", () => {
    const reset = "\u001b[0 q\u001b]112\u001b\\\u001b]111\u001b\\";
    for (const alternateScreen of [false, true]) {
      expect(restored(alternateScreen, { dispose: () => undefined })).not.toContain(reset);
      expect(restored(alternateScreen, { dispose: gone })).toContain(reset);
    }
  });

  it("undoes what only the session knows it changed, for a session that could not", () => {
    expect(restored(true, { dispose: () => undefined })).not.toContain("\u001b[8l");
    expect(restored(true, { dispose: gone })).toContain("\u001b[8l");
  });
});
