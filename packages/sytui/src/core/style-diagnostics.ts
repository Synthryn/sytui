import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  isContractErrorCode,
  type ContractError,
  type ContractErrorCode,
  type ContractErrorContext,
  type ContractResult,
} from "../spec/index.ts";

import { canonicalStyleFailureCode, StyleInputError } from "./style-validation.ts";

/** Keep diagnostics useful without allowing source metadata to become a log sink. */
export const MAX_STYLE_DIAGNOSTICS = 256;
export const MAX_STYLE_DIAGNOSTIC_SUGGESTIONS = 3;
export const MAX_STYLE_DIAGNOSTIC_PROVENANCE = 16;
export const MAX_STYLE_DIAGNOSTIC_SPAN = 8 * 1024 * 1024;
export const MAX_STYLE_DIAGNOSTIC_ELEMENTS = 16;
export const MAX_STYLE_DIAGNOSTIC_ELEMENT_BYTES = 512;
export const MAX_STYLE_DIAGNOSTIC_LIST_BYTES = 4 * 1024;

const MAX_DIAGNOSTIC_TEXT = 512;
const MAX_DIAGNOSTIC_PATH = 512;
const TEXT_ENCODER = new TextEncoder();
const SECRET_TOKEN_PATTERN =
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{4,}|\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|passwd|password|secret)\b\s*[:=]\s*[^\s,;]+|-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu;
const STYLE_CODE_ALIASES: ReadonlyMap<string, ContractErrorCode> = new Map([
  ["SYTUI_BOUNDARY_CYCLE", "SYTUI_STYLE_CYCLE"],
  ["SYTUI_BOUNDARY_LIMIT_EXCEEDED", "SYTUI_STYLE_LIMIT_EXCEEDED"],
  ["SYTUI_BOUNDARY_MALFORMED_VALUE", "SYTUI_STYLE_INVALID_VALUE"],
  ["SYTUI_BOUNDARY_UNSAFE_NUMBER", "SYTUI_STYLE_INVALID_VALUE"],
  ["SYTUI_REQUIRED_FEATURE_UNAVAILABLE", "SYTUI_STYLE_UNSUPPORTED_CAPABILITY"],
  ["SYTUI_SCHEMA_VALIDATION_FAILED", "SYTUI_STYLE_INVALID_VALUE"],
]);

/** The stage which produced a diagnostic. */
export type StyleDiagnosticPhase = "build" | "runtime";

/** Stable coarse categories shared by the Rust and TypeScript boundaries. */
export type StyleDiagnosticKind =
  | "syntax"
  | "variant"
  | "value"
  | "theme"
  | "extension"
  | "unsupported"
  | "dynamic"
  | "limit"
  | "source";

export interface StyleDiagnosticSpan {
  readonly start: number;
  readonly end: number;
}

/** One bounded source location retained by a diagnostic. */
export interface StyleDiagnosticSource {
  readonly file: string | null;
  readonly span: StyleDiagnosticSpan | null;
  readonly token: string | null;
  readonly property: string | number | null;
  readonly provenance: readonly StyleDiagnosticProvenance[];
}

/** Source-to-declaration provenance copied from a Rust style bundle map. */
export interface StyleDiagnosticProvenance {
  readonly file: string | null;
  readonly identity: string | null;
  readonly span: StyleDiagnosticSpan | null;
  readonly token: string | null;
  readonly body: StyleDiagnosticSpan | null;
  readonly property: string | number | null;
  readonly contribution: "winner" | "overridden" | null;
}

export interface StyleDiagnosticSourceInput {
  readonly file?: unknown;
  readonly span?: unknown;
  readonly token?: unknown;
  readonly property?: unknown;
  readonly provenance?: unknown;
}

/** Optional identity and redacted-cause fields retained by the canonical error context. */
export type StyleDiagnosticContextInput = Partial<ContractErrorContext>;

/** Structural input accepted from scanner, bundle, and native compiler adapters. */
export interface StyleDiagnosticInput {
  readonly phase: StyleDiagnosticPhase;
  /** Rust's stable code, or one of the existing core ContractError codes. */
  readonly code?: string;
  readonly kind?: unknown;
  readonly message?: unknown;
  readonly detail?: unknown;
  readonly expected?: readonly unknown[];
  readonly received?: readonly unknown[];
  readonly offending?: unknown;
  readonly remedy?: unknown;
  readonly suggestions?: readonly unknown[];
  readonly source?: StyleDiagnosticSourceInput;
  readonly context?: StyleDiagnosticContextInput;
  /** Direct aliases mirror the fields exposed by Rust compiler diagnostics. */
  readonly file?: unknown;
  readonly span?: unknown;
  readonly token?: unknown;
  readonly property?: unknown;
  readonly provenance?: unknown;
}

