import {
  clipboardFailure,
  success,
  type ClipboardError,
  type ClipboardOperationOptions,
  type ClipboardPrivacyPolicy,
  type ClipboardResult,
  type ClipboardRoute,
  type ClipboardTextSanitization,
} from "./clipboard-snapshot.ts";

/** Default upper bound for one text clipboard operation. */
export const DEFAULT_CLIPBOARD_MAX_BYTES = 1_048_576;

/** Hard upper bound for one text clipboard operation. */
export const MAX_CLIPBOARD_BYTES = 4_194_304;

/** Default deadline for one injected clipboard operation. */
export const DEFAULT_CLIPBOARD_TIMEOUT_MS = 5_000;

/** Hard deadline ceiling for one injected clipboard operation. */
export const MAX_CLIPBOARD_TIMEOUT_MS = 30_000;

const UINT64_MAX = 18_446_744_073_709_551_615n;
const ROUTE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,127}$/u;

export function normalizePolicy(
  policy: ClipboardPrivacyPolicy | undefined,
): Required<ClipboardPrivacyPolicy> {
  const read = policy?.read ?? "allow";
  const write = policy?.write ?? "allow";
  const privacy = policy?.privacy ?? "public";
  const requireUserGesture = policy?.requireUserGesture ?? false;
  const requireReadGesture = policy?.requireReadGesture ?? true;
  if (read !== "allow" && read !== "deny") throw new TypeError("policy.read must be allow or deny");
  if (write !== "allow" && write !== "deny") {
    throw new TypeError("policy.write must be allow or deny");
  }
  if (privacy !== "public" && privacy !== "private") {
    throw new TypeError("policy.privacy must be public or private");
  }
  if (typeof requireUserGesture !== "boolean") {
    throw new TypeError("policy.requireUserGesture must be boolean");
  }
  if (typeof requireReadGesture !== "boolean") {
    throw new TypeError("policy.requireReadGesture must be boolean");
  }
  return Object.freeze({ read, write, privacy, requireUserGesture, requireReadGesture });
}

export function validateTimeout(timeoutMs: number): number {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_CLIPBOARD_TIMEOUT_MS) {
    throw new TypeError(`timeoutMs must be between 0 and ${MAX_CLIPBOARD_TIMEOUT_MS}`);
  }
  return timeoutMs;
}

export function normalizeRoute(route: unknown): ClipboardRoute | null {
  if (route === undefined) return null;
  try {
    if (!isRecord(route)) return null;
    const routeId = route.routeId;
    const routeGeneration = route.routeGeneration;
    if (
      typeof routeId !== "string" ||
      !ROUTE_ID_PATTERN.test(routeId) ||
      typeof routeGeneration !== "string" ||
      !/^(?:0|[1-9][0-9]*)$/u.test(routeGeneration) ||
      routeGeneration.length > 20
    ) {
      return null;
    }
    if (BigInt(routeGeneration) > UINT64_MAX) return null;
    return Object.freeze({ routeId, routeGeneration });
  } catch {
    return null;
  }
}

export function normalizeOperationOptions(
  options: unknown,
  operation: ClipboardError["operation"],
): ClipboardResult<ClipboardOperationOptions> {
  if (options === undefined) return success(Object.freeze({}));
  if (!isRecord(options)) {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["a clipboard operation options object"],
      ["malformed operation options"],
      "retry with a plain clipboard operation options object",
    );
  }
  try {
    const signal = options.signal;
    if (signal !== undefined && !isAbortSignal(signal)) {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        ["an AbortSignal or undefined"],
        ["malformed cancellation signal"],
        "retry with an AbortSignal from the current clipboard operation",
      );
    }
    const timeoutMs = options.timeoutMs;
    if (
      timeoutMs !== undefined &&
      (typeof timeoutMs !== "number" ||
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 0 ||
        timeoutMs > MAX_CLIPBOARD_TIMEOUT_MS)
    ) {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        [`a timeout from 0 through ${MAX_CLIPBOARD_TIMEOUT_MS} milliseconds`],
        ["invalid timeout"],
        "retry with a bounded clipboard timeout",
      );
    }
    const route = options.route;
    const normalizedRoute = route === undefined ? undefined : normalizeRoute(route);
    if (normalizedRoute === null) {
      return clipboardFailure(
        "clipboard-route-stale",
        operation,
        ["a valid current clipboard route"],
        ["invalid route identity"],
        "retry with the current route ID and generation",
      );
    }
    const privacy = options.privacy;
    if (privacy !== undefined && privacy !== "public" && privacy !== "private") {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        ["public or private clipboard privacy"],
        ["invalid privacy classification"],
        "retry with public or private clipboard privacy",
      );
    }
    const userGesture = options.userGesture;
    if (userGesture !== undefined && typeof userGesture !== "boolean") {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        ["a boolean user gesture marker"],
        ["invalid user gesture marker"],
        "retry with a boolean user gesture marker",
      );
    }
    return success(
      Object.freeze({
        ...(signal === undefined ? {} : { signal }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(normalizedRoute === undefined ? {} : { route: normalizedRoute }),
        ...(privacy === undefined ? {} : { privacy }),
        ...(userGesture === undefined ? {} : { userGesture }),
      }),
    );
  } catch {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["a readable clipboard operation options object"],
      ["malformed operation options"],
      "retry with a plain clipboard operation options object",
    );
  }
}

