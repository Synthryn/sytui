import { describe, expect, it } from "vitest";

import {
  diagnoseStyleFailure,
  diagnoseStyleBundle,
  MAX_STYLE_DIAGNOSTIC_ELEMENT_BYTES,
  MAX_STYLE_DIAGNOSTIC_PROVENANCE,
  MAX_STYLE_DIAGNOSTIC_SUGGESTIONS,
  MAX_STYLE_DIAGNOSTICS,
  normalizeStyleDiagnostic,
  normalizeStyleDiagnostics,
  styleDiagnosticFailure,
} from "../../src/core/style-diagnostics.ts";
import { compileStyle } from "../../src/core/style.ts";

function requireStyleError(result: ReturnType<typeof compileStyle>) {
  if (result.ok) throw new Error("expected style compilation to fail");
  return result.error;
}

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
        code: "SYTUI_STYLE_UNKNOWN_UTILITY",
        contractId: "sytui.core",
        contractRevision: "0.15",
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
    expect(diagnostic.code).toBe(diagnostic.error.code);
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

  it("adapts the StyleBundle diagnostic and provenance collections", () => {
    const snapshot = diagnoseStyleBundle({
      diagnostics: [
        {
          kind: "TokenTooLong",
          message: "source candidate exceeds its byte limit",
          file: "src/panel.tsx",
          span: { start: 4, end: 132 },
        },
      ],
      provenance: [
        {
          site: { file: "src/panel.tsx", span: { start: 4, end: 132 } },
          tokenText: "p-1",
          body: { start: 4, end: 7 },
          property: 1,
          contribution: "winner",
        },
      ],
    });

    expect(snapshot).toMatchObject({
      truncated: false,
      diagnostics: [
        {
          phase: "build",
          code: "SYTUI_STYLE_SOURCE_TOKEN_TOO_LONG",
          kind: "limit",
          source: { file: "src/panel.tsx", span: { start: 4, end: 132 } },
        },
      ],
    });
    expect(snapshot.diagnostics[0]?.source.provenance).toHaveLength(1);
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

  it("routes compileStyle failures through the canonical diagnostic adapter", () => {
    const error = requireStyleError(compileStyle({ utilities: "not-a-utility" }));
    const runtime = diagnoseStyleFailure(error, "runtime", {
      file: "src/panel.tsx",
      token: "not-a-utility",
    });
    const build = normalizeStyleDiagnostic({
      phase: "build",
      code: "SYTUI_STYLE_UNKNOWN_UTILITY",
      expected: error.expected,
      received: error.received,
      remedy: error.remedy,
      source: { file: "src/panel.tsx", token: "not-a-utility" },
    });

    expect(error.code).toBe("SYTUI_STYLE_UNKNOWN_UTILITY");
    expect(runtime.code).toBe(build.code);
    expect(runtime.error).toEqual(build.error);
    expect(runtime.source).toEqual(build.source);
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
      code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY",
      kind: "unsupported",
      received: ["truecolor"],
    });

    expect(limited.error).toMatchObject({
      code: "SYTUI_STYLE_LIMIT_EXCEEDED",
      class: "resource-limit",
      received: ["257"],
    });
    expect(unsupported).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY", class: "unavailable-capability" },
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

  it("stops before normalizing oversized diagnostic elements and aggregates", () => {
    const diagnostic = normalizeStyleDiagnostic({
      phase: "runtime",
      code: "SYTUI_STYLE_INVALID_VALUE",
      expected: ["é".repeat(MAX_STYLE_DIAGNOSTIC_ELEMENT_BYTES)],
      received: Array.from({ length: MAX_STYLE_DIAGNOSTICS }, (_, index) => `received-${index}`),
      suggestions: ["first", "second", "third", "fourth"],
    });

    expect(diagnostic.expected).toEqual([`<text:length=${MAX_STYLE_DIAGNOSTIC_ELEMENT_BYTES}>`]);
    expect(diagnostic.received.length).toBeLessThan(MAX_STYLE_DIAGNOSTICS);
    expect(diagnostic.suggestions).toEqual(["first", "second", "third"]);
    expect(diagnostic.truncated).toBe(true);
  });
});
