import { EventEmitter } from "node:events";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { Button, run, Text } from "@synthryn/sytui";

/** Streams of a run: a terminal, or a pipe whose writes succeed. */
function streams(isTTY: boolean) {
  const input = Object.assign(new EventEmitter(), {
    isTTY,
    isRaw: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
    setRawMode: (): void => undefined,
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY,
    columns: 30,
    rows: 4,
    write: (
      _bytes: string | Uint8Array,
      encoding?: string | (() => void),
      callback?: () => void,
    ): boolean => {
      const done = typeof encoding === "function" ? encoding : callback;
      done?.();
      return true;
    },
  });
  const environment = {
    inputIsTTY: isTTY,
    outputIsTTY: isTTY,
    platform: "linux",
    rawModeAvailable: isTTY,
    term: "xterm-256color",
  } as const;
  return { input, output, environment, interrupts: { enabled: false } };
}

describe("what a run leaves behind", () => {
  it("prints the first handler error when nothing else records it", async () => {
    vi.stubEnv("SYTUI_LOG", "");
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const advanced = streams(true);
      let pressed = false;
      const onPress = (): void => {
        pressed = true;
        throw new Error("pressed and failed");
      };
      const handle = run(createElement(Button, { autoFocus: true, onPress }, "Go"), { advanced });
      await handle.whenIdle();
      await vi.waitFor(() => {
        advanced.input.emit("data", Buffer.from("\r"));
        expect(pressed).toBe(true);
      });
      handle.exit();
      await handle.waitUntilExit();
      expect(stderr.mock.calls.join("")).toContain("Error: pressed and failed");
    } finally {
      stderr.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("leaves no error listener on a piped output", async () => {
    const advanced = streams(false);
    for (const label of ["first", "second"]) {
      const handle = run(createElement(Text, null, label), { advanced });
      await handle.whenIdle();
      handle.exit();
      await handle.waitUntilExit();
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(advanced.output.listenerCount("error")).toBe(0);
  });

  it("does not keep the terminal when run() throws", async () => {
    const advanced = streams(true);
    const element = createElement(Text, null, "ready");
    // No file can have this name, so the search for the config file fails while run() claims the terminal.
    const [, entry = ""] = process.argv;
    process.argv[1] = `/${"a".repeat(5000)}`;
    try {
      expect(() => run(element, { advanced })).toThrow("ENAMETOOLONG");
    } finally {
      process.argv[1] = entry;
    }
    const handle = run(element, { advanced });
    handle.exit();
    await expect(handle.waitUntilExit()).resolves.toMatchObject({ outcome: "closed" });
  });
});
