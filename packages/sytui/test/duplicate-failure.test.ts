import { describe, expect, it } from "vitest";
import { disposeNativeSessionWithRetry } from "../src/host/native-session-dispose.ts";

describe("a session two owners dispose", () => {
  it("gives both the same error object, so it is reported once", () => {
    const session = {
      dispose(): never {
        throw new Error("could not restore terminal modes");
      },
    };
    const facade = disposalFailure(session);
    expect(disposalFailure(session)).toBe(facade);
  });
});

function disposalFailure(session: { dispose(): void }): unknown {
  try {
    disposeNativeSessionWithRetry(session, 0);
  } catch (error: unknown) {
    return error;
  }
  return null;
}
