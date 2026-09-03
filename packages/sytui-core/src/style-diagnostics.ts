import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  type ContractError,
  type ContractErrorCode,
  type ContractErrorContext,
  type ContractResult,
} from "@sytui/spec";

import { StyleInputError } from "./style-validation.ts";

/** Keep diagnostics useful without allowing source metadata to become a log sink. */
export const MAX_STYLE_DIAGNOSTICS = 256;
export const MAX_STYLE_DIAGNOSTIC_SUGGESTIONS = 3;
export const MAX_STYLE_DIAGNOSTIC_PROVENANCE = 16;
export const MAX_STYLE_DIAGNOSTIC_SPAN = 8 * 1024 * 1024;

const MAX_DIAGNOSTIC_TEXT = 512;
const MAX_DIAGNOSTIC_PATH = 512;
const SECRET_TOKEN_PATTERN =
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{4,}|\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|passwd|password|secret)\b\s*[:=]\s*[^\s,;]+|-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu;
const CONTRACT_ERROR_CODES: ReadonlySet<string> = new Set([
  "SYTUI_ADAPTER_REVISION_UNSUPPORTED",
  "SYTUI_AXIS_LIMIT_EXCEEDED",
  "SYTUI_BASE_REVISION_MISMATCH",
  "SYTUI_BOUNDARY_CYCLE",
  "SYTUI_BOUNDARY_DUPLICATE_KEY",
  "SYTUI_BOUNDARY_INVALID_UNICODE",
  "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
  "SYTUI_BOUNDARY_MALFORMED_JSON",
  "SYTUI_BOUNDARY_MALFORMED_VALUE",
  "SYTUI_BOUNDARY_UNSAFE_NUMBER",
  "SYTUI_CROSS_REFERENCE_INVALID",
  "SYTUI_CONTRACT_REVISION_UNSUPPORTED",
  "SYTUI_EXTENSION_API_RANGE_INVALID",
  "SYTUI_EXTENSION_API_RANGE_MISSING",
  "SYTUI_EXTENSION_API_UNSUPPORTED",
  "SYTUI_EXTENSION_CAPABILITY_DENIED",
  "SYTUI_EXTENSION_TERMINAL_AUTHORITY_DENIED",
  "SYTUI_FEATURE_REVISION_UNSUPPORTED",
  "SYTUI_GRAPH_CYCLE",
  "SYTUI_HASH_MISMATCH",
  "SYTUI_ID_OUT_OF_RANGE",
  "SYTUI_MANIFEST_MALFORMED",
  "SYTUI_NEGOTIATION_MALFORMED",
  "SYTUI_PACKAGE_VERSION_UNSUPPORTED",
  "SYTUI_PROFILE_UNSUPPORTED",
  "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
  "SYTUI_REVISION_MALFORMED",
  "SYTUI_SCHEMA_VALIDATION_FAILED",
  "SYTUI_STALE_GENERATION",
  "SYTUI_UNKNOWN_CRITICAL_FEATURE",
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

/** Optional identity fields retained by the canonical error context. */
export type StyleDiagnosticContextInput = Partial<Omit<ContractErrorContext, "cause">>;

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
  readonly code: string;
  readonly message: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly source: StyleDiagnosticSource;
  readonly suggestions: readonly string[];
  readonly error: ContractError;
}

export interface StyleDiagnosticsSnapshot {
  readonly diagnostics: readonly StyleCompileDiagnostic[];
  readonly truncated: boolean;
}

/** Normalize one build or runtime diagnostic without changing its stable code. */
export function normalizeStyleDiagnostic(input: StyleDiagnosticInput): StyleCompileDiagnostic {
  const rawKind = typeof input.kind === "string" ? input.kind : undefined;
  const rawCode =
    typeof input.code === "string"
      ? input.code
      : rawKind === undefined
        ? "SYTUI_SCHEMA_VALIDATION_FAILED"
        : codeForKind(rawKind);
  const source = normalizeSource({
    ...input.source,
    file: input.file ?? input.source?.file,
    span: input.span ?? input.source?.span,
    token: input.token ?? input.source?.token,
    property: input.property ?? input.source?.property,
    provenance: input.provenance ?? input.source?.provenance,
  });
  const phase = input.phase === "build" || input.phase === "runtime" ? input.phase : "runtime";
  const kind = isDiagnosticKind(rawKind) ? rawKind : diagnosticKind(rawCode);
  const code = sanitizeText(rawCode, "SYTUI_SCHEMA_VALIDATION_FAILED");
  const message = sanitizeText(
    firstString(input.message, input.detail),
    defaultMessage(kind, code),
  );
  const expected = normalizeTextList(input.expected, defaultExpected(kind));
  const received = normalizeTextList(
    input.received,
    input.offending === undefined ? [] : [input.offending],
  );
  const remedy = sanitizeText(input.remedy, defaultRemedy(kind));
  const suggestions = normalizeTextList(input.suggestions, []).slice(
    0,
    MAX_STYLE_DIAGNOSTIC_SUGGESTIONS,
  );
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
    source,
    suggestions: Object.freeze(suggestions),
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
    truncated: candidates.length > diagnostics.length,
  });
}

