import { describe, expect, it } from "vitest";

import {
  MAX_STYLE_DIAGNOSTIC_PROVENANCE,
  MAX_STYLE_DIAGNOSTIC_SUGGESTIONS,
  MAX_STYLE_DIAGNOSTICS,
  normalizeStyleDiagnostic,
  normalizeStyleDiagnostics,
  styleDiagnosticFailure,
} from "../src/style-diagnostics.ts";

describe("style compile diagnostics", () => {
  it("retains Rust compiler fields and source provenance in one model", () => {
    const diagnostic = normalizeStyleDiagnostic({
      phase: "build",
      code: "SYTUI_STYLE_UNKNOWN_UTILITY",
      detail: "utility body is not in the canonical catalog",
      offending: "bg-missing",
      source: {
        file: "src/panel.tsx",
        span: { start: 14, end: 24 },
        token: "bg-missing",
        property: 9,
        provenance: [
          {
            site: { file: "src/panel.tsx", span: { start: 14, end: 24 } },
            tokenText: "bg-missing",
            body: { start: 17, end: 24 },
            property: 9,
            contribution: "winner",
          },
        ],
      },
      suggestions: ["bg-surface", "bg-accent"],
    });

    expect(diagnostic).toMatchObject({
      phase: "build",
      kind: "value",
      code: "SYTUI_STYLE_UNKNOWN_UTILITY",
      message: "utility body is not in the canonical catalog",
      expected: ["a valid style value"],
      received: ["bg-missing"],
      source: {
        file: "src/panel.tsx",
        span: { start: 14, end: 24 },
        token: "bg-missing",
        property: 9,
      },
      suggestions: ["bg-surface", "bg-accent"],
      error: {
        code: "SYTUI_SCHEMA_VALIDATION_FAILED",
        contractId: "sytui.core",
        contractRevision: "0.10",
      },
    });
    expect(diagnostic.source.provenance[0]).toEqual({
      file: "src/panel.tsx",
      identity: null,
      span: { start: 14, end: 24 },
      token: "bg-missing",
      body: { start: 17, end: 24 },
      property: 9,
      contribution: "winner",
    });
  });

  it("accepts flat Rust scanner and compiler records", () => {
    const scanner = normalizeStyleDiagnostic({
      phase: "build",
      kind: "FileTooLarge",
      message: "source file exceeds its byte limit",
      file: "src/panel.tsx",
      span: { start: 0, end: 128 },
    });
    const compiler = normalizeStyleDiagnostic({
      phase: "runtime",
      kind: "UnsupportedFunction",
      detail: "dynamic function is not admitted",
      offending: "theme(secret)",
      span: { start: 3, end: 15 },
      property: 4,
      provenance: { file: "src/panel.tsx", span: { start: 3, end: 15 } },
    });

    expect(scanner).toMatchObject({
      code: "SYTUI_STYLE_SOURCE_FILE_TOO_LARGE",
      kind: "source",
      source: { file: "src/panel.tsx", span: { start: 0, end: 128 } },
    });
    expect(compiler).toMatchObject({
      code: "SYTUI_STYLE_UNSUPPORTED_FUNCTION",
      kind: "dynamic",
      source: { span: { start: 3, end: 15 }, property: 4 },
    });
  });

  it("keeps build and runtime error fields equivalent for one compiler failure", () => {
    const input = {
      code: "SYTUI_STYLE_INVALID_VARIANT",
      detail: "variant is not supported",
      offending: "hovered:bg-surface",
      source: { file: "src/panel.tsx", span: { start: 1, end: 20 }, token: "hovered:bg-surface" },
    } as const;
    const build = normalizeStyleDiagnostic({ ...input, phase: "build" });
    const runtime = normalizeStyleDiagnostic({ ...input, phase: "runtime" });

    expect(build).toMatchObject({ phase: "build", kind: "variant" });
    expect(runtime).toMatchObject({ phase: "runtime", kind: "variant" });
    expect(runtime.error).toEqual(build.error);
    expect(runtime.source).toEqual(build.source);
    expect(runtime.expected).toEqual(build.expected);
    expect(runtime.received).toEqual(build.received);
  });

  it("classifies limits and unsupported semantics through ContractResult", () => {
    const limited = normalizeStyleDiagnostic({
      phase: "runtime",
      code: "SYTUI_STYLE_LIMIT_EXCEEDED",
      kind: "limit",
      offending: 257,
    });
    const unsupported = styleDiagnosticFailure({
      phase: "runtime",
      code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
      kind: "unsupported",
      received: ["truecolor"],
    });

    expect(limited.error).toMatchObject({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "resource-limit",
      received: ["257"],
    });
    expect(unsupported).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE", class: "unavailable-capability" },
    });
    expect(Object.isFrozen(unsupported)).toBe(true);
  });

  it("redacts sensitive values and bounds suggestions, provenance, and diagnostics", () => {
    const diagnostic = normalizeStyleDiagnostic({
      phase: "build",
      code: "SYTUI_STYLE_DYNAMIC_FUNCTION",
      message: "password=secret-value",
      received: ["Bearer sk_live_secret"],
      source: {
        file: "src/panel.tsx",
        token: "password=secret-value",
        provenance: Array.from({ length: MAX_STYLE_DIAGNOSTIC_PROVENANCE + 1 }, () => ({})),
      },
      suggestions: Array.from(
        { length: MAX_STYLE_DIAGNOSTIC_SUGGESTIONS + 1 },
        (_, index) => `suggestion-${index}`,
      ),
    });
    const snapshot = normalizeStyleDiagnostics(
      Array.from({ length: MAX_STYLE_DIAGNOSTICS + 1 }, (_, index) => ({
        phase: "runtime" as const,
        code: `SYTUI_STYLE_INVALID_VALUE_${index}`,
      })),
    );

    expect(diagnostic.message).toBe("<redacted>");
    expect(diagnostic.received).toEqual(["<redacted>"]);
    expect(diagnostic.source.token).toBe("<redacted>");
    expect(diagnostic.source.provenance).toHaveLength(MAX_STYLE_DIAGNOSTIC_PROVENANCE);
    expect(diagnostic.suggestions).toHaveLength(MAX_STYLE_DIAGNOSTIC_SUGGESTIONS);
    expect(JSON.stringify(diagnostic)).not.toContain("secret-value");
    expect(snapshot.diagnostics).toHaveLength(MAX_STYLE_DIAGNOSTICS);
    expect(snapshot.truncated).toBe(true);
  });
});
