import { afterEach, describe, expect, it, vi } from "vitest";
import { createStdioTerminalHandle } from "../../src/host/index.ts";
import { CLOSE_PLAN, FakeInput, FakeOutput, OPEN_PLAN } from "./stdio-support.ts";

describe("Shift+click reporting", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("asks for Shift+click when told to and gives it back on close", () => {
    vi.stubEnv("SYTUI_SHIFT_CLICK", "1");
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input: new FakeInput(),
      output,
      modes: { mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    const written = output.writes.map((bytes) => new TextDecoder().decode(bytes)).join("");
    expect(written.indexOf("\u001b[>1s")).toBeGreaterThan(written.indexOf("\u001b[?1006h"));
    expect(written.indexOf("\u001b[>0s")).toBeGreaterThan(written.indexOf("\u001b[>1s"));
  });
});
