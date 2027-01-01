import { describe, expect, it } from "vitest";
import { disposeNativeFacadeSession } from "../src/native-facade-disposal.ts";

describe("native facade session disposal", () => {
  it("reports a repeated failure as the same error, so it is logged once", async () => {
    const session = {
      isDisposed: () => false,
      dispose: () => {
        throw new Error("could not restore terminal modes");
      },
    };
    const reported: unknown[] = [];
    const report = (error: unknown) => void reported.push(error);
    await disposeNativeFacadeSession(session, report);
    await disposeNativeFacadeSession(session, report);
    expect(reported).toHaveLength(2);
    expect(reported[1]).toBe(reported[0]);
  });
});