/** A complete diagnostic with one canonical ContractError and source metadata. */
export interface StyleCompileDiagnostic {
  readonly phase: StyleDiagnosticPhase;
  readonly kind: StyleDiagnosticKind;
  readonly code: ContractErrorCode;
  readonly message: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly source: StyleDiagnosticSource;
  readonly suggestions: readonly string[];
  readonly truncated: boolean;
  readonly error: ContractError;
}

export interface StyleDiagnosticsSnapshot {
  readonly diagnostics: readonly StyleCompileDiagnostic[];
  readonly truncated: boolean;
}

/** Normalize one build or runtime diagnostic to a canonical ContractError code. */
export function normalizeStyleDiagnostic(input: StyleDiagnosticInput): StyleCompileDiagnostic {
  const rawKind = typeof input.kind === "string" ? input.kind : undefined;
  const rawCode =
    typeof input.code === "string"
      ? input.code
      : rawKind === undefined
        ? "SYTUI_SCHEMA_VALIDATION_FAILED"
        : codeForKind(rawKind);
  const sourceResult = normalizeSource({
    ...input.source,
    file: input.file ?? input.source?.file,
    span: input.span ?? input.source?.span,
    token: input.token ?? input.source?.token,
    property: input.property ?? input.source?.property,
    provenance: input.provenance ?? input.source?.provenance,
  });
  const phase = input.phase === "build" || input.phase === "runtime" ? input.phase : "runtime";
  const kind = isDiagnosticKind(rawKind) ? rawKind : diagnosticKind(rawCode);
  const code = canonicalCode(rawCode, kind);
  const message = sanitizeText(
    firstString(input.message, input.detail),
    defaultMessage(kind, code),
  );
  const expectedResult = normalizeTextList(
    Array.isArray(input.expected) ? input.expected : undefined,
    defaultExpected(kind),
    MAX_STYLE_DIAGNOSTIC_ELEMENTS,
  );
  const receivedResult = normalizeTextList(
    Array.isArray(input.received) ? input.received : undefined,
    input.offending === undefined ? [] : [input.offending],
    MAX_STYLE_DIAGNOSTIC_ELEMENTS,
  );
  const remedy = sanitizeText(input.remedy, defaultRemedy(kind));
  const suggestionsResult = normalizeTextList(
    Array.isArray(input.suggestions) ? input.suggestions : undefined,
    [],
    MAX_STYLE_DIAGNOSTIC_SUGGESTIONS,
  );
  const expected = expectedResult.values;
  const received = receivedResult.values;
  const suggestions = suggestionsResult.values;
  const error = contractErrorFor({
    code,
    kind,
    expected,
    received,
    remedy,
    context: input.context,
  });
  return Object.freeze({
    phase,
    kind,
    code,
    message,
    expected: Object.freeze(expected),
    received: Object.freeze(received),
    remedy,
    source: sourceResult.source,
    suggestions: Object.freeze(suggestions),
    truncated:
      sourceResult.truncated ||
      expectedResult.truncated ||
      receivedResult.truncated ||
      suggestionsResult.truncated,
    error,
  });
}

/** Normalize and bound diagnostics in deterministic input order. */
export function normalizeStyleDiagnostics(
  inputs: readonly StyleDiagnosticInput[],
): StyleDiagnosticsSnapshot {
  const candidates = Array.isArray(inputs) ? inputs : [];
  const diagnostics = candidates.slice(0, MAX_STYLE_DIAGNOSTICS).map(normalizeStyleDiagnostic);
  return Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    truncated: candidates.length > diagnostics.length || diagnostics.some((item) => item.truncated),
  });
}

