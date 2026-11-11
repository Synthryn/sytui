import { describe, expect, it } from "vitest";

import { NativeOutputCorrelationRegistry } from "../../src/host/native-output-correlation.ts";

describe("native output correlation registry", () => {
  it("keeps the registry bounded across more than 256 successful renders", () => {
    const registry = new NativeOutputCorrelationRegistry();
    for (let index = 0; index < 512; index += 1) {
      const correlation = { frame: `frame-${index}`, rootEpoch: String(index) };
      registry.stage(correlation);
      expect(registry.consume(correlation.frame)).toBe(correlation.rootEpoch);
    }
    expect(registry.peek("frame-0")).toBeUndefined();
    expect(registry.peek("frame-511")).toBeUndefined();
  });

  it("cancels an aborted prepared correlation before retrying the same frame", () => {
    const registry = new NativeOutputCorrelationRegistry();
    const correlation = { frame: "retry-frame", rootEpoch: "1" };

    registry.stage(correlation);
    expect(registry.cancel(correlation)).toBe(true);
    expect(registry.peek(correlation.frame)).toBeUndefined();
    expect(registry.cancel(correlation)).toBe(false);

    registry.stage(correlation);
    expect(registry.consume(correlation.frame)).toBe(correlation.rootEpoch);
  });
});
