import {
  MAX_CLIPBOARD_BYTES,
  type ClipboardErrorCode,
  type ClipboardOperationOptions,
  type ClipboardReadReceipt,
  type ClipboardRoute,
  type ClipboardWriteReceipt,
} from "./controllers/index.ts";
import { SytuiAppError as SytuiAppErrorClass, type SytuiAppError } from "./errors.ts";
import { safeErrorName } from "./runtime/text.ts";
import { isRecord } from "./runtime/guards.ts";

const MAX_PUBLIC_CLIPBOARD_TEXT_LENGTH = 65_536;
const MAX_PUBLIC_CLIPBOARD_ERROR_TEXT_LENGTH = 256;
const MAX_PUBLIC_CLIPBOARD_ERROR_ITEMS = 16;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const CLIPBOARD_ROUTE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,127}$/u;
const CLIPBOARD_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  "clipboard-unavailable",
  "clipboard-invalid-input",
  "clipboard-limit-exceeded",
  "clipboard-adapter-failed",
  "clipboard-rejected",
  "clipboard-permission-denied",
  "clipboard-cancelled",
  "clipboard-timeout",
  "clipboard-route-stale",
]);

type PublicClipboardReadMethod = (options: ClipboardOperationOptions) => unknown;
type PublicClipboardWriteMethod = (text: string, options: ClipboardOperationOptions) => unknown;

export interface ValidatedClipboardCapability {
  readonly owner: object;
  readonly readText?: PublicClipboardReadMethod;
  readonly writeText?: PublicClipboardWriteMethod;
  readonly route?: ClipboardRoute;
}

export type ValidatedClipboardResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{
      readonly ok: false;
      readonly error: { readonly code: ClipboardErrorCode; readonly remedy: string };
    }>;

const MISSING_PUBLIC_CLIPBOARD_FIELD = Symbol("missing public clipboard field");

export function isBoundedClipboardText(value: string): boolean {
  return value.length <= MAX_PUBLIC_CLIPBOARD_TEXT_LENGTH && value.isWellFormed();
}

export function validatePublicClipboardCapability(
  value: unknown,
): ValidatedClipboardCapability | null {
  if (!isRecord(value)) return null;
  try {
    const candidate = value as {
      readonly readText?: unknown;
      readonly writeText?: unknown;
      readonly route?: unknown;
    };
    const readText = candidate.readText;
    const writeText = candidate.writeText;
    if (readText !== undefined && !isPublicClipboardReadMethod(readText)) return null;
    if (writeText !== undefined && !isPublicClipboardWriteMethod(writeText)) return null;
    const routeValue = candidate.route;
    if (routeValue === undefined || routeValue === null) {
      return {
        owner: value,
        ...(readText === undefined ? {} : { readText }),
        ...(writeText === undefined ? {} : { writeText }),
      };
    }
    const route = normalizePublicClipboardRoute(routeValue);
    if (route === null) return null;
    return {
      owner: value,
      ...(readText === undefined ? {} : { readText }),
      ...(writeText === undefined ? {} : { writeText }),
      route,
    };
  } catch {
    // A throwing accessor means the clipboard adapter is not usable.
    return null;
  }
}

function isPublicClipboardReadMethod(value: unknown): value is PublicClipboardReadMethod {
  return typeof value === "function";
}

function isPublicClipboardWriteMethod(value: unknown): value is PublicClipboardWriteMethod {
  return typeof value === "function";
}

export async function invokeClipboardRead(
  capability: ValidatedClipboardCapability,
  method: PublicClipboardReadMethod,
  options: ClipboardOperationOptions,
): Promise<ValidatedClipboardResult<ClipboardReadReceipt>> {
  let result: unknown;
  try {
    result = await method.call(capability.owner, options);
  } catch (error: unknown) {
    // Capability errors can carry clipboard contents: only the bounded error name reaches the public error.
    throw clipboardInputFailure(
      "a non-throwing clipboard read capability",
      "clipboard read capability threw",
      "return a typed clipboard read result",
      error,
    );
  }
  const validated = validateClipboardResult(result, "read-text", validateClipboardReadReceipt);
  if (validated === null) throw malformedClipboardReceiptFailure("read-text");
  return validated;
}

