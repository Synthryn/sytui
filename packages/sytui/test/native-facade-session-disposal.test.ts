import { describe, expect, it } from "vitest";
import { disposeNativeFacadeSession } from "../src/native-facade-disposal.ts";

describe("native facade session disposal", () => {
  it("reports a repeated failure as the same error, so it is logged once", () => {
    const session = {
      isDisposed: () => false,
      dispose: () => {
        throw new Error("could not restore terminal modes");
      },
    };
    const reported: unknown[] = [];
    const report = (error: unknown) => void reported.push(error);
    disposeNativeFacadeSession(session as never, report);
    disposeNativeFacadeSession(session as never, report);
    expect(reported).toHaveLength(2);
    expect(reported[1]).toBe(reported[0]);
  });
});
