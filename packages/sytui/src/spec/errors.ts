import { types } from "node:util";

export type ContractErrorCode =
  | "SYTUI_STYLE_SOURCE_FILE_TOO_LARGE"
  | "SYTUI_STYLE_SOURCE_INVALID_UTF8"
  | "SYTUI_STYLE_SOURCE_TOO_MANY_CANDIDATES"
  | "SYTUI_STYLE_SOURCE_TOKEN_TOO_LONG"
  | "SYTUI_STYLE_SOURCE_INCOMPLETE_STRING"
  | "SYTUI_STYLE_SOURCE_CONSTRUCTED_FRAGMENT"
  | "SYTUI_STYLE_SOURCE_EMPTY_GLOB"
  | "SYTUI_STYLE_SOURCE_INVALID_ROOT"
  | "SYTUI_STYLE_SOURCE_SCAN_LIMIT_EXCEEDED"
  | "SYTUI_STYLE_SOURCE_TOO_LONG"
  | "SYTUI_STYLE_TOO_MANY_TOKENS"
  | "SYTUI_STYLE_TOKEN_TOO_LONG"
  | "SYTUI_STYLE_TOO_MANY_VARIANTS"
  | "SYTUI_STYLE_EMPTY_VARIANT"
  | "SYTUI_STYLE_EMPTY_UTILITY"
  | "SYTUI_STYLE_DANGLING_ESCAPE"
  | "SYTUI_STYLE_UNMATCHED_CLOSING_DELIMITER"
  | "SYTUI_STYLE_UNCLOSED_DELIMITER"
  | "SYTUI_STYLE_NESTING_TOO_DEEP"
  | "SYTUI_STYLE_EMPTY_ARBITRARY_VALUE"
  | "SYTUI_STYLE_CONTROL_CHARACTER"
  | "SYTUI_STYLE_NON_ASCII_IDENTIFIER"
  | "SYTUI_STYLE_INVALID_CHARACTER"
  | "SYTUI_STYLE_IMPORTANT_MARKER_UNSUPPORTED"
  | "SYTUI_STYLE_MULTIPLE_TOKENS"
  | "SYTUI_STYLE_INTERNER_FULL"
  | "SYTUI_STYLE_UNKNOWN_UTILITY"
  | "SYTUI_STYLE_UNKNOWN_PROPERTY"
  | "SYTUI_STYLE_UNSUPPORTED_PROPERTY"
  | "SYTUI_STYLE_CONTEXT_ONLY_PROPERTY"
  | "SYTUI_STYLE_INVALID_VALUE"
  | "SYTUI_STYLE_AMBIGUOUS_VALUE"
  | "SYTUI_STYLE_UNSUPPORTED_FUNCTION"
  | "SYTUI_STYLE_INVALID_VARIABLE"
  | "SYTUI_STYLE_INVALID_VARIANT"
  | "SYTUI_STYLE_LIMIT_EXCEEDED"
  | "SYTUI_STYLE_TOKENIZER"
  | "SYTUI_STYLE_UNSUPPORTED_SYNTAX"
  | "SYTUI_STYLE_UNSUPPORTED_CAPABILITY"
  | "SYTUI_STYLE_CYCLE"
  | "SYTUI_STYLE_BUNDLE_WATCH_FAILED"
  | "SYTUI_STYLE_BUNDLE_LOAD_FAILED"
  | "SYTUI_STYLE_BUNDLE_DECODE_FAILED"
  | "SYTUI_STYLE_BUNDLE_PUBLISH_FAILED"
  | "SYTUI_STYLE_BUNDLE_INVALIDATE_FAILED"
  | "SYTUI_THEME_CYCLE"
  | "SYTUI_THEME_UNRESOLVED"
  | "SYTUI_THEME_DEPTH_EXCEEDED"
  | "SYTUI_THEME_SCHEMA_MISMATCH"
  | "SYTUI_THEME_UNKNOWN_PROPERTY"
  | "SYTUI_ADAPTER_REVISION_UNSUPPORTED"
  | "SYTUI_AXIS_LIMIT_EXCEEDED"
  | "SYTUI_BASE_REVISION_MISMATCH"
  | "SYTUI_BOUNDARY_CYCLE"
  | "SYTUI_BOUNDARY_DUPLICATE_KEY"
  | "SYTUI_BOUNDARY_INVALID_UNICODE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_JSON"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER"
  | "SYTUI_CROSS_REFERENCE_INVALID"
  | "SYTUI_CONTRACT_REVISION_UNSUPPORTED"
  | "SYTUI_EXTENSION_API_RANGE_INVALID"
  | "SYTUI_EXTENSION_API_RANGE_MISSING"
  | "SYTUI_EXTENSION_API_UNSUPPORTED"
  | "SYTUI_EXTENSION_CAPABILITY_DENIED"
  | "SYTUI_EXTENSION_TERMINAL_AUTHORITY_DENIED"
  | "SYTUI_FEATURE_REVISION_UNSUPPORTED"
  | "SYTUI_GRAPH_CYCLE"
  | "SYTUI_HASH_MISMATCH"
  | "SYTUI_ID_OUT_OF_RANGE"
  | "SYTUI_MANIFEST_MALFORMED"
  | "SYTUI_NEGOTIATION_MALFORMED"
  | "SYTUI_PACKAGE_VERSION_UNSUPPORTED"
  | "SYTUI_PROFILE_UNSUPPORTED"
  | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE"
  | "SYTUI_REVISION_MALFORMED"
  | "SYTUI_SCHEMA_VALIDATION_FAILED"
  | "SYTUI_STALE_GENERATION"
  | "SYTUI_UNKNOWN_CRITICAL_FEATURE";

