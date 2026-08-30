import { contractErrorContext, contractFailure, type ContractResult } from "@sytui/spec";
import { CONTRACT_ID, CONTRACT_REVISION } from "./declarative-limits.ts";

const MAX_FIELD_PATH_SEGMENT_LENGTH = 128;
const SENSITIVE_FIELD_KEY_PATTERN =
  /(?:access[-_ ]?key|api[-_ ]?key|authorization|credential|password|private[-_ ]?key|secret|session|token)/iu;

/** Build a bounded JSON Pointer without copying untrusted field values. */
export function fieldPath(...segments: readonly (string | number)[]): string {
  if (segments.length === 0) return "/";
  return `/${segments.map((segment) => encodeFieldPathSegment(segment)).join("/")}`;
}

/** Build a pointer for an untrusted object key without exposing sensitive key text. */
export function unexpectedKeyPath(path: string, key: string): string {
  const segment = encodeFieldPathSegment(key, true);
  return path === "" ? `/${segment}` : `${path}/${segment}`;
}

function encodeFieldPathSegment(segment: string | number, redactSensitive = false): string {
  const value = String(segment);
  if (
    value.length > MAX_FIELD_PATH_SEGMENT_LENGTH ||
    hasControlCharacter(value) ||
    (redactSensitive && SENSITIVE_FIELD_KEY_PATTERN.test(value))
  ) {
    return `<key:length=${value.length}>`;
  }
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return true;
  }
  return false;
}

export function failure(
  code:
    | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
    | "SYTUI_CONTRACT_REVISION_UNSUPPORTED"
    | "SYTUI_EXTENSION_API_RANGE_INVALID"
    | "SYTUI_EXTENSION_API_RANGE_MISSING"
    | "SYTUI_EXTENSION_API_UNSUPPORTED"
    | "SYTUI_EXTENSION_CAPABILITY_DENIED"
    | "SYTUI_EXTENSION_TERMINAL_AUTHORITY_DENIED"
    | "SYTUI_HASH_MISMATCH"
    | "SYTUI_MANIFEST_MALFORMED"
    | "SYTUI_PROFILE_UNSUPPORTED"
    | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
  errorClass: "contract-mismatch" | "invalid-input" | "resource-limit" | "unavailable-capability",
  expected: string,
  received: string,
  remedy: string,
  retryability: "after-correction" | "never" = "after-correction",
  path?: string,
): ContractResult<never> {
  return contractFailure({
    code,
    class: errorClass,
    operation: "manifest.verify",
    expected: [expected],
    received: [path === undefined ? received : `<invalid-at:${path}>`],
    remedy,
    retryability,
    terminalOutcome: errorClass === "unavailable-capability" ? "unavailable" : "rejected",
    context: contractErrorContext({ contractId: CONTRACT_ID, contractRevision: CONTRACT_REVISION }),
  });
}

export function malformed(
  expected: string,
  received: string,
  path?: string,
): ContractResult<never> {
  return failure(
    "SYTUI_MANIFEST_MALFORMED",
    "invalid-input",
    expected,
    received,
    "send one closed, schema-valid declarative package with bounded values",
    "after-correction",
    path,
  );
}