/** Read the bounded diagnostic/provenance collections exposed by a style bundle. */
export function diagnoseStyleBundle(bundle: unknown): StyleDiagnosticsSnapshot {
  if (!isRecord(bundle) || !Array.isArray(bundle.diagnostics)) {
    return normalizeStyleDiagnostics([
      {
        phase: "build",
        code: "SYTUI_STYLE_SOURCE_SCAN_LIMIT_EXCEEDED",
        kind: "source",
        detail: "style bundle diagnostics are not a bounded collection",
      },
    ]);
  }
  const bundleProvenanceValues = Array.isArray(bundle.provenance)
    ? bundle.provenance.slice(0, MAX_STYLE_DIAGNOSTIC_PROVENANCE + 1)
    : [];
  const boundedDiagnostics = bundle.diagnostics.slice(0, MAX_STYLE_DIAGNOSTICS + 1);
  const inputs = boundedDiagnostics.map((value): StyleDiagnosticInput => {
    const record = isRecord(value) ? value : {};
    const kind = record.kind;
    return {
      phase: "build",
      code: typeof record.code === "string" ? record.code : undefined,
      kind,
      message: record.message,
      detail: record.detail,
      expected: Array.isArray(record.expected) ? record.expected : undefined,
      received: Array.isArray(record.received) ? record.received : undefined,
      offending: record.offending,
      remedy: record.remedy,
      suggestions: Array.isArray(record.suggestions) ? record.suggestions : undefined,
      file: record.file ?? record.path,
      span: record.span,
      token: record.token ?? record.tokenText ?? record.token_text,
      property: record.property ?? record.propertyId ?? record.property_id,
      provenance: record.provenance ?? bundleProvenanceValues,
    };
  });
  const snapshot = normalizeStyleDiagnostics(inputs);
  return Object.freeze({
    diagnostics: snapshot.diagnostics,
    truncated:
      snapshot.truncated ||
      bundle.diagnostics.length > boundedDiagnostics.length ||
      (Array.isArray(bundle.provenance) &&
        bundle.provenance.length > bundleProvenanceValues.length),
  });
}

/** Convert the existing TypeScript style failure into the shared model. */
export function diagnoseStyleFailure(
  cause: unknown,
  phase: StyleDiagnosticPhase = "runtime",
  source?: StyleDiagnosticSourceInput,
): StyleCompileDiagnostic {
  if (cause instanceof StyleInputError) {
    const code = canonicalStyleFailureCode(cause);
    return normalizeStyleDiagnostic({
      phase,
      code,
      kind: diagnosticKind(code),
      message: cause.message,
      expected: [cause.expected],
      received: [cause.received],
      remedy: cause.remedy,
      source,
    });
  }
  if (isContractError(cause)) {
    const code = styleCodeForContractError(cause);
    return normalizeStyleDiagnostic({
      phase,
      code,
      message: undefined,
      expected: cause.expected,
      received: cause.received,
      remedy: cause.remedy,
      source,
      context: {
        instanceId: cause.instanceId,
        generation: cause.generation,
        correlationId: cause.correlationId,
        traceId: cause.traceId,
      },
    });
  }
  return normalizeStyleDiagnostic({
    phase,
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    kind: "value",
    expected: ["a valid immutable style compilation"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the complete style input and retry",
    source,
  });
}

/** Return the canonical failure half of a normalized style diagnostic. */
export function styleDiagnosticFailure(input: StyleDiagnosticInput): ContractResult<never> {
  return Object.freeze({ ok: false, error: normalizeStyleDiagnostic(input).error });
}

/** Convert one caught runtime/build failure through the canonical adapter. */
export function styleDiagnosticFailureFromError(
  cause: unknown,
  phase: StyleDiagnosticPhase = "runtime",
  source?: StyleDiagnosticSourceInput,
): ContractResult<never> {
  return Object.freeze({ ok: false, error: diagnoseStyleFailure(cause, phase, source).error });
}

function contractErrorFor(input: {
  readonly code: ContractErrorCode;
  readonly kind: StyleDiagnosticKind;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly context?: StyleDiagnosticContextInput;
}): ContractError {
  const result = contractFailure({
    code: input.code,
    class:
      input.kind === "limit"
        ? "resource-limit"
        : input.kind === "unsupported"
          ? "unavailable-capability"
          : input.kind === "extension"
            ? "contract-mismatch"
            : "invalid-input",
    operation: "boundary.parse",
    expected: input.expected,
    received: input.received,
    remedy: input.remedy,
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
      ...normalizeContext(input.context),
    }),
  });
  if (result.ok) throw new Error("style diagnostic failure unexpectedly succeeded");
  return result.error;
}

