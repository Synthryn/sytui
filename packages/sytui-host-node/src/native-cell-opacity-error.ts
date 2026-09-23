const OWNED_NATIVE_CELL_OPACITY_ERRORS = new WeakMap<object, symbol>();
const NATIVE_CELL_OPACITY_MARKER =
  "SYTUI_STYLE_UNSUPPORTED_PROPERTY: opacity below 100% cannot be represented by ANSI cells";

export interface NativeCellOpacityError extends Error {
  readonly code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY";
  readonly remedy: string;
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

/** Map the stable engine marker only at the loaded Node-API call boundary. */
export function nativeCellOpacityError(value: unknown): NativeCellOpacityError | null {
  const message = ownMessage(value);
  return message?.includes(NATIVE_CELL_OPACITY_MARKER) === true
    ? new OwnedNativeCellOpacityError(Symbol())
    : null;
}

/** Identify diagnostics created by the loaded Node-API boundary. */
export function isOwnedNativeCellOpacityError(value: unknown): value is NativeCellOpacityError {
  return typeof value === "object" && value !== null && OWNED_NATIVE_CELL_OPACITY_ERRORS.has(value);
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

function ownMessage(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, "message");
    return descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "string"
      ? descriptor.value
      : null;
  } catch {
    return null;
  }
}