export function readSignalState(
  signal: AbortSignal | undefined,
  operation: ClipboardError["operation"],
): ClipboardResult<boolean> {
  try {
    return success(signal?.aborted === true);
  } catch {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["a readable AbortSignal"],
      ["malformed cancellation signal"],
      "retry with an AbortSignal from the current clipboard operation",
    );
  }
}

export function sanitizeClipboardText(
  text: string,
  maxBytes: number,
  operation: ClipboardError["operation"],
): ClipboardResult<ClipboardTextSanitization> {
  if (!isWellFormedUtf16(text)) {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["well-formed UTF-16 text"],
      ["malformed UTF-16 text"],
      "retry with well-formed Unicode clipboard text",
    );
  }
  const inputBytes = boundedUtf8Bytes(text, maxBytes);
  if (inputBytes === undefined) {
    return clipboardFailure(
      "clipboard-limit-exceeded",
      operation,
      [`at most ${maxBytes} UTF-8 bytes`],
      [`more than ${maxBytes} UTF-8 bytes`],
      "retry with a smaller clipboard payload",
    );
  }
  const output: string[] = [];
  let removedControls = 0;
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) break;
    const width = codePoint > 0xffff ? 2 : 1;
    if (isUnsafeControl(codePoint)) removedControls += 1;
    else output.push(text.slice(index, index + width));
    index += width;
  }
  const sanitized = output.join("");
  const bytes = boundedUtf8Bytes(sanitized, maxBytes);
  if (bytes === undefined) {
    return clipboardFailure(
      "clipboard-limit-exceeded",
      operation,
      [`at most ${maxBytes} UTF-8 bytes after sanitization`],
      [`more than ${maxBytes} UTF-8 bytes`],
      "retry with a smaller clipboard payload",
    );
  }
  return success(
    Object.freeze({
      text: sanitized,
      bytes,
      removedControls,
    }),
  );
}

function isAbortSignal(value: unknown): value is AbortSignal {
  if (typeof value !== "object" || value === null) return false;
  try {
    const candidate = value as {
      readonly aborted?: unknown;
      readonly addEventListener?: unknown;
      readonly removeEventListener?: unknown;
    };
    return (
      typeof candidate.aborted === "boolean" &&
      typeof candidate.addEventListener === "function" &&
      typeof candidate.removeEventListener === "function"
    );
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  try {
    return (
      Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null
    );
  } catch {
    return false;
  }
}

function boundedUtf8Bytes(text: string, limit: number): number | undefined {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const first = text.charCodeAt(index);
    let codePoint = first;
    if (first >= 0xd800 && first <= 0xdbff) {
      const second = text.charCodeAt(index + 1);
      if (!Number.isFinite(second) || second < 0xdc00 || second > 0xdfff) return undefined;
      codePoint = 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
      index += 1;
    } else if (first >= 0xdc00 && first <= 0xdfff) {
      return undefined;
    }
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes > limit) return undefined;
  }
  return bytes;
}

function isWellFormedUtf16(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const codeUnit = text.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!Number.isFinite(next) || next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function isUnsafeControl(codePoint: number): boolean {
  if (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d) return false;
  return codePoint <= 0x1f || codePoint === 0x7f || (codePoint >= 0x80 && codePoint <= 0x9f);
}
