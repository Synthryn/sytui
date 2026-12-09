import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { run, Scrollback } from "../src/index.ts";
import {
  appOptions,
  settles,
  stripAnsiCsi,
  TestInput,
  TestOutput,
} from "./public-facade-fixtures.ts";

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
      expect(await settles(() => written().includes("finished turn"))).toBe(true);
      // The item reached scrollback above a footer that holds only the live row.
      expect(written()).toContain("\r\nfinished turn");
      expect(written()).toContain("live footer");
    } finally {
      handle.exit();
      await handle.waitUntilExit();
    }
  });
});
