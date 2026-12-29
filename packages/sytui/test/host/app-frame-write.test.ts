import { describe, expect, it } from "vitest";
import { writeAppFrame } from "../../src/host/app-frame-write.ts";
import { NodeTerminalHostError } from "../../src/host/host-node-contracts.ts";

describe("a failed terminal write", () => {
  it("names the system error that stopped it", async () => {
    const cause = new NodeTerminalHostError("SYTUI_HOST_HANDLE_FAILURE", {
      cause: new Error("write EPIPE"),
    });
    const host = { write: () => Promise.reject(cause) };
    const write = writeAppFrame(host as never, {} as never);
    await expect(write).rejects.toMatchObject({
      message: expect.stringContaining("write EPIPE"),
      cause,
    });
  });
});