export async function invokeClipboardWrite(
  capability: ValidatedClipboardCapability,
  method: PublicClipboardWriteMethod,
  text: string,
  options: ClipboardOperationOptions,
): Promise<ValidatedClipboardResult<ClipboardWriteReceipt>> {
  let result: unknown;
  try {
    result = await method.call(capability.owner, text, options);
  } catch (error: unknown) {
    // Capability errors can carry clipboard contents: only the bounded error name reaches the public error.
    throw clipboardInputFailure(
      "a non-throwing clipboard write capability",
      "clipboard write capability threw",
      "return a typed clipboard write result",
      error,
    );
  }
  const validated = validateClipboardResult(result, "write-text", (receipt) =>
    validateClipboardWriteReceipt(receipt, text),
  );
  if (validated === null) throw malformedClipboardReceiptFailure("write-text");
  return validated;
}

function validateClipboardResult<Value>(
  value: unknown,
  operation: "read-text" | "write-text",
  validateReceipt: (value: unknown) => Value | null,
): ValidatedClipboardResult<Value> | null {
  if (!isRecord(value)) return null;
  try {
    const ok = readPublicDataField(value, "ok");
    if (ok === true) {
      const receipt = readPublicDataField(value, "value");
      if (receipt === MISSING_PUBLIC_CLIPBOARD_FIELD) return null;
      const validatedReceipt = validateReceipt(receipt);
      return validatedReceipt === null
        ? null
        : Object.freeze({ ok: true as const, value: validatedReceipt });
    }
    if (ok !== false) return null;
    const error = readPublicDataField(value, "error");
    if (error === MISSING_PUBLIC_CLIPBOARD_FIELD) return null;
    const validatedError = validateClipboardError(error, operation);
    return validatedError === null
      ? null
      : Object.freeze({ ok: false as const, error: validatedError });
  } catch {
    // A throwing accessor means there is no readable public error.
    return null;
  }
}

function validateClipboardReadReceipt(value: unknown): ClipboardReadReceipt | null {
  if (!isRecord(value)) return null;
  const operation = readPublicDataField(value, "operation");
  const status = readPublicDataField(value, "status");
  const text = readPublicDataField(value, "text");
  const bytes = readPublicDataField(value, "bytes");
  const removedControls = readPublicDataField(value, "removedControls");
  const metrics = isSafeClipboardText(text) ? clipboardTextMetrics(text) : null;
  if (
    operation !== "read-text" ||
    status !== "accepted" ||
    !isSafeClipboardText(text) ||
    metrics === null ||
    !isBoundedClipboardCount(bytes, MAX_CLIPBOARD_BYTES) ||
    bytes !== metrics.bytes ||
    !isBoundedClipboardCount(removedControls, MAX_PUBLIC_CLIPBOARD_TEXT_LENGTH)
  ) {
    return null;
  }
  return Object.freeze({
    operation,
    status,
    text,
    bytes,
    removedControls,
  });
}

function validateClipboardWriteReceipt(value: unknown, text: string): ClipboardWriteReceipt | null {
  if (!isRecord(value)) return null;
  const operation = readPublicDataField(value, "operation");
  const status = readPublicDataField(value, "status");
  const bytes = readPublicDataField(value, "bytes");
  const removedControls = readPublicDataField(value, "removedControls");
  const metrics = clipboardTextMetrics(text);
  if (
    operation !== "write-text" ||
    status !== "accepted" ||
    !isBoundedClipboardCount(bytes, MAX_CLIPBOARD_BYTES) ||
    bytes !== metrics.bytes ||
    !isBoundedClipboardCount(removedControls, MAX_PUBLIC_CLIPBOARD_TEXT_LENGTH) ||
    removedControls !== metrics.removedControls
  ) {
    return null;
  }
  return Object.freeze({
    operation,
    status,
    bytes,
    removedControls,
  });
}

function validateClipboardError(
  value: unknown,
  operation: "read-text" | "write-text",
): { readonly code: ClipboardErrorCode; readonly remedy: string } | null {
  if (!isRecord(value)) return null;
  const code = readPublicDataField(value, "code");
  const operationName = readPublicDataField(value, "operation");
  const expected = readPublicDataField(value, "expected");
  const received = readPublicDataField(value, "received");
  const remedy = readPublicDataField(value, "remedy");
  const redacted = readPublicDataField(value, "redacted");
  if (
    !isClipboardErrorCode(code) ||
    operationName !== `clipboard.${operation}` ||
    !isSafeClipboardStringArray(expected) ||
    !isSafeClipboardStringArray(received) ||
    !isSafeClipboardBoundaryText(remedy) ||
    redacted !== true
  ) {
    return null;
  }
  return Object.freeze({ code, remedy });
}