function normalizeSource(input: StyleDiagnosticSourceInput | undefined): {
  readonly source: StyleDiagnosticSource;
  readonly truncated: boolean;
} {
  const provenanceValues = Array.isArray(input?.provenance)
    ? input.provenance
    : input?.provenance === undefined
      ? []
      : [input.provenance];
  const provenance = provenanceValues
    .slice(0, MAX_STYLE_DIAGNOSTIC_PROVENANCE)
    .map(normalizeProvenance);
  return Object.freeze({
    source: Object.freeze({
      file: boundedPath(input?.file),
      span: normalizeSpan(input?.span),
      token: boundedText(input?.token),
      property: boundedProperty(input?.property),
      provenance: Object.freeze(provenance),
    }),
    truncated: provenanceValues.length > provenance.length,
  });
}

function normalizeContext(
  input: StyleDiagnosticContextInput | undefined,
): StyleDiagnosticContextInput {
  return {
    instanceId: contextValue(input?.instanceId),
    generation: contextValue(input?.generation),
    correlationId: contextValue(input?.correlationId),
    traceId: contextValue(input?.traceId),
    cause: input?.cause ?? null,
  };
}

function contextValue(value: unknown): string | null {
  return boundedText(value);
}

function normalizeProvenance(input: unknown): StyleDiagnosticProvenance {
  const record = isRecord(input) ? input : {};
  const site = isRecord(record.site) ? record.site : record;
  const span = record.span ?? record.sourceSpan ?? site.span;
  return Object.freeze({
    file: boundedPath(site.file ?? site.path ?? site.fileName ?? site.file_name),
    identity: boundedText(site.identity),
    span: normalizeSpan(span),
    token: boundedText(record.token ?? record.tokenText ?? record.token_text),
    body: normalizeSpan(record.body ?? record.bodySpan ?? record.body_span),
    property: boundedProperty(record.property ?? record.propertyId ?? record.property_id),
    contribution: contribution(record.contribution),
  });
}

function normalizeSpan(value: unknown): StyleDiagnosticSpan | null {
  if (!isRecord(value)) return null;
  const start = value.start;
  const end = value.end;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > MAX_STYLE_DIAGNOSTIC_SPAN
  ) {
    return null;
  }
  return Object.freeze({ start, end });
}

function boundedPath(value: unknown): string | null {
  return typeof value === "string" &&
    value.length <= MAX_DIAGNOSTIC_PATH &&
    diagnosticValueBytes(value) <= MAX_STYLE_DIAGNOSTIC_ELEMENT_BYTES
    ? sanitizeText(value, "")
    : null;
}

function boundedProperty(value: unknown): string | number | null {
  if (typeof value === "string") return sanitizeText(value, "");
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  return null;
}

function boundedText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (diagnosticValueBytes(value) > MAX_STYLE_DIAGNOSTIC_ELEMENT_BYTES) {
    return `<text:length=${value.length}>`;
  }
  return sanitizeText(value, "");
}

