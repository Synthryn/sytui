/** Orders strings by UTF-16 code unit, the order every canonical form and stable sort here relies on. */
export function compareOrdinal(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Counts the UTF-8 bytes of a string without allocating; a lone surrogate counts as three. */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

export function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || code === 0x7f)) return true;
  }
  return false;
}

const MAX_ERROR_NAME_LENGTH = 128;

/** A bounded ASCII error name read without running accessors; a hostile or unnamed value is "Error". */
export function safeErrorName(cause: unknown): string {
  if (cause === null) return "null";
  if (typeof cause !== "object" && typeof cause !== "function") return typeof cause;
  let current: object | null = cause;
  for (let depth = 0; depth < 8 && current !== null; depth += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(current, "name");
    } catch {
      return "Error";
    }
    if (descriptor !== undefined) {
      if ("value" in descriptor && typeof descriptor.value === "string") {
        return boundedErrorName(descriptor.value);
      }
      if (descriptor.get !== undefined || descriptor.set !== undefined) return "Error";
    }
    try {
      current = Reflect.getPrototypeOf(current);
    } catch {
      return "Error";
    }
  }
  return "Error";
}

function boundedErrorName(value: string): string {
  if (value.length === 0 || value.length > MAX_ERROR_NAME_LENGTH) return "Error";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const asciiWord =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2e ||
      code === 0x2d ||
      code === 0x5f;
    if (!asciiWord) return "Error";
  }
  return value;
}

export function isPrintableControllerKey(value: string): boolean {
  if (value.length === 0 || !value.isWellFormed()) return false;
  let hasNonAscii = false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
    if (codePoint > 0x7f) hasNonAscii = true;
  }
  return value.length === 1 || hasNonAscii;
}
