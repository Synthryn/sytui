import { beforeAll, describe, expect, it, vi } from "vitest";
import { admitNativeMessages } from "../../src/host/native-messages.ts";
import { nativeClipboard } from "../../src/terminal-services/clipboard.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import { nativeTerminalProgress } from "../../src/terminal-services/progress.ts";
import { nativeTerminalTitle } from "../../src/terminal-services/title.ts";

const QUEUE_FULL = "native pending work queue is full";

const environment = () => detectEnvironment({ environment: { TERM_PROGRAM: "ghostty" } });

const copyOf = (text: string): unknown =>
  expect.stringContaining(Buffer.from(text).toString("base64"));

/** The services of an app whose native queue is full until `drain`, and what the terminal got. */
function services() {
  const written: string[] = [];
  let refusal: string | null = QUEUE_FULL;
  const bridge = {
    session: {
      writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
        if (refusal !== null) throw new Error(refusal);
        written.push(Buffer.from(sequence).toString("latin1"));
        return Promise.resolve();
      },
    },
  };
  return {
    written,
    drain: () => void (refusal = null),
    dispose: () => void (refusal = "native session is already disposed"),
    title: nativeTerminalTitle(bridge, environment),
    progress: nativeTerminalProgress(bridge, environment).terminalProgress,
    clipboard: nativeClipboard(bridge, environment, () => Promise.resolve(false)),
  };
}

describe("terminal writes while the native queue is full", () => {
  beforeAll(() => {
    admitNativeMessages(
      {
        queueFull: QUEUE_FULL,
        residentLimit: "native resident limit",
        incompleteDisposal: "native disposal incomplete",
      },
      "test",
    );
  });

  it("go out in order once there is room, each copy once and only the newest title", async () => {
    const { clipboard, drain, progress, title, written } = services();
    const receipts = Promise.all([
      title.terminalTitle("first"),
      clipboard.write("one"),
      progress({ value: 0.1 }),
      title.terminalTitle("second"),
      clipboard.write("two"),
      progress({ value: 0.9 }),
      title.terminalTitle("third"),
    ]);
    drain();

    expect(await receipts).toMatchObject([
      { set: true },
      { ok: true },
      { set: true },
      { set: true },
      { ok: true },
      { set: true },
      { set: true },
    ]);
    // The first title is outdated by then; its part that keeps the person's title goes out.
    expect(written).toEqual([
      "\u001b[22;2t",
      copyOf("one"),
      copyOf("two"),
      expect.stringContaining(";90"),
      expect.stringContaining("third"),
    ]);
  });

  it("gives the person's title back although the newer title was never sent", async () => {
    const { drain, title, written } = services();
    const shown = title.terminalTitle("first");
    const replaced = title.terminalTitle("second");
    const restored = title.restore();
    drain();
    await Promise.all([shown, replaced, restored]);

    expect(written).toHaveLength(2);
    expect(written[0]).toBe("\u001b[22;2t");
    expect(written[1]).toContain("\u001b[23;2t");
    expect(written.join("")).not.toContain("second");
  });

  it("are given to the session at once while there is room, as the app may end next", async () => {
    const { clipboard, drain, title, written } = services();
    drain();
    const receipts = [title.terminalTitle("first"), clipboard.write("one")];

    expect(written).toEqual([expect.stringContaining("first"), copyOf("one")]);
    await Promise.all(receipts);
  });

  it("end with the app instead of waiting on", async () => {
    vi.useFakeTimers();
    try {
      const { clipboard, dispose, title, written } = services();
      const receipts = Promise.all([title.terminalTitle("first"), clipboard.write("one")]);
      dispose();
      await vi.advanceTimersByTimeAsync(50);

      expect(await receipts).toMatchObject([{ set: false }, { ok: false }]);
      expect(written).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
