import { describe, expect, it } from "vitest";
import { CapturedOutput } from "../../src/host/captured-output.ts";
import { screenGeometry, type TerminalScreenOptions } from "../../src/host/screen.ts";
import { FakeOutput, transformAtSplit, textBytes } from "./stdio-support.ts";

const decoder = new TextDecoder();

/** Colour, a cursor mode, a window title and a link, each opened by a C1 control. */
const EIGHT_BIT = "out\u009b31mC1\u009b?25l\u009d0;title\u009c\u009d8;;https://a.example\u0007!";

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
