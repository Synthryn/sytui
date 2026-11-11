import {
  DEFAULT_PROCESS_SESSION_LIMITS,
  ProcessSessionError,
  type ProcessSessionCommand,
  type ProcessSessionChild,
  type ProcessSessionExit,
  type ProcessSessionFailure,
  type ProcessSessionLimits,
  type ProcessSessionReadable,
  type ProcessSessionWritable,
} from "./process-session-types.ts";

const MAX_PROCESS_SESSION_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_PROCESS_SESSION_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_PROCESS_SESSION_COMMAND_LENGTH = 4_096;
const MAX_PROCESS_SESSION_ARGUMENTS = 256;
const MAX_PROCESS_SESSION_ARGUMENT_LENGTH = 65_536;
const MAX_PROCESS_SESSION_TIMEOUT_MS = 60_000;
const textEncoder = new TextEncoder();

export function normalizeLimits(
  overrides: Readonly<Partial<ProcessSessionLimits>>,
): Readonly<ProcessSessionLimits> {
  const limits = {
    ...DEFAULT_PROCESS_SESSION_LIMITS,
    ...overrides,
  };
  positiveLimit(limits.maxOutputBytes, "maxOutputBytes", MAX_PROCESS_SESSION_OUTPUT_BYTES);
  positiveLimit(
    limits.maxBufferedOutputBytes,
    "maxBufferedOutputBytes",
    MAX_PROCESS_SESSION_OUTPUT_BYTES,
  );
  positiveLimit(limits.maxInputBytes, "maxInputBytes", MAX_PROCESS_SESSION_INPUT_BYTES);
  positiveLimit(limits.cancelGraceMs, "cancelGraceMs", MAX_PROCESS_SESSION_TIMEOUT_MS);
  positiveLimit(limits.forceKillMs, "forceKillMs", MAX_PROCESS_SESSION_TIMEOUT_MS);
  if (limits.maxBufferedOutputBytes > limits.maxOutputBytes) {
    throw new RangeError("maxBufferedOutputBytes cannot exceed maxOutputBytes");
  }
  return Object.freeze(limits);
}

export function isProcessChild(value: unknown): value is ProcessSessionChild {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as {
    readonly on?: unknown;
    readonly removeListener?: unknown;
    readonly kill?: unknown;
    readonly stdin?: unknown;
    readonly stdout?: unknown;
    readonly stderr?: unknown;
  };
  return (
    typeof candidate.on === "function" &&
    typeof candidate.removeListener === "function" &&
    typeof candidate.kill === "function" &&
    isReadable(candidate.stdout) &&
    isReadable(candidate.stderr) &&
    isWritable(candidate.stdin)
  );
}

function isReadable(value: unknown): value is ProcessSessionReadable | null | undefined {
  if (value === null || value === undefined) return true;
  if (typeof value !== "object") return false;
  const candidate = value as { readonly on?: unknown; readonly removeListener?: unknown };
  return typeof candidate.on === "function" && typeof candidate.removeListener === "function";
}

function isWritable(value: unknown): value is ProcessSessionWritable | null | undefined {
  if (value === null || value === undefined) return true;
  if (typeof value !== "object") return false;
  const candidate = value as {
    readonly on?: unknown;
    readonly removeListener?: unknown;
    readonly write?: unknown;
  };
  return (
    typeof candidate.on === "function" &&
    typeof candidate.removeListener === "function" &&
    typeof candidate.write === "function"
  );
}

function positiveLimit(value: number, label: string, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(
      `${label} must be a positive safe integer no greater than ${String(maximum)}`,
    );
  }
}

export function normalizeCommand(
  value: ProcessSessionCommand | null | undefined,
): ProcessSessionCommand | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object") {
    throw new ProcessSessionError(
      "invalid-command",
      "process-session.command",
      "a command object is required",
    );
  }
  const executable = readString(value.executable, "executable");
  const args = value.args === undefined ? [] : readArguments(value.args);
  const cwd = value.cwd === undefined ? undefined : readString(value.cwd, "cwd");
  return Object.freeze({
    executable,
    args: Object.freeze(args),
    ...(cwd === undefined ? {} : { cwd }),
  });
}

function readString(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_PROCESS_SESSION_COMMAND_LENGTH
  ) {
    throw new ProcessSessionError(
      "invalid-command",
      "process-session.command",
      `${label} is malformed or unbounded`,
    );
  }
  return value;
}

function readArguments(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_PROCESS_SESSION_ARGUMENTS) {
    throw new ProcessSessionError(
      "invalid-command",
      "process-session.command",
      "args are malformed or unbounded",
    );
  }
  return value.map((argument) => {
    if (typeof argument !== "string" || argument.length > MAX_PROCESS_SESSION_ARGUMENT_LENGTH) {
      throw new ProcessSessionError(
        "invalid-command",
        "process-session.command",
        "an argument is malformed or unbounded",
      );
    }
    return argument;
  });
}

export function copyInput(value: unknown, operation: string): Uint8Array {
  if (typeof value === "string") return textEncoder.encode(value);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  throw new ProcessSessionError("process-failure", operation, "a string or byte chunk is required");
}

/** Count UTF-8 bytes without allocating an encoded copy of a string. */
export function inputByteLength(value: unknown, operation: string): number {
  if (value instanceof Uint8Array) return value.byteLength;
  if (typeof value !== "string") {
    throw new ProcessSessionError(
      "process-failure",
      operation,
      "a string or byte chunk is required",
    );
  }
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

export function normalizeExit(code: unknown, signal: unknown): ProcessSessionExit {
  const normalizedCode =
    code === null ? null : typeof code === "number" && Number.isSafeInteger(code) ? code : null;
  const normalizedSignal = signal === null || typeof signal === "string" ? signal : null;
  return Object.freeze({ code: normalizedCode, signal: normalizedSignal });
}

export function failureRecord(
  error: ProcessSessionError,
  operation = error.operation,
): ProcessSessionFailure {
  return Object.freeze({ code: error.code, operation });
}

export function deferred<Value>(): {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
} {
  let resolvePromise: ((value: Value) => void) | null = null;
  const promise = new Promise<Value>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve(value: Value): void {
      resolvePromise?.(value);
      resolvePromise = null;
    },
  };
}