function normalizeTextList(
  values: readonly unknown[] | undefined,
  fallback: readonly unknown[],
  maximumElements = MAX_STYLE_DIAGNOSTIC_ELEMENTS,
): { readonly values: string[]; readonly truncated: boolean } {
  const input = values ?? fallback;
  const result: string[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  let truncated = false;
  for (const value of input) {
    if (result.length >= maximumElements) {
      truncated = true;
      break;
    }
    const valueBytes = diagnosticValueBytes(value);
    if (valueBytes > MAX_STYLE_DIAGNOSTIC_ELEMENT_BYTES) {
      const normalized = normalizeDiagnosticValue(value);
      if (normalized !== null && !seen.has(normalized)) {
        seen.add(normalized);
        result.push(normalized);
      }
      truncated = true;
      break;
    }
    if (bytes + valueBytes > MAX_STYLE_DIAGNOSTIC_LIST_BYTES) {
      truncated = true;
      break;
    }
    bytes += valueBytes;
    const normalized = normalizeDiagnosticValue(value);
    if (normalized !== null && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return { values: result, truncated };
}

function diagnosticValueBytes(value: unknown): number {
  if (typeof value !== "string") return 0;
  return TEXT_ENCODER.encode(value).byteLength;
}

function normalizeDiagnosticValue(value: unknown): string | null {
  if (typeof value === "string") {
    if (diagnosticValueBytes(value) > MAX_STYLE_DIAGNOSTIC_ELEMENT_BYTES) {
      return `<text:length=${value.length}>`;
    }
    return sanitizeText(value, "");
  }
  if (value === null) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : `<number>`;
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `<array:${value.length}>`;
  if (value !== undefined && typeof value === "object") return "<object>";
  if (value !== undefined) return `<${typeof value}>`;
  return null;
}

function firstString(...values: readonly unknown[]): unknown {
  return values.find((value) => typeof value === "string");
}

function sanitizeText(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const sanitized = replaceTerminalControls(value);
  const normalized = replaceTerminalControls(value.normalize("NFKC")).replace(/�/gu, "");
  if (
    SECRET_TOKEN_PATTERN.test(sanitized) ||
    (normalized !== value && SECRET_TOKEN_PATTERN.test(normalized))
  ) {
    return "<redacted>";
  }
  if (sanitized.length <= MAX_DIAGNOSTIC_TEXT) return sanitized;
  return `<text:length=${value.length}>`;
}

function replaceTerminalControls(value: string): string {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    output +=
      codeUnit <= 0x1f ||
      (codeUnit >= 0x7f && codeUnit <= 0x9f) ||
      codeUnit === 0x061c ||
      codeUnit === 0x200e ||
      codeUnit === 0x200f ||
      (codeUnit >= 0x202a && codeUnit <= 0x202e) ||
      (codeUnit >= 0x2066 && codeUnit <= 0x2069)
        ? "\uFFFD"
        : value.charAt(index);
  }
  return output;
}

function contribution(value: unknown): "winner" | "overridden" | null {
  return value === "winner" || value === "overridden" ? value : null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isContractError(value: unknown): value is ContractError {
  return (
    isRecord(value) &&
    typeof value.code === "string" &&
    isContractErrorCode(value.code) &&
    typeof value.class === "string" &&
    typeof value.operation === "string" &&
    Array.isArray(value.expected) &&
    Array.isArray(value.received) &&
    typeof value.remedy === "string"
  );
}

function canonicalCode(value: string, kind: StyleDiagnosticKind): ContractErrorCode {
  const sanitized = sanitizeText(value, "SYTUI_STYLE_INVALID_VALUE");
  const alias = STYLE_CODE_ALIASES.get(sanitized);
  if (alias !== undefined) return alias;
  if (isContractErrorCode(sanitized)) return sanitized;
  if (kind === "limit") return "SYTUI_STYLE_LIMIT_EXCEEDED";
  if (kind === "unsupported") return "SYTUI_STYLE_UNSUPPORTED_CAPABILITY";
  if (kind === "source") return "SYTUI_STYLE_SOURCE_SCAN_LIMIT_EXCEEDED";
  if (kind === "variant") return "SYTUI_STYLE_INVALID_VARIANT";
  if (kind === "theme") return "SYTUI_THEME_UNRESOLVED";
  if (kind === "dynamic") return "SYTUI_STYLE_UNSUPPORTED_FUNCTION";
  return "SYTUI_STYLE_INVALID_VALUE";
}

function styleCodeForContractError(error: ContractError): ContractErrorCode {
  const expected = boundedClassificationText(error.expected);
  const received = boundedClassificationText(error.received);
  if (error.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED") return "SYTUI_STYLE_LIMIT_EXCEEDED";
  if (error.code === "SYTUI_REQUIRED_FEATURE_UNAVAILABLE") {
    return "SYTUI_STYLE_UNSUPPORTED_CAPABILITY";
  }
  if (error.code === "SYTUI_BOUNDARY_CYCLE") return "SYTUI_STYLE_CYCLE";
  if (error.code === "SYTUI_BOUNDARY_MALFORMED_VALUE") {
    if (expected.includes("recognized sytui utility")) return "SYTUI_STYLE_UNKNOWN_UTILITY";
    if (expected.includes("theme") || expected.includes("token") || received.includes("theme:")) {
      return "SYTUI_THEME_UNRESOLVED";
    }
    if (expected.includes("variant")) return "SYTUI_STYLE_INVALID_VARIANT";
    return "SYTUI_STYLE_INVALID_VALUE";
  }
  if (error.code === "SYTUI_BOUNDARY_UNSAFE_NUMBER") return "SYTUI_STYLE_INVALID_VALUE";
  return canonicalCode(error.code, diagnosticKind(error.code));
}

function boundedClassificationText(values: readonly unknown[]): string {
  const result: string[] = [];
  for (let index = 0; index < values.length && index < MAX_STYLE_DIAGNOSTIC_ELEMENTS; index += 1) {
    const value = values[index];
    if (typeof value === "string") result.push(value);
  }
  return result.join(" ").toLowerCase();
}

function isDiagnosticKind(value: unknown): value is StyleDiagnosticKind {
  return (
    value === "syntax" ||
    value === "variant" ||
    value === "value" ||
    value === "theme" ||
    value === "extension" ||
    value === "unsupported" ||
    value === "dynamic" ||
    value === "limit" ||
    value === "source"
  );
}

function diagnosticKind(code: string): StyleDiagnosticKind {
  if (code.includes("LIMIT") || code.includes("TOO_MANY") || code.includes("TOO_LONG")) {
    return "limit";
  }
  if (code.includes("VARIANT") || code.includes("EMPTY_VARIANT")) return "variant";
  if (code.includes("THEME")) return "theme";
  if (code.includes("EXTENSION")) return "extension";
  if (code.includes("FUNCTION") || code.includes("VARIABLE") || code.includes("DYNAMIC")) {
    return "dynamic";
  }
  if (code.includes("CONTEXT_ONLY")) return "unsupported";
  if (code.includes("UNSUPPORTED") || code.includes("UNAVAILABLE")) return "unsupported";
  if (code.includes("SOURCE")) return "source";
  if (
    code.includes("TOKENIZER") ||
    code.includes("EMPTY_UTILITY") ||
    code.includes("DANGLING_ESCAPE") ||
    code.includes("DELIMITER") ||
    code.includes("CONTROL_CHARACTER") ||
    code.includes("NON_ASCII") ||
    code.includes("INVALID_CHARACTER") ||
    code.includes("IMPORTANT_MARKER") ||
    code.includes("MULTIPLE_TOKENS") ||
    code.includes("NESTING")
  ) {
    return "syntax";
  }
  return "value";
}

function codeForKind(kind: string): string {
  switch (kind) {
    case "FileTooLarge":
      return "SYTUI_STYLE_SOURCE_FILE_TOO_LARGE";
    case "InvalidUtf8":
      return "SYTUI_STYLE_SOURCE_INVALID_UTF8";
    case "TooManyCandidates":
      return "SYTUI_STYLE_SOURCE_TOO_MANY_CANDIDATES";
    case "TokenTooLong":
      return "SYTUI_STYLE_SOURCE_TOKEN_TOO_LONG";
    case "IncompleteString":
      return "SYTUI_STYLE_SOURCE_INCOMPLETE_STRING";
    case "ConstructedFragment":
      return "SYTUI_STYLE_SOURCE_CONSTRUCTED_FRAGMENT";
    case "EmptyGlob":
      return "SYTUI_STYLE_SOURCE_EMPTY_GLOB";
    case "InvalidRoot":
      return "SYTUI_STYLE_SOURCE_INVALID_ROOT";
    case "ScanLimitExceeded":
      return "SYTUI_STYLE_SOURCE_SCAN_LIMIT_EXCEEDED";
    case "Cycle":
      return "SYTUI_THEME_CYCLE";
    case "Unresolved":
      return "SYTUI_THEME_UNRESOLVED";
    case "DepthExceeded":
      return "SYTUI_THEME_DEPTH_EXCEEDED";
    case "SchemaMismatch":
      return "SYTUI_THEME_SCHEMA_MISMATCH";
    case "UnknownProperty":
      return "SYTUI_STYLE_UNKNOWN_PROPERTY";
    default:
      return `SYTUI_STYLE_${kind.replace(/([a-z])([A-Z])/gu, "$1_$2").toUpperCase()}`;
  }
}

function defaultExpected(kind: StyleDiagnosticKind): readonly string[] {
  switch (kind) {
    case "syntax":
      return ["a valid style utility source"];
    case "variant":
      return ["a supported style variant"];
    case "theme":
      return ["a resolvable theme token"];
    case "extension":
      return ["an extension within the supported API range"];
    case "unsupported":
      return ["a supported style capability"];
    case "dynamic":
      return ["a supported dynamic style value"];
    case "limit":
      return ["a style input within its resource limit"];
    case "source":
      return ["a statically discoverable style source"];
    case "value":
      return ["a valid style value"];
  }
}

function defaultRemedy(kind: StyleDiagnosticKind): string {
  switch (kind) {
    case "limit":
      return "reduce the style input or configured limit and retry";
    case "unsupported":
      return "remove the unsupported style feature or select a supported profile";
    case "source":
      return "use a complete static style source and retry";
    case "syntax":
    case "variant":
    case "value":
    case "theme":
    case "extension":
    case "dynamic":
      return "repair the style input and retry";
  }
}

function defaultMessage(kind: StyleDiagnosticKind, code: string): string {
  return `${kind} style compilation failed (${code})`;
}
