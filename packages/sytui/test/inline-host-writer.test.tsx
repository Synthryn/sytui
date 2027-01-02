import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { run, Scrollback } from "../src/index.ts";
import { appOptions, stripAnsiCsi, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { eventually } from "./support/eventually.ts";

/** A terminal stream that acknowledges each write, as a real one does once it is flushed. */
class AckedOutput extends TestOutput {
  override write(bytes: Uint8Array, done?: () => void): boolean {
    super.write(bytes);
    done?.();
    return true;
  }
}

describe("inline footer on the host writer", () => {
  it("writes Scrollback items through the host terminal when the native session only paints", async () => {
    const output = new AckedOutput();
    output.columns = 40;
    output.rows = 12;
    const base = appOptions(new TestInput(), output).advanced;
    const handle = run(
      createElement(
        "view",
        null,
        createElement(Scrollback<string>, {
          items: ["finished turn"],
          children: (line: string) => createElement("text", null, line),
        }),
        createElement("text", null, "live footer"),
      ),
      {
        advanced: {
          ...base,
          screenMode: "split-footer",
          footerHeight: "auto",
          externalOutputMode: "passthrough",
        },
      },
    );
    const written = (): string =>
      stripAnsiCsi(new TextDecoder().decode(Uint8Array.from(output.bytes)));
    try {
      await eventually(() => expect(written()).toContain("finished turn"));
      expect(written()).toContain("\r\nfinished turn");
      expect(written()).toContain("live footer");
    } finally {
      handle.exit();
      await handle.waitUntilExit();
    }
  });

  it.each([
    ["names the folder of the process on the terminal of the process", { remote: false }, true],
    ["leaves the folder to the app on a terminal of its own", {}, false],
  ])("%s", async (_, place, named) => {
    const output = new AckedOutput();
    const base = appOptions(new TestInput(), output).advanced;
    const handle = run(createElement("text", null, "live footer"), {
      advanced: { ...base, ...place, screenMode: "split-footer", footerHeight: 1 },
    });
    await handle.whenIdle();
    handle.exit();
    await handle.waitUntilExit();
    expect(Buffer.from(output.bytes).includes("\u001b]7;file://")).toBe(named);
  });
});
