import { describe, expect, it } from "vitest";
import { validateContractValue, type CellFrame } from "@sytui/spec";

import {
  CAPTURE_PROVENANCE_SCHEMA,
  CaptureProvenanceValidationError,
  createKittyPayloadMarkers,
  hashCaptureBytes,
  validateCaptureEvidence,
  validateCaptureProvenance,
} from "../src/capture-provenance.ts";
import { captureDiagnosticPng } from "../src/diagnostics-capture.ts";

function baseCapture(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    actualSgrDepth: "truecolor",
    environment: { COLORTERM: "truecolor", NO_COLOR: false, TERM: "xterm-256color" },
    liveness: { alive: true, assertions: ["state=interactive"], state: "interactive" },
    mux: { name: "none", passthrough: false, passthroughEvidence: null, version: null },
    renderRoute: "cell",
    screenshot: { kind: "cell" },
    schema: CAPTURE_PROVENANCE_SCHEMA,
    screenshotHash: "a".repeat(64),
    terminal: { name: "kitty", version: "0.40.1" },
    ...overrides,
  };
}

function richCapture(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return baseCapture({
    graphicsWitness: {
      frame: "frame-1",
      kind: "kitty",
      screenshotHash: "a".repeat(64),
    },
    mux: { name: "none", passthrough: false, passthroughEvidence: null, version: null },
    pixelGeometry: {
      cell: { height: 16, width: 8 },
      font: { family: "monospace", size: 13 },
    },
    rawKittyPayloadMarkers: {
      end: "\u001b\\",
      payloadHash: "b".repeat(64),
      start: "\u001b_G",
    },
    rawKittyPayloadHash: "b".repeat(64),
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
      validateCaptureProvenance(richCapture({ rawKittyPayloadHash: undefined })),
    ).toThrow("rawKittyPayloadHash");
    expect(() =>
      validateCaptureProvenance(richCapture({ rawKittyPayloadMarkers: undefined })),
    ).toThrow("rawKittyPayloadMarkers");
    expect(() =>
      validateCaptureProvenance(
        richCapture({
          rawKittyPayloadMarkers: {
            end: "\u001b\\",
            payloadHash: "b".repeat(64),
            start: "not-kitty",
          },
        }),
      ),
    ).toThrow("ESC_G");
    expect(() =>
      validateCaptureProvenance(
        richCapture({
          graphicsWitness: {
            frame: "frame-1",
            kind: "kitty",
            screenshotHash: "c".repeat(64),
          },
        }),
      ),
    ).toThrow("screenshotHash");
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

  it("requires the exact schema and observed numeric versions", () => {
    expect(() => validateCaptureProvenance(baseCapture({ schema: undefined }))).toThrow("schema");
    expect(() => validateCaptureProvenance(baseCapture({ schema: "unknown" }))).toThrow("schema");
    expect(() =>
      validateCaptureProvenance(baseCapture({ terminal: { name: "kitty", version: "unknown" } })),
    ).toThrow("terminal.version");
    expect(() =>
      validateCaptureProvenance(
        baseCapture({
          mux: { name: "tmux", passthrough: false, passthroughEvidence: null, version: "unknown" },
        }),
      ),
    ).toThrow("mux.version");
  });

  it("hashes raw bytes without text re-encoding", () => {
    expect(hashCaptureBytes(Uint8Array.from([0, 255, 27, 95, 71]))).toBe(
      "9cb580820ef590611c3e5cfaef89a0fd9b3cffe1771593619ab86a9455f07801",
    );
    expect(createKittyPayloadMarkers(Uint8Array.from([27, 95, 71, 97, 27, 92]))).toEqual({
      end: "\u001b\\",
      payloadHash: "6a830a8551618cd2617ce6fd056c2e61e68dd6e051e50e58c321276b0d25a224",
      start: "\u001b_G",
    });
    expect(() => createKittyPayloadMarkers(Uint8Array.from([1, 2, 3]))).toThrow(
      "Kitty start and end",
    );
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
            passthroughEvidence: "b".repeat(64),
            version: "3.4",
          },
        }),
      ).mux.name,
    ).toBe("tmux");
  });

  it("rejects case-insensitive Freeze full chrome with flexible whitespace", () => {
    for (const chrome of [
      "Freeze -c full",
      "freeze\t-c\tfull",
      "FREEZE  -C   FULL",
      "fReEzE \n-C \r FuLl",
    ]) {
      expect(() =>
        validateCaptureProvenance(richCapture({ screenshot: { chrome, kind: "pixel" } })),
      ).toThrow("Freeze -c full chrome is not physical evidence");
    }

    expect(() =>
      validateCaptureProvenance(
        richCapture({ screenshot: { command: "fReEzE \t-C\tFuLl", kind: "pixel" } }),
      ),
    ).toThrow("Freeze -c full chrome is not physical evidence");

    expect(
      validateCaptureProvenance(
        richCapture({ screenshot: { command: "capture -c full", kind: "pixel" } }),
      ).renderRoute,
    ).toBe("kitty-rich");
    expect(
      validateCaptureProvenance(
        richCapture({ screenshot: { command: "Freeze -c partial", kind: "pixel" } }),
      ).renderRoute,
    ).toBe("kitty-rich");
    expect(
      validateCaptureProvenance(
        baseCapture({ screenshot: { chrome: "freeze\t-C\tfull", kind: "cell" } }),
      ).renderRoute,
    ).toBe("cell");
  });

  it("uses a stable validation error", () => {
    const error = captureError(() => validateCaptureProvenance({}));
    expect(error).toBeInstanceOf(CaptureProvenanceValidationError);
    const code = getValidationCode(error);
    expect(code).toBe("SYTUI_CAPTURE_PROVENANCE_INVALID");
  });

  it("admits real diagnostic PNG output only as synthetic evidence", () => {
    const frame = syntheticCellFrame();
    expect(validateContractValue("CellFrame", frame).ok).toBe(true);
    const capture = requirePngCapture(captureDiagnosticPng(frame));
    expect(capture.renderRoute).toBe("synthetic");
    expect(capture.provenance.schema).toBe(CAPTURE_PROVENANCE_SCHEMA);
    expect(validateCaptureEvidence(capture)).toMatchObject({ renderRoute: "synthetic" });
    expect(() =>
      validateCaptureEvidence({
        ...capture,
        artifactHash: "0".repeat(64),
      }),
    ).toThrow("artifactHash");
    expect(() =>
      validateCaptureEvidence({
        ...capture,
        provenance: { ...capture.provenance, schema: "unknown" },
      }),
    ).toThrow("provenance.schema");
    expect(() =>
      validateCaptureEvidence({
        ...capture,
        schema: "unknown",
      }),
    ).toThrow("schema");
    expect(() => validateCaptureEvidence({ ...capture, renderRoute: undefined })).toThrow(
      "renderRoute",
    );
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

function requirePngCapture(
  result: ReturnType<typeof captureDiagnosticPng>,
): NonNullable<Extract<typeof result, { readonly ok: true }>["value"]> {
  if (!result.ok) throw new Error(`unexpected PNG capture failure: ${result.error.code}`);
  return result.value;
}

function syntheticCellFrame(): CellFrame {
  return {
    cells: [
      { kind: "empty", linkId: null, styleId: "0" },
      { kind: "empty", linkId: null, styleId: "0" },
    ],
    columns: 2,
    cursor: null,
    frameHash: "0".repeat(64),
    frameId: "0",
    links: [],
    rows: 1,
    sceneRevision: "0",
    spans: [],
    spec: { contractId: "CellFrame", revision: "0.5" },
    styles: [{ attributes: [], background: "default", foreground: "default", id: "0" }],
    themeProfileHash: "0".repeat(64),
    unicodeProfileHash: "0".repeat(64),
  };
}
