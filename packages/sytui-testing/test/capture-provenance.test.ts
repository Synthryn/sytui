import { describe, expect, it } from "vitest";

import {
  CAPTURE_PROVENANCE_SCHEMA,
  CaptureProvenanceValidationError,
  validateCaptureProvenance,
} from "../src/capture-provenance.ts";

function baseCapture(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    actualSgrDepth: "truecolor",
    environment: { COLORTERM: "truecolor", NO_COLOR: false, TERM: "xterm-256color" },
    liveness: { alive: true, assertions: ["state=interactive"], state: "interactive" },
    mux: { name: "none", passthrough: false, passthroughEvidence: null, version: null },
    renderRoute: "cell",
    screenshot: { kind: "cell" },
    terminal: { name: "kitty", version: "0.40.1" },
    ...overrides,
  };
}

function richCapture(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return baseCapture({
    graphicsWitness: { frame: "frame-1", kind: "kitty" },
    mux: { name: "none", passthrough: false, passthroughEvidence: null, version: null },
    pixelGeometry: {
      cell: { height: 16, width: 8 },
      font: { family: "monospace", size: 13 },
    },
    rawKittyPayloadMarkers: { end: "\u001b\\", start: "\u001b_G" },
    renderRoute: "kitty-rich",
    screenshot: { kind: "pixel" },
    ...overrides,
  });
}

describe("capture provenance", () => {
  it("admits labeled cell and synthetic captures", () => {
    expect(validateCaptureProvenance(baseCapture()).schema).toBe(CAPTURE_PROVENANCE_SCHEMA);
    expect(
      validateCaptureProvenance(baseCapture({ renderRoute: "synthetic", screenshot: undefined }))
        .renderRoute,
    ).toBe("synthetic");
  });

  it("requires rich graphics and raw Kitty witnesses", () => {
    expect(() => validateCaptureProvenance(richCapture({ graphicsWitness: undefined }))).toThrow(
      "graphicsWitness",
    );
    expect(() =>
      validateCaptureProvenance(richCapture({ rawKittyPayloadMarkers: undefined })),
    ).toThrow("rawKittyPayloadMarkers");
    expect(() =>
      validateCaptureProvenance(
        richCapture({ rawKittyPayloadMarkers: { end: "\u001b\\", start: "not-kitty" } }),
      ),
    ).toThrow("ESC_G");
  });

  it("requires environment, terminal, mux, SGR, and liveness metadata", () => {
    const requiredFields = [
      "environment",
      "terminal",
      "mux",
      "actualSgrDepth",
      "liveness",
    ] as const;
    for (const field of requiredFields) {
      const input = baseCapture();
      input[field] = undefined;
      expect(() => validateCaptureProvenance(input)).toThrow(field);
    }
    expect(() =>
      validateCaptureProvenance(
        baseCapture({
          environment: { COLORTERM: null, NO_COLOR: true, TERM: "xterm" },
          actualSgrDepth: "ansi16",
        }),
      ),
    ).toThrow("NO_COLOR");
  });

  it("requires font and cell geometry for pixel screenshots", () => {
    expect(() => validateCaptureProvenance(richCapture({ pixelGeometry: undefined }))).toThrow(
      "pixelGeometry",
    );
    expect(() =>
      validateCaptureProvenance(
        richCapture({
          pixelGeometry: {
            cell: { height: 16, width: 8 },
            font: { family: "monospace", size: 13 },
          },
          renderRoute: "cell",
          screenshot: { kind: "pixel" },
        }),
      ),
    ).toThrow("cell routes");
    expect(
      validateCaptureProvenance(
        baseCapture({
          pixelGeometry: {
            cell: { height: 16, width: 8 },
            font: { family: "monospace", size: 13 },
          },
          renderRoute: "synthetic",
          screenshot: { kind: "pixel" },
        }),
      ).renderRoute,
    ).toBe("synthetic");
  });

  it("does not call tmux cell/fallback output Kitty-rich evidence", () => {
    const tmux = richCapture({
      mux: { name: "tmux", passthrough: false, passthroughEvidence: null, version: "3.4" },
    });
    expect(() => validateCaptureProvenance(tmux)).toThrow("passthrough");
    expect(
      validateCaptureProvenance({
        ...baseCapture(),
        mux: { name: "tmux", passthrough: false, passthroughEvidence: null, version: "3.4" },
      }).renderRoute,
    ).toBe("cell");
    expect(
      validateCaptureProvenance(
        richCapture({
          mux: {
            name: "tmux",
            passthrough: true,
            passthroughEvidence: "tmux passthrough observed",
            version: "3.4",
          },
        }),
      ).mux.name,
    ).toBe("tmux");
  });

  it("rejects Freeze full chrome as physical evidence", () => {
    expect(() =>
      validateCaptureProvenance(
        richCapture({ screenshot: { chrome: "Freeze -c full", kind: "pixel" } }),
      ),
    ).toThrow("Freeze -c full");
    expect(
      validateCaptureProvenance(
        baseCapture({ screenshot: { chrome: "Freeze -c full", kind: "cell" } }),
      ).renderRoute,
    ).toBe("cell");
  });

  it("uses a stable validation error", () => {
    const error = captureError(() => validateCaptureProvenance({}));
    expect(error).toBeInstanceOf(CaptureProvenanceValidationError);
    const code = getValidationCode(error);
    expect(code).toBe("SYTUI_CAPTURE_PROVENANCE_INVALID");
  });
});

function captureError(action: () => unknown): unknown {
  try {
    action();
    return new Error("expected validation to fail");
  } catch (error: unknown) {
    return error;
  }
}

function getValidationCode(error: unknown): string {
  if (error instanceof CaptureProvenanceValidationError) return error.code;
  return "missing-validation-error";
}
