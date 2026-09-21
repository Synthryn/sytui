import type { SytuiInteractionDispatchResult } from "./index.ts";
import { SytuiAppError } from "./errors.ts";
import {
  adaptBoundedArray,
  MAX_PUBLIC_ERROR_ITEMS,
  isAllowed,
  readArray,
  readRecord,
  requiredField,
} from "./receipt-boundary-validation.ts";

const PUBLIC_ERROR_CODE_FALLBACK = "SYTUI_APP_FAILURE";
const PUBLIC_ERROR_TEXT_FALLBACK = "unknown interaction diagnostic";
const PUBLIC_ERROR_REMEDY_FALLBACK = "review the interaction error and try again";
const INTERACTION_ERROR_CODES = [
  "interaction-command-conflict",
  "interaction-command-invalid",
  "interaction-command-missing",
  "interaction-event-failed",
  "interaction-focus-invalid",
  "interaction-hit-test-invalid",
  "interaction-limit-exceeded",
  "interaction-modal-invalid",
  "interaction-pointer-invalid",
  "interaction-target-invalid",
] as const;

type PublicInteractionError = Extract<
  SytuiInteractionDispatchResult,
  { readonly ok: false }
>["error"];

export function adaptInteractionError(value: unknown): PublicInteractionError {
  const error = readRecord(value, "interaction error");
  return Object.freeze({
    code: canonicalErrorCode(requiredField(error, "code")),
    operation: canonicalErrorText(
      requiredField(error, "operation"),
      PUBLIC_ERROR_TEXT_FALLBACK,
      "interaction operation",
    ),
    expected: adaptErrorTextArray(requiredField(error, "expected"), "interaction expectations"),
    received: adaptErrorTextArray(requiredField(error, "received"), "interaction values"),
    remedy: canonicalErrorRemedy(requiredField(error, "remedy")),
    severity: "error",
    redacted: true,
  });
}

export function adaptErrorTextArray(value: unknown, label: string): readonly string[] {
  const array = readArray(value, label);
  if (array.length > MAX_PUBLIC_ERROR_ITEMS) throw new TypeError(`too many ${label}`);
  return adaptBoundedArray(
    array,
    (entry) => canonicalErrorText(entry, PUBLIC_ERROR_TEXT_FALLBACK, label),
    label,
    MAX_PUBLIC_ERROR_ITEMS,
  );
}

/**
 * Reuse SytuiAppError's bounded diagnostic sanitizer for nested host errors.
 * The input's redacted marker is deliberately ignored: this adapter owns the
 * marker on the returned snapshot and never treats caller data as trusted.
 */
function canonicalErrorCode(value: unknown): string {
  return isAllowed(value, INTERACTION_ERROR_CODES)
    ? value
    : new SytuiAppError({
        code: "",
        message: PUBLIC_ERROR_TEXT_FALLBACK,
        remedy: PUBLIC_ERROR_REMEDY_FALLBACK,
      }).code;
}

export function canonicalErrorText(value: unknown, fallback: string, label: string): string {
  const error = new SytuiAppError({
    code: PUBLIC_ERROR_CODE_FALLBACK,
    message: typeof value === "string" ? value : "",
    remedy: PUBLIC_ERROR_REMEDY_FALLBACK,
  });
  return error.message === "unexpected application failure" && value !== error.message
    ? fallback
    : error.message || `${label} unavailable`;
}

export function canonicalErrorRemedy(value: unknown): string {
  const error = new SytuiAppError({
    code: PUBLIC_ERROR_CODE_FALLBACK,
    message: PUBLIC_ERROR_TEXT_FALLBACK,
    remedy: typeof value === "string" ? value : "",
  });
  return error.remedy === "review the application error and try again" && value !== error.remedy
    ? PUBLIC_ERROR_REMEDY_FALLBACK
    : error.remedy || PUBLIC_ERROR_REMEDY_FALLBACK;
}
