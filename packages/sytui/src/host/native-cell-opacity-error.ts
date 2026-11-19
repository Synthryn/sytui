const OWNED_NATIVE_CELL_OPACITY_ERRORS = new WeakMap<object, symbol>();
const OWNED_NATIVE_CURSOR_CAPABILITY_ERRORS = new WeakSet<object>();
const NATIVE_CELL_OPACITY_MARKER =
  "SYTUI_STYLE_UNSUPPORTED_PROPERTY: opacity below 100% cannot be represented by ANSI cells";
const NATIVE_CURSOR_CAPABILITY_MARKER =
  "SYTUI_NAPI_INVALID_INPUT: SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED:";

export interface NativeCellOpacityError extends Error {
  readonly code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY";
  readonly remedy: string;
}

export interface NativeCursorCapabilityError extends Error {
  readonly code: "SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED";
}

class OwnedNativeCellOpacityError extends Error implements NativeCellOpacityError {
  readonly code = "SYTUI_STYLE_UNSUPPORTED_PROPERTY" as const;
  readonly remedy =
    "use opacity-100 for ANSI cells or select a renderer that composites PaintIR opacity";

  constructor(origin: symbol) {
    super("opacity below 100% cannot be represented by ANSI cells");
    this.name = "NativeCellOpacityError";
    OWNED_NATIVE_CELL_OPACITY_ERRORS.set(this, origin);
  }
}

class OwnedNativeCursorCapabilityError extends Error implements NativeCursorCapabilityError {
  readonly code = "SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED" as const;

  constructor() {
    super("physical terminal cursor capability is unavailable");
    this.name = "NativeCursorCapabilityError";
    OWNED_NATIVE_CURSOR_CAPABILITY_ERRORS.add(this);
    Object.freeze(this);
  }
}

/** Map the stable engine marker only at the loaded Node-API call boundary. */
function nativeCellOpacityError(value: unknown): NativeCellOpacityError | null {
  const message = ownMessage(value);
  return message?.includes(NATIVE_CELL_OPACITY_MARKER) === true
    ? new OwnedNativeCellOpacityError(Symbol())
    : null;
}

/** Map the stable cursor-admission marker only at a loaded native commit call. */
function nativeCursorCapabilityError(value: unknown): NativeCursorCapabilityError | null {
  const message = ownMessage(value);
  return message?.startsWith(NATIVE_CURSOR_CAPABILITY_MARKER) === true
    ? new OwnedNativeCursorCapabilityError()
    : null;
}

/** Identify diagnostics created by the loaded Node-API boundary. */
export function isOwnedNativeCellOpacityError(value: unknown): value is NativeCellOpacityError {
  return typeof value === "object" && value !== null && OWNED_NATIVE_CELL_OPACITY_ERRORS.has(value);
}

/** Identify cursor-admission errors created by the loaded Node-API boundary. */
export function isOwnedNativeCursorCapabilityError(
  value: unknown,
): value is NativeCursorCapabilityError {
  return (
    typeof value === "object" && value !== null && OWNED_NATIVE_CURSOR_CAPABILITY_ERRORS.has(value)
  );
}

/** Return an opaque identity shared only by repeated references to one native error. */
export function nativeCellOpacityOrigin(value: unknown): symbol | null {
  return typeof value === "object" && value !== null
    ? (OWNED_NATIVE_CELL_OPACITY_ERRORS.get(value) ?? null)
    : null;
}

/** Convert only failures raised by a trusted native operation. */
export function nativeCellOpacityCall<Value>(operation: () => Value): Value {
  try {
    return operation();
  } catch (cause: unknown) {
    throw nativeCellOpacityError(cause) ?? cause;
  }
}

/** Convert only stable opacity and cursor-admission failures from native commits. */
export function nativeOutputCommitCall<Value>(operation: () => Value): Value {
  try {
    return operation();
  } catch (cause: unknown) {
    throw nativeCellOpacityError(cause) ?? nativeCursorCapabilityError(cause) ?? cause;
  }
}

function ownMessage(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, "message");
    return descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "string"
      ? descriptor.value
      : null;
  } catch {
    // A throwing descriptor trap means there is no readable message.
    return null;
  }
}
