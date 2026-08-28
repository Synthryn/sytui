import { describe, expect, it } from "vitest";

import { captureDiagnosticAnsi } from "../src/diagnostics-capture.ts";

describe("native diagnostic capture", () => {
  it("returns native output without re-encoding it and redacts native byte spans", () => {
    const output = new TextEncoder().encode("\u001b[31msec\u001b[0m\u001b[32mret\u001b[0m");
    const firstStart = "\u001b[31m".length;
    const secondStart = "\u001b[31msec\u001b[0m\u001b[32m".length;

    expect(captureDiagnosticAnsi(output)).toBe("\u001b[31msec\u001b[0m\u001b[32mret\u001b[0m");
    expect(
      captureDiagnosticAnsi({
        output,
        redactedRanges: Object.freeze([
          { start: firstStart, end: firstStart + 3 },
          { start: secondStart, end: secondStart + 3 },
        ]),
      }),
    ).toBe("\u001b[31m<redacted>\u001b[0m\u001b[32m<redacted>\u001b[0m");
  });

  it("fails closed for malformed native redaction ranges", () => {
    const output = new TextEncoder().encode("\u001b[31msecret\u001b[0m");

    expect(captureDiagnosticAnsi({ output, redactedRanges: [{ start: 1, end: 99 }] })).toBe(
      "capture unavailable",
    );
    expect(
      captureDiagnosticAnsi({
        output,
        redactedRanges: [{ start: Number.NaN, end: 2 }],
      }),
    ).toBe("capture unavailable");
  });

  it("fails closed for invalid UTF-8 and unbounded redaction evidence", () => {
    expect(captureDiagnosticAnsi(Uint8Array.from([0xff]))).toBe("capture unavailable");
    expect(
      captureDiagnosticAnsi({
        output: new Uint8Array(),
        redactedRanges: Array.from({ length: 16_385 }, () => ({ start: 0, end: 0 })),
      }),
    ).toBe("capture unavailable");
  });
});
