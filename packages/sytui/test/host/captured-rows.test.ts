import type * as NodeFs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CapturedOutput,
  routeCapturedOutput,
  suspendWithRows,
} from "../../src/host/captured-output.ts";
import { CapturedRows } from "../../src/host/captured-rows.ts";
import { HeldBytes, MAX_HELD_BYTES, releaseHeldOutput } from "../../src/host/held-output.ts";
import { screenGeometry, type TerminalScreenOptions } from "../../src/host/screen.ts";
import { FakeOutput, textBytes } from "./stdio-support.ts";

const written = vi.hoisted((): string[] => []);
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFs>()),
  writeSync: (_descriptor: number, bytes: Uint8Array, offset = 0): number => {
    written.push(Buffer.from(bytes.subarray(offset)).toString());
    return bytes.byteLength - offset;
  },
}));

const decoder = new TextDecoder();
const SCREEN: TerminalScreenOptions = {
  screenMode: "split-footer",
  footerHeight: 3,
  externalOutputMode: "capture-stdout",
};

/** A split footer's capture of `output`, which the test writes to and reads back. */
function capture(output: FakeOutput | typeof process.stdout) {
  const sink = new FakeOutput();
  const write = sink.write.bind(sink);
  const captured = new CapturedOutput(
    (bytes, callback) => write(bytes, callback),
    () => screenGeometry(SCREEN, { columns: 80, rows: 24 }),
    SCREEN,
    output,
  );
  captured.activate();
  captured.patch(output);
  return { captured, sink };
}

/** The rows `writes` print once a newline ends them. */
function printed(writes: readonly string[]): string[] {
  const rows: string[] = [];
  const sent = new CapturedRows(new HeldBytes());
  sent.route = (lines) => void rows.push(...lines);
  for (const text of writes) sent.send(textBytes(text));
  sent.send(textBytes("\n"));
  return rows;
}

/** What `action` throws, as a list of none or one. */
function thrownBy(action: () => void): unknown[] {
  try {
    action();
    return [];
  } catch (cause: unknown) {
    return [cause];
  }
}

describe("a line with no newline on its way to the rows above a footer", () => {
  it.each([
    [["10%\r20%\r", "100%"], "100%"],
    [["10%\r", "20%\r"], "20%"],
    [["a longer line\r", "\r", "new"], "new"],
    [["done", "\r"], "done"],
  ])("prints what follows the last carriage return of %j", (writes, row) => {
    expect(printed(writes)).toEqual([row]);
  });

  it("keeps the newest of an endless line", () => {
    const [row] = printed(["a".repeat(MAX_HELD_BYTES), "b".repeat(10)]);
    expect(row).toHaveLength(MAX_HELD_BYTES);
    expect(row?.endsWith("a".repeat(5) + "b".repeat(10))).toBe(true);
  });
});

describe("clears queued for the area above a footer", () => {
  it.each([
    ["repeated", "\u001b[2J".repeat(9000)],
    ["between text", "x\u001b[2J".repeat(9000)],
  ])("leave the footer working when %s", async (_name, clears) => {
    const output = new FakeOutput();
    const { captured, sink } = capture(output);

    // A write the full queue refuses is fine; nothing after it may fail for it.
    const refused = [0, 1, 2].flatMap(() => thrownBy(() => void output.write(clears)));
    expect(refused).toEqual(refused.map((): unknown => expect.any(RangeError)));
    await captured.writeFrame(textBytes("first frame"));
    output.write("later line\n");
    await captured.writeFrame(textBytes("second frame"));

    const terminal = decoder.decode(Buffer.concat(sink.writes));
    expect(terminal).toContain("later line");
    expect(terminal).toContain("second frame");
    captured.restore(output);
  });
});

describe("rows sent to a native footer when the app is suspended", () => {
  const isTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  afterEach(() => {
    if (isTTY === undefined) Reflect.deleteProperty(process.stdout, "isTTY");
    else Object.defineProperty(process.stdout, "isTTY", isTTY);
    written.length = 0;
  });

  it("are not printed again once the session has given the terminal back", async () => {
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    const rows: string[] = [];
    const stop = routeCapturedOutput((lines) => {
      rows.push(...lines);
      return Promise.resolve();
    });
    const { captured } = capture(process.stdout);

    process.stdout.write("said once\n");
    suspendWithRows({ suspendTerminal: () => undefined });
    releaseHeldOutput();

    expect(rows).toEqual(["said once"]);
    expect(written.join("")).not.toContain("said once");
    captured.restore(process.stdout);
    await stop();
  });
});
