import { describe, expect, it } from "vitest";
import {
  nativeTerminalTitle,
  UNAVAILABLE_TERMINAL_TITLE,
} from "../../src/terminal-services/title.ts";

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");

function titled(failure?: string) {
  const written: string[] = [];
  const title = nativeTerminalTitle({
    session: {
      writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
        written.push(text(sequence));
        return failure === undefined ? Promise.resolve() : Promise.reject(new Error(failure));
      },
    },
  });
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
    expect(written).toEqual(["\x1b[22;2t\x1b]2;t\x07", "\x1b[23;2t"]);
  });

  it("restore on close pops a pushed title, and a set after null pushes again", async () => {
    const { terminalTitle, restore, written } = titled();
    await terminalTitle("t");
    await restore();
    await terminalTitle("u");
    expect(written).toEqual(["\x1b[22;2t\x1b]2;t\x07", "\x1b[23;2t", "\x1b[22;2t\x1b]2;u\x07"]);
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
