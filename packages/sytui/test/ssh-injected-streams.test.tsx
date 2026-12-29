import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { run } from "../src/index.ts";
import { TestInputStream, TestOutputStream } from "../src/testing-streams.ts";
import { eventually } from "./support/eventually.ts";

class Recording extends TestOutputStream {
  bytes = "";

  override write(...arguments_: unknown[]): boolean {
    const chunk = arguments_[0];
    this.bytes += Buffer.from(chunk instanceof Uint8Array ? chunk : String(chunk)).toString();
    return super.write(...arguments_);
  }
}

describe("run() on a channel passed in, as an SSH server does", () => {
  it("keeps its colours after input and a resize, also when the route is named ssh", async () => {
    const input = new TestInputStream(40, 6);
    const output = new Recording(40, 6);
    const handle = run(createElement("span", { className: "text-[#ff0000]" }, "coloured"), {
      advanced: {
        input,
        output,
        remote: true,
        interrupts: { signalPolicy: "caller" },
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          route: "ssh",
          term: "xterm-256color",
          dimensions: { columns: 40, rows: 6 },
        },
      },
    });
    const coloured = /38;5;\d+/u;
    await eventually(() => expect(output.bytes).toMatch(coloured));

    input.feed("\r");
    await handle.whenIdle();
    output.bytes = "";
    output.columns = 30;
    output.emit("resize");

    await eventually(() => expect(output.bytes).toContain("coloured"));
    await handle.whenIdle();
    expect(output.bytes).toMatch(coloured);
    handle.exit();
    await handle.waitUntilExit();
  });
});
