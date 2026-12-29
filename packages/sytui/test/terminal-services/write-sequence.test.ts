import { describe, expect, it } from "vitest";
import {
  nativeWriteSequence,
  UNAVAILABLE_WRITE_SEQUENCE,
} from "../../src/terminal-services/write-sequence.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";

function writer(failure?: string) {
  const written: string[] = [];
  const write = nativeWriteSequence({
    session: {
      writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
        written.push(Buffer.from(sequence).toString("utf8"));
        return failure === undefined ? Promise.resolve() : Promise.reject(new Error(failure));
      },
    },
  });
  return { write, written };
}

const tmux = (text: string): string => `\x1bPtmux;${text.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`;
const STATUS = "\x1b]7501;state=working:app=x\x1b\\";
const PROGRESS = "\x1b]9;4;3\x07";

describe("application-written terminal sequences", () => {
  it.each([
    ["ended by ST", STATUS],
    ["ended by BEL", PROGRESS],
    ["several at once", STATUS + PROGRESS],
    ["with text outside ASCII", "\x1b]2;h\u00e9\u{1f642}\x07"],
    ["in tmux passthrough", tmux(STATUS)],
    ["in nested tmux passthrough", tmux(tmux(STATUS)) + PROGRESS],
  ])("writes an OSC string %s as given", async (_name, sequence) => {
    const { write, written } = writer();
    expect(await write(sequence)).toEqual({ written: true });
    expect(written).toEqual([sequence]);
  });

  it.each([
    ["nothing", ""],
    ["plain text", "hello"],
    ["CSI", "\x1b[2J"],
    ["an unfinished string", "\x1b]9;4;3"],
    ["a string cut inside its terminator", "\x1b]9;4;3\x1b"],
    ["text after a string", `${PROGRESS}x`],
    ["CSI inside a string", "\x1b]9;4\x1b[2J\x07"],
    ["a newline inside a string", "\x1b]9;a\nb\x07"],
    ["a C1 terminator", "\x1b]9;a\u009c"],
    ["CSI in tmux passthrough", tmux("\x1b[2J")],
    ["empty tmux passthrough", tmux("")],
    ["unfinished tmux passthrough", "\x1bPtmux;\x1b\x1b]9;a\x07"],
    ["another DCS string", "\x1bPq#0\x1b\\"],
    ["more than a native write takes", `\x1b]9;${"a".repeat(2 * 1024 * 1024)}\x07`],
  ])("refuses %s and writes nothing", async (_name, sequence) => {
    const { write, written } = writer();
    expect(await write(sequence)).toMatchObject({ written: false, reason: "invalid" });
    expect(written).toEqual([]);
  });

  it("sends only ASCII text under GNU screen, keeping the string ends", async () => {
    const written: string[] = [];
    const write = nativeWriteSequence(
      {
        session: {
          writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
            written.push(Buffer.from(sequence).toString("utf8"));
            return Promise.resolve();
          },
        },
      },
      () => detectEnvironment({ environment: { TERM: "screen", STY: "1.pts" } }),
    );
    await write(`\x1b]2;a\u4e1b\u4e07\x07${STATUS}`);
    expect(written).toEqual([`\x1b]2;a??\x07${STATUS}`]);
  });

  it("reports a failed write and a missing terminal", async () => {
    expect(await writer("boom").write(PROGRESS)).toEqual({
      written: false,
      reason: "failed",
      message: "boom",
    });
    const closed = nativeWriteSequence({ session: null });
    expect(await closed(PROGRESS)).toMatchObject({ written: false, reason: "unavailable" });
    expect(await UNAVAILABLE_WRITE_SEQUENCE(PROGRESS)).toMatchObject({
      written: false,
      reason: "unavailable",
    });
  });

  it("holds a write while another program has the terminal", async () => {
    const written: string[] = [];
    const returned = Promise.withResolvers<void>();
    const write = nativeWriteSequence({
      session: {
        writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
          written.push(Buffer.from(sequence).toString("utf8"));
          return Promise.resolve();
        },
      },
      gate: { lent: true, write: (send) => returned.promise.then(send) },
    });
    const receipt = write(PROGRESS);
    await Promise.resolve();
    expect(written).toEqual([]);
    returned.resolve();
    expect(await receipt).toEqual({ written: true });
    expect(written).toEqual([PROGRESS]);
  });
});
