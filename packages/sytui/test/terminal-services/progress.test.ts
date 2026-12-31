import { describe, expect, it } from "vitest";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import { nativeTerminalProgress } from "../../src/terminal-services/progress.ts";

function progressOn(environment: Readonly<Record<string, string>>, refuses = () => false) {
  const written: string[] = [];
  const progress = nativeTerminalProgress(
    {
      session: {
        writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
          if (refuses()) return Promise.reject(new Error("requires a physical terminal"));
          written.push(Buffer.from(sequence).toString("utf8"));
          return Promise.resolve();
        },
      },
    },
    () => detectEnvironment({ environment }),
  );
  return { ...progress, written };
}

const GHOSTTY = { TERM: "xterm-ghostty" };

describe("terminal progress", () => {
  it("writes a percentage with its state, and removes it once", async () => {
    const { terminalProgress, restore, written } = progressOn(GHOSTTY);
    await terminalProgress({ value: 3, max: 4 });
    await terminalProgress({ value: 2, state: "error" });
    await terminalProgress({});
    await terminalProgress(null);
    await restore();
    expect(written).toEqual([
      "\x1b]9;4;1;75\x07",
      "\x1b]9;4;2;100\x07",
      "\x1b]9;4;3;\x07",
      "\x1b]9;4;0;\x07",
    ]);
  });

  it("removes shown progress when the app closes", async () => {
    const { terminalProgress, restore, written } = progressOn(GHOSTTY);
    await terminalProgress({ value: 0.5 });
    await restore();
    expect(written).toEqual(["\x1b]9;4;1;50\x07", "\x1b]9;4;0;\x07"]);
  });

  it("leaves nothing to remove at exit when the terminal refused it", async () => {
    const listeners = process.listenerCount("exit");
    const { terminalProgress } = progressOn(GHOSTTY, () => true);
    expect(await terminalProgress({ value: 1 })).toMatchObject({ set: false });
    expect(process.listenerCount("exit")).toBe(listeners);
  });

  it("removes at close the progress whose removal the terminal refused", async () => {
    let refuses = false;
    const { terminalProgress, restore, written } = progressOn(GHOSTTY, () => refuses);
    await terminalProgress({ value: 1 });
    refuses = true;
    expect(await terminalProgress(null)).toMatchObject({ set: false });
    refuses = false;
    await restore();
    expect(written).toEqual(["\x1b]9;4;1;100\x07", "\x1b]9;4;0;\x07"]);
  });

  it("writes nothing to a terminal that would show a notification instead", async () => {
    const { terminalProgress, written } = progressOn({ TERM: "xterm-kitty" });
    expect(await terminalProgress({ value: 1 })).toMatchObject({
      set: false,
      reason: "unsupported",
    });
    expect(written).toEqual([]);
  });

  it.each([
    ["kitty(0.47.0)", true, ["\x1b]9;4;1;100\x07"]],
    ["kitty(0.46.2)", false, []],
  ])("shows progress in Kitty by its version reply %s: %s", async (version, set, sent) => {
    const written: string[] = [];
    const { terminalProgress } = nativeTerminalProgress(
      {
        session: {
          writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
            written.push(Buffer.from(sequence).toString("utf8"));
            return Promise.resolve();
          },
        },
      },
      () =>
        detectEnvironment({
          environment: { TERM: "xterm-kitty" },
          replies: {
            version,
            keyboardProtocol: true,
            colorScheme: null,
            primaryAttributes: null,
            secondaryAttributes: null,
            graphicsAttributes: null,
          },
        }),
    );
    expect(await terminalProgress({ value: 1 })).toMatchObject({ set });
    expect(written).toEqual(sent);
  });
});
