import { describe, expect, it } from "vitest";

import { captureDiagnosticAnsi } from "../src/diagnostics-capture.ts";

describe("native diagnostic capture", () => {
  it("returns native output without re-encoding it and redacts supplied text", () => {
    const output = new TextEncoder().encode("\u001b[31msecret\u001b[0m");

    expect(captureDiagnosticAnsi(output)).toBe("\u001b[31msecret\u001b[0m");
    expect(captureDiagnosticAnsi({ output, redactedText: Object.freeze(["secret"]) })).toBe(
      "\u001b[31m<redacted>\u001b[0m",
    );
  });

  it("fails closed for invalid UTF-8 and unbounded redaction evidence", () => {
    expect(captureDiagnosticAnsi(Uint8Array.from([0xff]))).toBe("capture unavailable");
    expect(
      captureDiagnosticAnsi({
        output: new Uint8Array(),
        redactedText: ["x".repeat(1_000_001)],
      }),
    ).toBe("capture unavailable");
  });
});
