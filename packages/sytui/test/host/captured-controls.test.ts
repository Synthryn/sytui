import { describe, expect, it } from "vitest";
import { CapturedOutput } from "../../src/host/captured-output.ts";
import { screenGeometry, type TerminalScreenOptions } from "../../src/host/screen.ts";
import { RegionSafeOutput } from "../../src/host/region-safe-output.ts";
import { FakeOutput, transformAtSplit, transformBytewise, textBytes } from "./stdio-support.ts";

const decoder = new TextDecoder();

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
    // Weighted towards what opens, fills and ends sequences and characters.
    const parts = [
      [0x1b],
      [0x5b],
      [0x5d],
      [0x50],
      [0x5c],
      [0x07],
      [0x18],
      [0x0a],
      [0x0d],
      [0x3b],
      [0x3f],
      [0x31],
      [0x6d],
      [0x4a],
      [0x68],
      [0x61],
      [0x20],
      [0x7f],
      [0x00],
      [0x08],
      [0x90],
      [0x9b],
      [0x9c],
      [0x9d],
      [0x9f],
      [0xc2],
      [0xe2],
      [0xf0],
      [0x80],
      [0xa0],
      [0xff],
      [0xe2, 0x9c, 0x93],
      [0xc2, 0x9b],
      [0xc2, 0x9c],
    ];
    let seed = 1;
    const below = (limit: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };
    const admitted = /\u001b\[[0-9:;]*[@A-HJ-MPSXdfm]/gu;
    const control = /[\u0000-\u0007\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
    for (let round = 0; round < 500; round += 1) {
      const bytes: number[] = [];
      for (let line = 0; line < 4; line += 1) {
        for (let count = below(24); count > 0; count -= 1) {
          bytes.push(...(parts[below(parts.length)] ?? []));
        }
        bytes.push(...textBytes(`\nplain ${line}\n`));
      }
      const parser = new RegionSafeOutput();
      const chunks: Uint8Array[] = [];
      for (let at = 0; at < bytes.length;) {
        const end = at + 1 + below(9);
        chunks.push(parser.transform(Uint8Array.from(bytes.slice(at, end)), null, 65_536));
        at = end;
      }
      chunks.push(parser.finish(65_536));
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
      const input = `bytes ${bytes.join(",")}`;
      expect(control.test(text.replace(admitted, "")), input).toBe(false);
      const lines = text.split("\n");
      for (let line = 0; line < 4; line += 1) expect(lines, input).toContain(`plain ${line}`);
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
