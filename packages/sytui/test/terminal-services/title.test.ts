import type * as FileSystem from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  nativeTerminalTitle,
  UNAVAILABLE_TERMINAL_TITLE,
} from "../../src/terminal-services/title.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import { terminalSafe } from "../../src/terminal-services/terminal-safe.ts";

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");

/** What reached a file descriptor synchronously, as on the way out of the process. */
const synchronous = vi.hoisted((): [number, string][] => []);

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof FileSystem>()),
  writeSync: vi.fn<(fd: number, data: Uint8Array) => number>((fd, data) => {
    synchronous.push([fd, Buffer.from(data).toString()]);
    return data.byteLength;
  }),
}));

/** A terminal that can be lent: writes after that are dropped. */
function lendable() {
  let lent = false;
  const write = <Value>(send: () => Promise<Value>, dropped: Value): Promise<Value> =>
    lent ? Promise.resolve(dropped) : send();
  return {
    lend: (): void => {
      lent = true;
    },
    gate: {
      get lent() {
        return lent;
      },
      write: <Value>(send: () => Promise<Value>, _accepted: unknown, dropped: Value) =>
        write(send, dropped),
    },
  };
}

function titled(failure?: string, environment?: Record<string, string>) {
  const written: string[] = [];
  const title = nativeTerminalTitle(
    {
      session: {
        writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
          written.push(text(sequence));
          return failure === undefined ? Promise.resolve() : Promise.reject(new Error(failure));
        },
      },
    },
    environment === undefined ? undefined : () => detectEnvironment({ environment }),
  );
  return { ...title, written };
}

describe("terminal title", () => {
  it("pushes the person's title once, then only sets", async () => {
    const { terminalTitle, written } = titled();
    expect(await terminalTitle("one")).toEqual({ set: true });
    await terminalTitle("two");
    expect(written).toEqual(["\x1b[22;2t\x1b]2;one\x07", "\x1b]2;two\x07"]);
  });

  it("removes C0, DEL and C1 controls so text cannot end the sequence", async () => {
    const { terminalTitle, written } = titled();
    await terminalTitle("a\x1b]0;x\x07b\x7fc\x85d\u009ce\n");
    expect(written).toEqual(["\x1b[22;2t\x1b]2;a]0;xbcde\x07"]);
  });

  it("refuses a title over 256 characters and writes nothing", async () => {
    const { terminalTitle, written } = titled();
    expect(await terminalTitle("x".repeat(257))).toMatchObject({ set: false, reason: "invalid" });
    expect(written).toEqual([]);
    expect(await terminalTitle("x".repeat(256))).toEqual({ set: true });
  });

  it("null pops once; a second null and restore write nothing", async () => {
    const { terminalTitle, restore, written } = titled();
    await terminalTitle("t");
    await terminalTitle(null);
    await terminalTitle(null);
    await restore();
    expect(written).toEqual(["\x1b[22;2t\x1b]2;t\x07", "\x1b]2;\x07\x1b[23;2t"]);
  });

  it("restore on close pops a pushed title, and a set after null pushes again", async () => {
    const { terminalTitle, restore, written } = titled();
    await terminalTitle("t");
    await restore();
    await terminalTitle("u");
    expect(written).toEqual([
      "\x1b[22;2t\x1b]2;t\x07",
      "\x1b]2;\x07\x1b[23;2t",
      "\x1b[22;2t\x1b]2;u\x07",
    ]);
  });

  it("restores WezTerm by name, and restores on process exit only while pushed", async () => {
    const listeners = process.listenerCount("exit");
    const { terminalTitle, restore, written } = titled(undefined, { TERM_PROGRAM: "WezTerm" });
    await terminalTitle("t");
    expect(process.listenerCount("exit")).toBe(listeners + 1);
    await restore();
    expect(process.listenerCount("exit")).toBe(listeners);
    expect(written[1]).toBe("\x1b]2;wezterm\x07\x1b[23;2t");
  });

  it("a failed first write leaves nothing pushed", async () => {
    const { terminalTitle, written } = titled("boom");
    expect(await terminalTitle("t")).toEqual({ set: false, reason: "failed", message: "boom" });
    await terminalTitle(null);
    expect(written).toHaveLength(1);
  });

  it("reports unavailable without a native session", async () => {
    const { terminalTitle } = nativeTerminalTitle({ session: null });
    expect(await terminalTitle("t")).toMatchObject({ set: false, reason: "unavailable" });
    expect(await UNAVAILABLE_TERMINAL_TITLE("t")).toMatchObject({
      set: false,
      reason: "unavailable",
    });
  });
});

describe("hostile text written to a terminal", () => {
  it("sends only printable ASCII in a title under GNU screen", async () => {
    const written: string[] = [];
    const { terminalTitle } = nativeTerminalTitle(
      {
        session: {
          writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
            written.push(new TextDecoder().decode(sequence));
            return Promise.resolve();
          },
        },
      },
      () => detectEnvironment({ environment: { TERM: "screen", STY: "1.pts" } }),
    );
    await terminalTitle("a\u00dc\u001b\\b");
    expect(written.join("")).toContain("\u001b]2;a?\\b\u0007");
  });

  it("removes every control but newline and tab from text an app writes itself", () => {
    expect(terminalSafe("a\u001b[31mb\u009b2J\r\n\tc\u0000\u007f")).toBe("a[31mb2J\n\tc");
    expect(terminalSafe("pay \u202e001\u202c \u2066now\u2069\u200b")).toBe("pay 001 now");
  });

  it("keeps joined Indic letters and drawn Arabic signs, and removes blank fillers", async () => {
    // Sinhala SRII, Devanagari KA with a half form, Bengali RA with a joiner before the virama.
    const words =
      "\u0dc1\u0dca\u200d\u0dbb\u0dd3 \u0915\u094d\u200d\u0937 \u09b0\u200d\u09cd\u09af";
    const signs = "\u0600\u0661 \u06dd";
    const { terminalTitle, written } = titled();
    await terminalTitle(`${words} ${signs}\u3164\u115f\u1160\uffa0 a\u200db`);
    expect(written).toEqual([`\u001b[22;2t\u001b]2;${words} ${signs} ab\u0007`]);
  });
});

describe("closing while another program has the terminal", () => {
  it("still puts the person's title back", async () => {
    const terminal = lendable();
    const title = nativeTerminalTitle({
      session: { writeTerminalSequence: () => Promise.resolve() },
      gate: terminal.gate,
    });
    await title.terminalTitle("editing");
    terminal.lend();
    await title.restore();
    expect(synchronous.at(-1)).toEqual([1, "\x1b]2;\x07\x1b[23;2t"]);
  });
});
