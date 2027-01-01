import { describe, expect, it } from "vitest";

import { createStdioTerminal } from "../../src/host/index.ts";
import { CLOSE_PLAN, FakeInput, FakeOutput, OPEN_PLAN, textBytes } from "./stdio-support.ts";

describe("a terminal whose size cannot be read", () => {
  it.each(["split-footer", "alternate-screen"] as const)(
    "ends neither the writes nor the session (%s)",
    async (screenMode) => {
      const output = new FakeOutput();
      output.blockWrites = true;
      const terminal = createStdioTerminal({ input: new FakeInput(), output, screenMode });
      expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
      const frame = terminal.sink.write(textBytes("frame"), 0);
      output.emit(
        "error",
        Object.assign(new Error("getWindowSize ENOTTY"), { syscall: "getWindowSize" }),
      );
      output.blockWrites = false;
      output.emit("drain");

      await expect(frame).resolves.toMatchObject({ status: "accepted" });
      expect(await terminal.handle.close(CLOSE_PLAN)).toMatchObject({ outcome: "closed" });
    },
  );
});