const CONTRACT_ERROR_CODES: ReadonlySet<string> = new Set([
  "SYTUI_STYLE_SOURCE_FILE_TOO_LARGE",
  "SYTUI_STYLE_SOURCE_INVALID_UTF8",
  "SYTUI_STYLE_SOURCE_TOO_MANY_CANDIDATES",
  "SYTUI_STYLE_SOURCE_TOKEN_TOO_LONG",
  "SYTUI_STYLE_SOURCE_INCOMPLETE_STRING",
  "SYTUI_STYLE_SOURCE_CONSTRUCTED_FRAGMENT",
  "SYTUI_STYLE_SOURCE_EMPTY_GLOB",
  "SYTUI_STYLE_SOURCE_INVALID_ROOT",
  "SYTUI_STYLE_SOURCE_SCAN_LIMIT_EXCEEDED",
  "SYTUI_STYLE_SOURCE_TOO_LONG",
  "SYTUI_STYLE_TOO_MANY_TOKENS",
  "SYTUI_STYLE_TOKEN_TOO_LONG",
  "SYTUI_STYLE_TOO_MANY_VARIANTS",
  "SYTUI_STYLE_EMPTY_VARIANT",
  "SYTUI_STYLE_EMPTY_UTILITY",
  "SYTUI_STYLE_DANGLING_ESCAPE",
  "SYTUI_STYLE_UNMATCHED_CLOSING_DELIMITER",
  "SYTUI_STYLE_UNCLOSED_DELIMITER",
  "SYTUI_STYLE_NESTING_TOO_DEEP",
  "SYTUI_STYLE_EMPTY_ARBITRARY_VALUE",
  "SYTUI_STYLE_CONTROL_CHARACTER",
  "SYTUI_STYLE_NON_ASCII_IDENTIFIER",
  "SYTUI_STYLE_INVALID_CHARACTER",
  "SYTUI_STYLE_IMPORTANT_MARKER_UNSUPPORTED",
  "SYTUI_STYLE_MULTIPLE_TOKENS",
  "SYTUI_STYLE_INTERNER_FULL",
  "SYTUI_STYLE_UNKNOWN_UTILITY",
  "SYTUI_STYLE_UNKNOWN_PROPERTY",
  "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
  "SYTUI_STYLE_CONTEXT_ONLY_PROPERTY",
  "SYTUI_STYLE_INVALID_VALUE",
  "SYTUI_STYLE_AMBIGUOUS_VALUE",
  "SYTUI_STYLE_UNSUPPORTED_FUNCTION",
  "SYTUI_STYLE_INVALID_VARIABLE",
  "SYTUI_STYLE_INVALID_VARIANT",
  "SYTUI_STYLE_LIMIT_EXCEEDED",
  "SYTUI_STYLE_TOKENIZER",
  "SYTUI_STYLE_UNSUPPORTED_SYNTAX",
  "SYTUI_STYLE_UNSUPPORTED_CAPABILITY",
  "SYTUI_STYLE_CYCLE",
  "SYTUI_STYLE_BUNDLE_WATCH_FAILED",
  "SYTUI_STYLE_BUNDLE_LOAD_FAILED",
  "SYTUI_STYLE_BUNDLE_DECODE_FAILED",
  "SYTUI_STYLE_BUNDLE_PUBLISH_FAILED",
  "SYTUI_STYLE_BUNDLE_INVALIDATE_FAILED",
  "SYTUI_THEME_CYCLE",
  "SYTUI_THEME_UNRESOLVED",
  "SYTUI_THEME_DEPTH_EXCEEDED",
  "SYTUI_THEME_SCHEMA_MISMATCH",
  "SYTUI_THEME_UNKNOWN_PROPERTY",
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

export function isContractErrorCode(value: unknown): value is ContractErrorCode {
  return typeof value === "string" && CONTRACT_ERROR_CODES.has(value);
}

export type ContractErrorClass =
  | "contract-mismatch"
  | "invalid-input"
  | "resource-limit"
  | "stale-generation"
  | "unavailable-capability";

export type ContractOperation =
  | "boundary.parse"
  | "compatibility.negotiate"
  | "manifest.verify"
  | "revision.parse"
  | "scene.admit"
  | "schema.validate"
  | "value.canonicalize";

export interface ContractError {
  readonly code: ContractErrorCode;
  readonly class: ContractErrorClass;
  readonly operation: ContractOperation;
  readonly severity: "error";
  readonly retryability: "after-correction" | "never";
  readonly terminalOutcome: "rejected" | "unavailable";
  readonly contractId: string | null;
  readonly contractRevision: string | null;
  readonly instanceId: string | null;
  readonly generation: string | null;
  readonly correlationId: string | null;
  readonly traceId: string | null;
  readonly cause: ContractCauseMetadata | null;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

export interface ContractCauseMetadata {
  readonly kind: "error" | "unknown";
  readonly name: "Error" | "unknown";
  readonly messageLength: number | null;
  readonly redacted: true;
}

export interface ContractErrorContext {
  readonly contractId: string | null;
  readonly contractRevision: string | null;
  readonly instanceId: string | null;
  readonly generation: string | null;
  readonly correlationId: string | null;
  readonly traceId: string | null;
  readonly cause: ContractCauseMetadata | null;
}

export type ContractResult<Value> =
  | Readonly<{ ok: true; value: Value }>
  | Readonly<{ ok: false; error: ContractError }>;

interface FailureInput {
  readonly code: ContractErrorCode;
  readonly class: ContractErrorClass;
  readonly operation: ContractOperation;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly context: ContractErrorContext;
  readonly retryability?: "after-correction" | "never";
  readonly terminalOutcome?: "rejected" | "unavailable";
}

export function contractFailure(input: FailureInput): ContractResult<never> {
  const context = freezeContractContext(input.context);
  return Object.freeze({
    ok: false,
    error: Object.freeze({
      code: input.code,
      class: input.class,
      operation: input.operation,
      severity: "error",
      retryability: input.retryability ?? "after-correction",
      terminalOutcome: input.terminalOutcome ?? "rejected",
      contractId: context.contractId,
      contractRevision: context.contractRevision,
      instanceId: context.instanceId,
      generation: context.generation,
      correlationId: context.correlationId,
      traceId: context.traceId,
      cause: context.cause,
      expected: Object.freeze(input.expected.map(redactContractText)),
      received: Object.freeze(input.received.map(redactContractText)),
      remedy: redactContractText(input.remedy),
    }),
  });
}

export function contractErrorContext(
  input: Partial<Omit<ContractErrorContext, "cause">> &
    Readonly<{ readonly cause?: ContractCauseMetadata | null }> = {},
): ContractErrorContext {
  return freezeContractContext({
    contractId: input.contractId ?? null,
    contractRevision: input.contractRevision ?? null,
    instanceId: input.instanceId ?? null,
    generation: input.generation ?? null,
    correlationId: input.correlationId ?? null,
    traceId: input.traceId ?? null,
    cause: input.cause ?? null,
  });
}

export function redactedCauseMetadata(cause: unknown): ContractCauseMetadata {
  if (!types.isNativeError(cause)) {
    return Object.freeze({ kind: "unknown", name: "unknown", messageLength: null, redacted: true });
  }
  const descriptor = Object.getOwnPropertyDescriptor(cause, "message");
  const messageLength =
    descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "string"
      ? descriptor.value.length
      : null;
  return Object.freeze({ kind: "error", name: "Error", messageLength, redacted: true });
}

export function contractSuccess<Value>(value: Value): ContractResult<Value> {
  return Object.freeze({ ok: true, value });
}

export function safeContractValue(value: unknown): string {
  if (typeof value === "string") {
    const redacted = redactContractText(value);
    if (redacted !== value) return redacted;
    return /^[A-Za-z0-9@._:+/-]{1,128}$/.test(value) ? value : `<string:${value.length}>`;
  }
  if (value === null) return "null";
  if (Array.isArray(value)) return `<array:${value.length}>`;
  return `<${typeof value}>`;
}

const MAX_CONTRACT_DIAGNOSTIC_LENGTH = 512;
const SECRET_TOKEN_PATTERN =
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{4,}|\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|passwd|password|secret)\b\s*[:=]\s*[^\s,;]+|-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu;

function redactContractText(value: string): string {
  const sanitized = replaceTerminalControls(value);
  const normalized = normalizeSecretCandidate(value);
  if (
    SECRET_TOKEN_PATTERN.test(sanitized) ||
    (normalized !== value && SECRET_TOKEN_PATTERN.test(normalized))
  )
    return "<redacted>";
  if (sanitized.length <= MAX_CONTRACT_DIAGNOSTIC_LENGTH) return sanitized;
  return `<text:length=${value.length}>`;
}

function normalizeSecretCandidate(value: string): string {
  return replaceTerminalControls(value.normalize("NFKC")).replace(/�/gu, "");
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

function freezeContractContext(input: ContractErrorContext): ContractErrorContext {
  return Object.freeze({
    contractId: sanitizeContextValue(input.contractId),
    contractRevision: sanitizeContextValue(input.contractRevision),
    instanceId: sanitizeContextValue(input.instanceId),
    generation: sanitizeContextValue(input.generation),
    correlationId: sanitizeContextValue(input.correlationId),
    traceId: sanitizeContextValue(input.traceId),
    cause:
      input.cause === null
        ? null
        : Object.freeze({
            kind: input.cause.kind === "error" ? "error" : "unknown",
            name: input.cause.name === "Error" ? "Error" : "unknown",
            messageLength:
              typeof input.cause.messageLength === "number" &&
              Number.isSafeInteger(input.cause.messageLength) &&
              input.cause.messageLength >= 0
                ? input.cause.messageLength
                : null,
            redacted: true,
          }),
  });
}

function sanitizeContextValue(value: string | null): string | null {
  return value === null ? null : redactContractText(value);
}
