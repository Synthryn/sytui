import { describe, expect, it } from "vitest";

import { toHostError } from "../../src/host/host-node-validation.js";

describe("toHostError", () => {
  it("keeps the failed operation's error as cause without leaking its text", () => {
    const native = new Error("SYTUI_NAPI_INVALID_STATE: native pending work queue is full");
    const error = toHostError("read terminal input", native);

    expect(error.cause).toBe(native);
    expect(error.code).toBe("SYTUI_HOST_HANDLE_FAILURE");
    expect(error.message).toBe("SYTUI_HOST_HANDLE_FAILURE: terminal handle operation failed");
  });
});