/** Convert the existing TypeScript style failure into the shared model. */
export function diagnoseStyleFailure(
  cause: unknown,
  phase: StyleDiagnosticPhase = "runtime",
  source?: StyleDiagnosticSourceInput,
): StyleCompileDiagnostic {
  if (cause instanceof StyleInputError) {
    return normalizeStyleDiagnostic({
      phase,
      code: cause.code,
      kind: diagnosticKind(cause.code),
      message: cause.message,
      expected: [cause.expected],
      received: [cause.received],
      remedy: cause.remedy,
      source,
    });
  }
  if (isContractError(cause)) {
    const diagnostic = normalizeStyleDiagnostic({
      phase,
      code: cause.code,
      message: undefined,
      expected: cause.expected,
      received: cause.received,
      remedy: cause.remedy,
      source,
    });
    return Object.freeze({ ...diagnostic, error: cause });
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

function contractErrorFor(input: {
  readonly code: string;
  readonly kind: StyleDiagnosticKind;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly context?: StyleDiagnosticContextInput;
}): ContractError {
  const code = isContractErrorCode(input.code) ? input.code : "SYTUI_SCHEMA_VALIDATION_FAILED";
  const result = contractFailure({
    code,
    class:
      input.kind === "limit"
        ? "resource-limit"
        : input.kind === "unsupported"
          ? "unavailable-capability"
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

function normalizeSource(input: StyleDiagnosticSourceInput | undefined): StyleDiagnosticSource {
  const provenanceValues = Array.isArray(input?.provenance)
    ? input.provenance
    : input?.provenance === undefined
      ? []
      : [input.provenance];
  const provenance = provenanceValues
    .slice(0, MAX_STYLE_DIAGNOSTIC_PROVENANCE)
    .map(normalizeProvenance);
  return Object.freeze({
    file: boundedPath(input?.file),
    span: normalizeSpan(input?.span),
    token: boundedText(input?.token),
    property: boundedProperty(input?.property),
    provenance: Object.freeze(provenance),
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
  };
}

function contextValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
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
  return typeof value === "string" && value.length <= MAX_DIAGNOSTIC_PATH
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
  return sanitizeText(value, "");
}

function normalizeTextList(values: readonly unknown[] | undefined, fallback: readonly unknown[]) {
  const input = values ?? fallback;
  const result: string[] = [];
  for (const value of input) {
    const normalized = normalizeDiagnosticValue(value);
    if (normalized !== null && !result.includes(normalized)) result.push(normalized);
  }
  return result;
}

function normalizeDiagnosticValue(value: unknown): string | null {
  if (typeof value === "string") return sanitizeText(value, "");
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

function isContractErrorCode(value: string): value is ContractErrorCode {
  return CONTRACT_ERROR_CODES.has(value);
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
  if (code.includes("UNSUPPORTED") || code.includes("UNAVAILABLE")) return "unsupported";
  if (code.includes("SOURCE")) return "source";
  if (code.includes("TOKENIZER")) return "syntax";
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
