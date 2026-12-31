import { isOwnedNativeLoaderError } from "./host/native-loader-error.ts";
import { isOwnedTerminalAppError } from "./host/app-error.ts";
import { isOutputFailure } from "./host/host-node-contracts.ts";
import { applicationFrameRemedy } from "./host/application-frame.ts";
import type { NativeLoaderErrorCode } from "./host/index.ts";
import {
  isOwnedNativeCellOpacityError,
  isOwnedNativeCursorCapabilityError,
  nativeCellOpacityOrigin,
} from "./host/native-cell-opacity-error.ts";
import { isOwnedSytuiAppError, SytuiAppError } from "./errors.ts";
import { readMissingThemeTokensError } from "./theme-diagnostics.ts";
import { logEvent } from "./core/logging.ts";
import { isRecord } from "./runtime/guards.ts";
import { environmentValue } from "./env/env.ts";

const PUBLIC_FAILURE_CODE = "SYTUI_APP_FAILURE";
const PUBLIC_FAILURE_REMEDY = "review the application error and try again";
const NATIVE_CURSOR_FAILURE_MESSAGE = "physical terminal cursor capability is unavailable";
const CELL_OPACITY_UNSUPPORTED_CODE = "SYTUI_STYLE_UNSUPPORTED_PROPERTY";
const CELL_OPACITY_NATIVE_ORIGINS = new WeakMap<SytuiAppError, symbol>();
const PUBLIC_AGGREGATE_MESSAGE = "SyTUI operation failed";
const MAX_PUBLIC_AGGREGATE_ERRORS = 16;
const MAX_PUBLIC_ERROR_DEPTH = 8;
const MAX_PUBLIC_AGGREGATE_NODES = 128;
const PUBLIC_AGGREGATE_OMISSION_MESSAGE = "additional aggregate failures omitted";

interface FailureTraversalState {
  readonly aggregates: WeakSet<object>;
  /** One currency shared by aggregate nodes and their members. */
  remainingAggregateBudget: number;
  omitted: boolean;
  omittedMembers: number;
}

