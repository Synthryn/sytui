import { describe, expect, it } from "vitest";

import { runWithWriteHeldUntilNextRead } from "./app-fixture.ts";

describe("SyTUI terminal app step", () => {
  it("keeps reading input while the frame an input step rendered is still being written", async () => {
    await expect(runWithWriteHeldUntilNextRead()).resolves.toEqual({ outcome: "eof" });
  });
});
