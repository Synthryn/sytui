import { describe, expect, it } from "vitest";
import { nativeClipboard } from "../../src/terminal-services/clipboard.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";

const STALE = "SYTUI_NAPI_STALE_GENERATION: native terminal control generation is stale";
const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");

function session(
  environment: Record<string, string>,
  failures: readonly string[] = [],
): {
  readonly clipboard: ReturnType<typeof nativeClipboard>;
  readonly written: string[];
} {
  const written: string[] = [];
  const clipboard = nativeClipboard(
    {
      session: {
        writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
          const failure = failures[written.length];
          written.push(text(sequence));
          return failure === undefined ? Promise.resolve() : Promise.reject(new Error(failure));
        },
      },
    },
    () => detectEnvironment({ environment }),
  );
  return { clipboard, written };
}

describe("nativeClipboard", () => {
  it("writes again when a resize made the first write stale", async () => {
    const { clipboard, written } = session({}, [STALE]);
    expect((await clipboard.write("copied")).ok).toBe(true);
    expect(written).toHaveLength(2);
  });

  it("gives up with a failure receipt when every attempt is stale", async () => {
    const { clipboard, written } = session({}, [STALE, STALE, STALE, STALE]);
    expect(await clipboard.write("copied")).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_WRITE_FAILED",
    });
    expect(written).toHaveLength(3);
  });

  it("does not repeat a write refused for another reason", async () => {
    const { clipboard, written } = session({}, [
      "SYTUI_NAPI_INVALID_STATE: native session is already disposed",
    ]);
    expect(await clipboard.write("copied")).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_WRITE_FAILED",
    });
    expect(written).toHaveLength(1);
  });

  it("reports unavailable without a native session", async () => {
    const clipboard = nativeClipboard({ session: null }, () =>
      detectEnvironment({ environment: {} }),
    );
    expect(await clipboard.write("x")).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_UNAVAILABLE",
    });
  });

  it("rejects text over the bound or with a lone surrogate without writing", async () => {
    const { clipboard, written } = session({});
    expect(await clipboard.write("a".repeat(1_048_577))).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_WRITE_FAILED",
    });
    expect(await clipboard.write("\ud800")).toMatchObject({ ok: false });
    expect(written).toEqual([]);
  });

  describe("route", () => {
    it("writes bare OSC 52 on a direct terminal", async () => {
      const { clipboard, written } = session({ TERM_PROGRAM: "ghostty" });
      expect(await clipboard.write("hi")).toEqual({
        ok: true,
        transport: "osc52",
        acceptance: "unconfirmed",
      });
      expect(written).toEqual(["\x1b]52;c;aGk=\x07"]);
    });

    it("wraps for tmux with doubled escapes", async () => {
      const { clipboard, written } = session({ TMUX: "/tmp/tmux-1/default,1,0" });
      expect(await clipboard.write("hi")).toMatchObject({ ok: true, transport: "osc52-tmux" });
      expect(written).toEqual(["\x1bPtmux;\x1b\x1b]52;c;aGk=\x07\x1b\\"]);
    });

    it("wraps for screen in a plain DCS", async () => {
      const { clipboard, written } = session({ STY: "1.pts-0" });
      expect(await clipboard.write("hi")).toMatchObject({ ok: true, transport: "osc52-screen" });
      expect(written).toEqual(["\x1bP\x1b]52;c;aGk=\x07\x1b\\"]);
    });

    it("never wraps under Mosh, which drops the sequence either way", async () => {
      const { clipboard, written } = session({ TMUX: "x", MOSH_CONNECTION: "1" });
      expect(await clipboard.write("hi")).toMatchObject({ transport: "osc52" });
      expect(written).toEqual(["\x1b]52;c;aGk=\x07"]);
    });

    it("fills the primary selection when asked", async () => {
      const { clipboard, written } = session({});
      await clipboard.write("hi", { target: "primary" });
      expect(written).toEqual(["\x1b]52;p;aGk=\x07"]);
    });

    it("keeps terminal controls inside the base64 payload", async () => {
      const { clipboard, written } = session({});
      await clipboard.write("a\x1b]52;c;?\x07");
      expect(written).toHaveLength(1);
      expect(written[0]?.startsWith("\x1b]52;c;")).toBe(true);
      expect(written[0]?.slice(7, -1)).toMatch(/^[A-Za-z0-9+/=]+$/u);
      expect(written[0]?.endsWith("\x07")).toBe(true);
    });
  });
});