interface InternalTerminalError {
  readonly code: string;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

const TERMINAL_ERROR_SUMMARIES: Readonly<Record<string, Omit<InternalTerminalError, "code">>> =
  Object.freeze({
    SYTUI_APP_ENCODE_FAILURE: Object.freeze({
      expected: "a valid terminal transaction",
      received: "terminal transaction encoding failed",
      remedy: "repair the terminal app boundary and run it again",
    }),
    SYTUI_APP_ARTIFACT_FAILURE: Object.freeze({
      expected: "valid interaction artifacts",
      received: "terminal interaction artifacts rejected",
      remedy: "repair the rendered interaction artifacts and run it again",
    }),
    SYTUI_APP_INPUT_FAILURE: Object.freeze({
      expected: "a supported terminal input event",
      received: "terminal input dispatch failed",
      remedy: "send supported input and run it again",
    }),
    SYTUI_APP_INVALID_STATE: Object.freeze({
      expected: "a valid terminal app state",
      received: "terminal app state rejected the operation",
      remedy: "finish the current lifecycle and create a fresh app when required",
    }),
    SYTUI_APP_RENDER_FAILURE: Object.freeze({
      expected: "a valid rendered frame",
      received: "terminal app render failed",
      remedy: "repair the terminal app boundary and run it again",
    }),
    SYTUI_APP_WRITE_FAILURE: Object.freeze({
      expected: "a successful terminal write",
      received: "terminal app write failed",
      remedy: "repair terminal output and run it again",
    }),
  });

const NATIVE_LOADER_ERROR_SUMMARIES: Readonly<
  Record<NativeLoaderErrorCode, Omit<InternalTerminalError, "code">>
> = Object.freeze({
  SYTUI_NATIVE_ARTIFACT_INVALID: Object.freeze({
    expected: "a manifest-conforming native artifact",
    received: "native artifact metadata or result was invalid",
    remedy: "rebuild or install the complete native package and run it again",
  }),
  SYTUI_NATIVE_ARTIFACT_MISSING: Object.freeze({
    expected: "a manifest-declared native artifact",
    received: "the selected native artifact is missing",
    remedy: "install or rebuild a package containing the selected artifact cell",
  }),
  SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED: Object.freeze({
    expected: "an authenticated native artifact",
    received: "native artifact integrity verification failed",
    remedy: "discard the incomplete artifact and install or build a fresh package",
  }),
  SYTUI_NATIVE_PLATFORM_UNSUPPORTED: Object.freeze({
    expected: "a declared native platform cell",
    received: "the native platform cell is unsupported",
    remedy: "use a declared artifact cell or build and package that cell",
  }),
  SYTUI_NATIVE_API_UNSUPPORTED: Object.freeze({
    expected: "a supported Node-API runtime",
    received: "the native runtime API is unsupported",
    remedy: "use a supported Node or Bun version and rebuild the package",
  }),
  SYTUI_NATIVE_LOAD_FAILED: Object.freeze({
    expected: "a loadable native artifact",
    received: "the native artifact failed to load",
    remedy: "verify the runtime, platform cell, checksum, and provenance, then rebuild",
  }),
});

/** A failure crosses several receipts and boundaries; it is logged at the first one only. */
const LOGGED_FAILURES = new WeakSet<object>();

/** Convert host-only failures before they can enter a public app receipt. */
export function adaptPublicFailure(value: null): null;
export function adaptPublicFailure(value: unknown): SytuiAppError | AggregateError;
export function adaptPublicFailure(value: unknown): SytuiAppError | AggregateError | null {
  if (value === null) return null;
  const state: FailureTraversalState = {
    aggregates: new WeakSet<object>(),
    remainingAggregateBudget: MAX_PUBLIC_AGGREGATE_NODES,
    omitted: false,
    omittedMembers: 0,
  };
  try {
    const adapted = adaptFailure(value, state, 0);
    if (state.omitted && isAggregateError(adapted)) {
      return appendAggregateOmission(adapted, state.omittedMembers);
    }
    const result = onlyRepeatedCellOpacityError(adapted) ?? adapted;
    if (result instanceof SytuiAppError && !isLogged(value)) {
      LOGGED_FAILURES.add(result);
      if (typeof value === "object") LOGGED_FAILURES.add(value);
      logEvent("error", "sytui.framework.error", {
        code: result.code,
        message: result.message,
        remedy: result.remedy,
        cause: result.cause ?? null,
      });
    }
    return result;
  } catch {
    // A hostile error object can throw while exposing a getter or proxy trap.
    // Redaction must fail closed even when inspection itself fails.
    return unknownPublicFailure();
  }
}

function isLogged(value: unknown): boolean {
  return typeof value === "object" && value !== null && LOGGED_FAILURES.has(value);
}

function adaptFailure(
  value: unknown,
  state: FailureTraversalState,
  depth: number,
): SytuiAppError | AggregateError | null {
  if (!consumeAggregateBudget(state)) return null;
  const themeDiagnostic = readMissingThemeTokensError(value);
  if (themeDiagnostic !== null) return themeDiagnostic;
  const serialized = adaptSerializedPublicError(value);
  if (serialized !== null) return serialized;
  if (isAggregateError(value)) return adaptAggregateError(value, state, depth);
  const nativeLoader = readNativeLoaderError(value);
  if (nativeLoader !== null) return adaptInternalTerminalError(nativeLoader);
  const terminal = readInternalTerminalError(value);
  if (terminal !== null) {
    return (
      readRenderThemeDiagnostic(value, terminal) ?? adaptInternalTerminalError(terminal, value)
    );
  }
  const nativeCursor = readNativeCursorCapabilityError(value);
  if (nativeCursor !== null) return nativeCursor;
  const cellOpacity = readCellOpacityError(value);
  if (cellOpacity !== null) return cellOpacity;
  return adaptUnknownFailure(value);
}

/** A render failure caused by an incomplete theme keeps its safe, fixed-vocabulary guidance. */
function readRenderThemeDiagnostic(
  value: unknown,
  terminal: InternalTerminalError,
): SytuiAppError | null {
  if (terminal.code !== "SYTUI_APP_RENDER_FAILURE" || !isRecord(value)) return null;
  const descriptor = Object.getOwnPropertyDescriptor(value, "cause");
  if (descriptor === undefined || !("value" in descriptor)) return null;
  return readMissingThemeTokensError(descriptor.value);
}

function readCellOpacityError(value: unknown): SytuiAppError | null {
  if (!isOwnedNativeCellOpacityError(value)) return null;
  const origin = nativeCellOpacityOrigin(value);
  if (origin === null) return null;
  const error = new SytuiAppError({
    code: value.code,
    message: value.message,
    remedy: value.remedy,
    cause: value,
  });
  CELL_OPACITY_NATIVE_ORIGINS.set(error, origin);
  return error;
}

function readNativeCursorCapabilityError(value: unknown): SytuiAppError | null {
  if (!isOwnedNativeCursorCapabilityError(value)) return null;
  // Windows has no terminfo and no TERM to repair.
  if (process.platform === "win32") {
    return new SytuiAppError({
      code: "SYTUI_APP_WRITE_FAILURE",
      message: `${NATIVE_CURSOR_FAILURE_MESSAGE}: standard output is not a console, or the console is older than Windows build 17763`,
      remedy:
        "run in a console window without redirecting output, on Windows 10 build 17763 or newer",
    });
  }
  return new SytuiAppError({
    code: "SYTUI_APP_WRITE_FAILURE",
    message: `${NATIVE_CURSOR_FAILURE_MESSAGE} for ${nativeCursorTermLabel()}: it has no terminfo entry with cursor addressing and did not answer the cursor position report; install its terminfo (tic -x, or set TERMINFO) or set TERM=xterm-256color`,
    remedy:
      "install the terminfo entry for TERM, or run from a terminal that answers the cursor position report (CSI 6n)",
  });
}

function nativeCursorTermLabel(): string {
  const term = environmentValue("TERM");
  return term !== undefined && /^[\w.+@-]{1,64}$/.test(term) ? `TERM=${term}` : "an unusable TERM";
}

function onlyRepeatedCellOpacityError(
  value: unknown,
  first: SytuiAppError | null = null,
  depth = 0,
): SytuiAppError | null {
  if (depth > MAX_PUBLIC_ERROR_DEPTH) return null;
  if (isOwnedSytuiAppError(value)) {
    if (value.code !== CELL_OPACITY_UNSUPPORTED_CODE) return null;
    const origin = CELL_OPACITY_NATIVE_ORIGINS.get(value);
    if (
      origin === undefined ||
      (first !== null && CELL_OPACITY_NATIVE_ORIGINS.get(first) !== origin)
    ) {
      return null;
    }
    return first ?? value;
  }
  if (!isAggregateError(value)) return null;
  const members = readAggregateMembers(value, MAX_PUBLIC_AGGREGATE_ERRORS);
  if (!members.valid || members.total !== members.values.length || members.values.length === 0) {
    return null;
  }
  let result = first;
  for (const member of members.values) {
    result = onlyRepeatedCellOpacityError(member, result, depth + 1);
    if (result === null) return null;
  }
  return result;
}

function adaptAggregateError(
  error: AggregateError,
  state: FailureTraversalState,
  depth: number,
): AggregateError | SytuiAppError | null {
  if (depth >= MAX_PUBLIC_ERROR_DEPTH || state.aggregates.has(error)) {
    state.omitted = true;
    return new SytuiAppError({
      code: PUBLIC_FAILURE_CODE,
      message: "nested aggregate failure",
      remedy: PUBLIC_FAILURE_REMEDY,
    });
  }
  state.aggregates.add(error);
  const members = readAggregateMembers(error, state.remainingAggregateBudget);
  const adaptedMembers: (SytuiAppError | AggregateError)[] = [];
  let processedMembers = 0;
  for (const member of members.values) {
    if (state.remainingAggregateBudget <= 0) {
      state.omitted = true;
      break;
    }
    processedMembers += 1;
    const adapted = adaptAggregateMember(member, state, depth + 1);
    if (adapted !== null) adaptedMembers.push(adapted);
  }
  if (!members.valid) state.omitted = true;
  if (members.total > processedMembers) {
    state.omitted = true;
    state.omittedMembers += members.total - processedMembers;
  }
  const sanitized = new AggregateError(adaptedMembers, aggregateMessage(adaptedMembers));
  Object.defineProperty(sanitized, "errors", {
    configurable: false,
    enumerable: false,
    value: Object.freeze(adaptedMembers),
    writable: false,
  });
  return Object.freeze(sanitized);
}

/** The headline names the first inner failure: a caller that prints only it still learns why. */
function aggregateMessage(members: readonly (SytuiAppError | AggregateError)[]): string {
  let first: unknown = members[0];
  while (isAggregateError(first)) first = first.errors[0];
  if (!isOwnedSytuiAppError(first)) return PUBLIC_AGGREGATE_MESSAGE;
  const line = `${PUBLIC_AGGREGATE_MESSAGE}: ${first.message}`;
  const cause = first.cause?.split("\n", 1)[0]?.slice(0, 256);
  return cause === undefined || cause.includes(first.message) ? line : `${line}; ${cause}`;
}

function adaptAggregateMember(
  value: unknown,
  state: FailureTraversalState,
  depth: number,
): SytuiAppError | AggregateError | null {
  try {
    return adaptFailure(value, state, depth);
  } catch {
    // One hostile member must not discard the bounded, already-adapted
    // aggregate or expose the member's own diagnostic surface.
    state.omitted = true;
    return null;
  }
}

function consumeAggregateBudget(state: FailureTraversalState): boolean {
  if (state.remainingAggregateBudget <= 0) {
    state.omitted = true;
    return false;
  }
  state.remainingAggregateBudget -= 1;
  return true;
}

function appendAggregateOmission(error: AggregateError, omittedMembers: number): AggregateError {
  const members: (SytuiAppError | AggregateError)[] = [];
  for (const member of error.errors) {
    if (isOwnedSytuiAppError(member) || isAggregateError(member)) members.push(member);
  }
  members.push(
    new SytuiAppError({
      code: PUBLIC_FAILURE_CODE,
      message:
        omittedMembers > 0
          ? `${PUBLIC_AGGREGATE_OMISSION_MESSAGE}: ${omittedMembers}`
          : PUBLIC_AGGREGATE_OMISSION_MESSAGE,
      remedy: PUBLIC_FAILURE_REMEDY,
    }),
  );
  const sanitized = new AggregateError(members, aggregateMessage(members));
  Object.defineProperty(sanitized, "errors", {
    configurable: false,
    enumerable: false,
    value: Object.freeze(members),
    writable: false,
  });
  return Object.freeze(sanitized);
}

function adaptInternalTerminalError(
  error: InternalTerminalError,
  original?: unknown,
): SytuiAppError {
  const cause: unknown = isRecord(original)
    ? Object.getOwnPropertyDescriptor(original, "cause")?.value
    : undefined;
  return new SytuiAppError({
    code: error.code,
    message: error.received,
    remedy: error.remedy,
    cause: cause ?? `expected ${error.expected}; received ${error.received}`,
  });
}

function adaptSerializedPublicError(value: unknown): SytuiAppError | null {
  try {
    if (!isOwnedSytuiAppError(value) || !isRecord(value)) return null;
    const code = value.code;
    const message = value.message;
    const remedy = value.remedy;
    const cause = value.cause;
    const adapted = new SytuiAppError({
      code,
      message,
      remedy,
      ...(cause === undefined ? {} : { cause }),
    });
    const origin = CELL_OPACITY_NATIVE_ORIGINS.get(value);
    if (origin !== undefined) CELL_OPACITY_NATIVE_ORIGINS.set(adapted, origin);
    return adapted;
  } catch {
    // A hostile error that throws while being read cannot be adapted; the caller treats null as "not adaptable".
    return null;
  }
}

function readInternalTerminalError(value: unknown): InternalTerminalError | null {
  // Only the host's private WeakSet is trusted: a structural lookalike is forgeable.
  if (isOutputFailure(value)) return value;
  if (!isOwnedTerminalAppError(value) || !isRecord(value)) return null;
  const code = readOwnString(value, "code");
  if (code === null) return null;
  const summary = TERMINAL_ERROR_SUMMARIES[code];
  if (summary === undefined) return null;
  return { code, expected: value.expected, received: value.received, remedy: value.remedy };
}

function readNativeLoaderError(value: unknown): InternalTerminalError | null {
  if (!isOwnedNativeLoaderError(value) || !isRecord(value)) return null;
  const code = readOwnString(value, "code");
  if (code === null || !isNativeLoaderErrorCode(code)) return null;
  return { code, ...NATIVE_LOADER_ERROR_SUMMARIES[code], received: value.message };
}

function adaptUnknownFailure(value: unknown): SytuiAppError {
  if (!(value instanceof Error) || readOwnString(value, "message") === null)
    return unknownPublicFailure();
  // Framework and callback diagnostics are public; only credential-shaped values and
  // explicitly sensitive terminal input are redacted, never ordinary error messages.
  return new SytuiAppError({
    code: PUBLIC_FAILURE_CODE,
    message: value.message,
    remedy: applicationFrameRemedy(value) ?? PUBLIC_FAILURE_REMEDY,
    cause: value,
  });
}

export function unknownPublicFailure(): SytuiAppError {
  return new SytuiAppError({
    code: PUBLIC_FAILURE_CODE,
    message: "unexpected application failure",
    remedy: PUBLIC_FAILURE_REMEDY,
  });
}

function isNativeLoaderErrorCode(value: string): value is NativeLoaderErrorCode {
  return Object.hasOwn(NATIVE_LOADER_ERROR_SUMMARIES, value);
}

export function isAggregateError(value: unknown): value is AggregateError {
  try {
    return value instanceof AggregateError;
  } catch {
    // A hostile proxy trap that throws is not an AggregateError.
    return false;
  }
}

function readAggregateMembers(
  value: AggregateError,
  remainingBudget: number,
): Readonly<{
  readonly values: readonly unknown[];
  readonly total: number;
  readonly valid: boolean;
}> {
  try {
    const errors = value.errors;
    if (!Array.isArray(errors)) return { values: [], total: 0, valid: false };
    const length = errors.length;
    if (!Number.isSafeInteger(length) || length < 0) return { values: [], total: 0, valid: false };
    const values: unknown[] = [];
    const count = Math.min(length, MAX_PUBLIC_AGGREGATE_ERRORS, remainingBudget);
    for (let index = 0; index < count; index += 1) {
      try {
        values.push(errors[index]);
      } catch {
        // A throwing element getter ends the read; the partial values are reported as invalid.
        return { values: Object.freeze(values), total: length, valid: false };
      }
    }
    return Object.freeze({ values: Object.freeze(values), total: length, valid: true });
  } catch {
    // A throwing `errors` accessor yields an empty, invalid member list.
    return { values: [], total: 0, valid: false };
  }
}

function readOwnString(value: object, key: string): string | null {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) return null;
    return typeof descriptor.value === "string" ? descriptor.value : null;
  } catch {
    // A throwing descriptor trap means there is no readable own string.
    return null;
  }
}