function isClipboardErrorCode(value: unknown): value is ClipboardErrorCode {
  return typeof value === "string" && CLIPBOARD_ERROR_CODES.has(value);
}

function isSafeClipboardText(value: unknown): value is string {
  return (
    typeof value === "string" && isBoundedClipboardText(value) && !hasUnsafeClipboardControl(value)
  );
}

function isSafeClipboardBoundaryText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_PUBLIC_CLIPBOARD_ERROR_TEXT_LENGTH &&
    value.isWellFormed() &&
    !hasUnsafeClipboardControl(value)
  );
}

function isSafeClipboardStringArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_PUBLIC_CLIPBOARD_ERROR_ITEMS) return false;
  return value.every((entry) => isSafeClipboardBoundaryText(entry));
}

function isBoundedClipboardCount(value: unknown, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

function clipboardTextMetrics(text: string): Readonly<{
  readonly bytes: number;
  readonly removedControls: number;
}> {
  let bytes = 0;
  let removedControls = 0;
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) break;
    const width = codePoint > 0xffff ? 2 : 1;
    if (isUnsafeClipboardControl(codePoint)) {
      removedControls += 1;
    } else {
      bytes += utf8ByteWidth(codePoint);
    }
    index += width;
  }
  return { bytes, removedControls };
}

function utf8ByteWidth(codePoint: number): number {
  return codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
}

function hasUnsafeClipboardControl(value: string): boolean {
  for (let index = 0; index < value.length;) {
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) return true;
    if (isUnsafeClipboardControl(codePoint)) return true;
    index += codePoint > 0xffff ? 2 : 1;
  }
  return false;
}

function isUnsafeClipboardControl(codePoint: number): boolean {
  if (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d) return false;
  return codePoint <= 0x1f || codePoint === 0x7f || (codePoint >= 0x80 && codePoint <= 0x9f);
}

function readPublicDataField(record: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    return MISSING_PUBLIC_CLIPBOARD_FIELD;
  }
  return descriptor.value;
}

export function normalizePublicClipboardRoute(value: unknown): ClipboardRoute | null {
  if (!isRecord(value)) return null;
  const routeId = readPublicDataField(value, "routeId");
  const routeGeneration = readPublicDataField(value, "routeGeneration");
  if (
    typeof routeId !== "string" ||
    !CLIPBOARD_ROUTE_ID_PATTERN.test(routeId) ||
    typeof routeGeneration !== "string" ||
    !/^(?:0|[1-9][0-9]*)$/u.test(routeGeneration) ||
    routeGeneration.length > 20
  ) {
    return null;
  }
  if (BigInt(routeGeneration) > UINT64_MAX) return null;
  return Object.freeze({ routeId, routeGeneration });
}

export function malformedClipboardCapabilityFailure(thrown?: unknown): SytuiAppError {
  return clipboardInputFailure(
    "a structurally valid clipboard capability",
    "malformed clipboard capability",
    "provide callable readText/writeText methods and a valid route",
    thrown,
  );
}

function malformedClipboardReceiptFailure(operation: "read-text" | "write-text"): SytuiAppError {
  return clipboardInputFailure(
    "a validated clipboard receipt",
    `malformed clipboard ${operation} receipt`,
    "return a redacted bounded clipboard result",
  );
}

export function clipboardOperationFailure(code: string, remedy: string): never {
  throw clipboardInputFailure("an accepted clipboard operation", `clipboard:${code}`, remedy);
}

export function clipboardInputFailure(
  expected: string,
  received: string,
  remedy: string,
  thrown?: unknown,
): SytuiAppError {
  const detail = thrown === undefined ? "" : `; threw ${safeErrorName(thrown)}`;
  return new SytuiAppErrorClass({
    code: "SYTUI_APP_INPUT_FAILURE",
    message: received,
    remedy,
    cause: `expected ${expected}; received ${received}${detail}`,
  });
}
