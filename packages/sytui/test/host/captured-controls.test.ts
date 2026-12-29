import { describe, expect, it } from "vitest";
import { CapturedOutput } from "../../src/host/captured-output.ts";
import { screenGeometry, type TerminalScreenOptions } from "../../src/host/screen.ts";
import { RegionSafeOutput } from "../../src/host/region-safe-output.ts";
import { FakeOutput, transformAtSplit, transformBytewise, textBytes } from "./stdio-support.ts";

const decoder = new TextDecoder();

/** Weighted towards what opens, fills and ends sequences and characters. */
const PARTS = [
  0x1b, 0x5b, 0x5d, 0x50, 0x5c, 0x07, 0x18, 0x0a, 0x0d, 0x3b, 0x3f, 0x31, 0x6d, 0x4a, 0x68, 0x61,
  0x20, 0x7f, 0x00, 0x08, 0x90, 0x9b, 0x9c, 0x9d, 0x9f, 0xc2, 0xe2, 0xf0, 0x80, 0xa0, 0xff,
].map((byte) => [byte]);
PARTS.push([0xe2, 0x9c, 0x93], [0xc2, 0x9b], [0xc2, 0x9c]);

/** The sequences the filter admits. */
const ADMITTED = new RegExp(String.raw`\u001b\[[0-9:;]*[@A-HJ-MPSXdfm]`, "gu");

type Random = (limit: number) => number;

function seeded(start: number): Random {
  let seed = start;
  return (limit) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % limit;
  };
}

/** `count` runs of random parts, each followed by a plain line of its own. */
function randomLines(random: Random, count: number): number[] {
  const bytes: number[] = [];
  for (let line = 0; line < count; line += 1) {
    const parts = Array.from({ length: random(24) }, () => PARTS[random(PARTS.length)] ?? []);
    bytes.push(...parts.flat(), ...textBytes(`\nplain ${line}\n`));
  }
  return bytes;
}

/** What the filter lets through when `bytes` arrive in random chunks; throws unless valid UTF-8. */
function decodeInChunks(random: Random, bytes: readonly number[]): string {
  const parser = new RegionSafeOutput();
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < bytes.length;) {
    const end = at + 1 + random(9);
    chunks.push(parser.transform(Uint8Array.from(bytes.slice(at, end)), null, 65_536));
    at = end;
  }
  chunks.push(parser.finish(65_536));
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

/** The control characters in `text` outside the admitted sequences. */
function controlsIn(text: string): readonly string[] {
  return Array.from(text.replace(ADMITTED, "")).filter((character) => {
    const code = character.codePointAt(0) ?? 0;
    return (code < 0x20 && !"\b\t\n\r".includes(character)) || (code >= 0x7f && code <= 0x9f);
  });
}

/** Colour, a cursor mode, a window title and a link, each opened by a C1 control. */
const EIGHT_BIT = "out\u009b31mC1\u009b?25l\u009d0;title\u009c\u009d8;;https://a.example\u0007!";

describe("strings that run too long or never end above a split footer", () => {
  it.each([
    ["an oversized string", `text before\n\u001b]52;c;${"a".repeat(6000)}\u0007text after\n`],
    [
      "an oversized string never ended",
      `text before\n\u001b]52;c;${"a".repeat(6000)}\ntext after\n`,
    ],
    ["an oversized sequence", `text before\n\u001b[${"1".repeat(6000)}mtext after\n`],
    ["a stray C1 opener", "text before\n\u00e2\u0080\u009d and so on\ntext after\n"],
    ["a title with a check mark", "text before\n\u001b]0;\u2713 done\u0007text after\n"],
    ["an escape at the end of a line", "text before\n\u001b\ntext after\n"],
  ])("keep the text around %s", (_name, written) => {
    for (const run of [transformBytewise, (bytes: Uint8Array) => transformAtSplit(bytes, 20)]) {
      const lines = decoder.decode(run(textBytes(written))).split("\n");
      expect(lines).toContain("text before");
      expect(lines).toContain("text after");
      expect(lines.join("\n")).not.toContain("done");
    }
  });

  it("lets no control through and loses no plain line, whatever bytes and splits arrive", () => {
    const random = seeded(1);
    for (let round = 0; round < 500; round += 1) {
      const bytes = randomLines(random, 4);
      const text = decodeInChunks(random, bytes);
      const input = `bytes ${bytes.join(",")}`;
      expect(controlsIn(text), input).toEqual([]);
      expect(text.split("\n"), input).toEqual(
        expect.arrayContaining(["plain 0", "plain 1", "plain 2", "plain 3"]),
      );
    }
  });
});

describe("C1 controls in text for the area above a split footer", () => {
  it("follow the rule of their escape forms at every chunk split", () => {
    const bytes = textBytes(EIGHT_BIT);
    for (let splitAt = 0; splitAt <= bytes.byteLength; splitAt += 1) {
      expect(decoder.decode(transformAtSplit(bytes, splitAt))).toBe("out\u001b[31mC1!");
    }
  });

  it("follow it in the rows a routed footer appends, as text and as bytes", async () => {
    const output = new FakeOutput();
    const screen: TerminalScreenOptions = {
      screenMode: "split-footer",
      footerHeight: 3,
      externalOutputMode: "capture-stdout",
    };
    // Bound before the capture takes over the stream's `write`.
    const write = output.write.bind(output);
    const captured = new CapturedOutput(
      (bytes, callback) => write(bytes, callback),
      () => screenGeometry(screen, { columns: 80, rows: 24 }),
      screen,
      output,
    );
    captured.activate();
    captured.patch(output);
    // A footer under the cursor appends every captured line as a row.
    captured.placeFooter({ anchorCursor: true, clearOnExit: false });

    output.write("out\u009b31mC1\n");
    output.write(Buffer.from([0x9b, 0x33, 0x32, 0x6d, 0x72, 0x61, 0x77, 0x0a]));
    await Promise.resolve();

    const written = decoder.decode(Buffer.concat(output.writes));
    expect(written).toContain("out\u001b[31mC1");
    expect(written).toContain("\u001b[32mraw");
    expect(written).not.toMatch(/[\u0080-\u009f]/u);
    captured.restore(output);
  });
});
