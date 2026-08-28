const FRAME_CHUNK_LENGTH = 256;
const MAX_FRAME_DEPTH = 256;
const TEXT_ENCODER = new TextEncoder();
const REFLECT_APPLY = Reflect.apply;
const TEXT_ENCODER_ENCODE = TEXT_ENCODER["encode"];
const ARRAY_IS_ARRAY = Array["isArray"];
const ARRAY_PUSH = Array.prototype["push"];
const ARRAY_JOIN = Array.prototype["join"];
const OBJECT_KEYS = Object["keys"];
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object["getOwnPropertyDescriptor"];
const OBJECT_HAS_OWN = Object["hasOwn"];
const OBJECT_IS = Object["is"];
const NUMBER_IS_FINITE = Number["isFinite"];
const NUMBER_IS_SAFE_INTEGER = Number["isSafeInteger"];
const NUMBER_TO_STRING = Number.prototype["toString"];
const STRING = String;
const STRING_CHAR_AT = String.prototype["charAt"];
const STRING_CHAR_CODE_AT = String.prototype["charCodeAt"];
const STRING_PAD_START = String.prototype["padStart"];
const SET_CONSTRUCTOR = Set;
const SET_HAS = Set.prototype["has"];
const SET_ADD = Set.prototype["add"];
const SET_DELETE = Set.prototype["delete"];

export function encodedByteLength(value: string): number {
  return REFLECT_APPLY(TEXT_ENCODER_ENCODE, TEXT_ENCODER, [value]).byteLength;
}

/** Serialize JSON values without ever allocating a frame larger than limit. */
export function boundedJsonFrame(value: unknown, limit: number): string | null {
  if (!NUMBER_IS_SAFE_INTEGER(limit) || limit < 2) return null;
  const parts: string[] = [];
  const active = new SET_CONSTRUCTOR<object>();
  let bytes = 0;
  const append = (part: string): boolean => {
    const partBytes = encodedByteLength(part);
    if (partBytes > limit - bytes) return false;
    bytes += partBytes;
    REFLECT_APPLY(ARRAY_PUSH, parts, [part]);
    return true;
  };

  const appendString = (text: string): boolean => {
    if (!append('"')) return false;
    let chunk = "";
    const flush = (): boolean => {
      if (chunk.length === 0) return true;
      const result = append(chunk);
      chunk = "";
      return result;
    };
    for (let index = 0; index < text.length; index += 1) {
      const code = REFLECT_APPLY(STRING_CHAR_CODE_AT, text, [index]);
      let escaped: string | null = null;
      if (code === 0x22) escaped = '\\"';
      else if (code === 0x5c) escaped = "\\\\";
      else if (code === 0x08) escaped = "\\b";
      else if (code === 0x0c) escaped = "\\f";
      else if (code === 0x0a) escaped = "\\n";
      else if (code === 0x0d) escaped = "\\r";
      else if (code === 0x09) escaped = "\\t";
      else if (code < 0x20) {
        const hexadecimal = REFLECT_APPLY(NUMBER_TO_STRING, code, [16]);
        escaped = `\\u${REFLECT_APPLY(STRING_PAD_START, hexadecimal, [4, "0"])}`;
      } else if (code >= 0xd800 && code <= 0xdfff) {
        const next = REFLECT_APPLY(STRING_CHAR_CODE_AT, text, [index + 1]);
        if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
          chunk +=
            REFLECT_APPLY(STRING_CHAR_AT, text, [index]) +
            REFLECT_APPLY(STRING_CHAR_AT, text, [index + 1]);
          index += 1;
        } else {
          const hexadecimal = REFLECT_APPLY(NUMBER_TO_STRING, code, [16]);
          escaped = `\\u${REFLECT_APPLY(STRING_PAD_START, hexadecimal, [4, "0"])}`;
        }
      } else {
        chunk += REFLECT_APPLY(STRING_CHAR_AT, text, [index]);
      }
      if (escaped !== null) {
        if (!flush() || !append(escaped)) return false;
      } else if (chunk.length >= FRAME_CHUNK_LENGTH && !flush()) {
        return false;
      }
    }
    return flush() && append('"');
  };

  const write = (current: unknown, depth: number): boolean => {
    if (depth > MAX_FRAME_DEPTH) return false;
    if (current === null) return append("null");
    if (typeof current === "boolean") return append(current ? "true" : "false");
    if (typeof current === "number") {
      return (
        REFLECT_APPLY(NUMBER_IS_FINITE, undefined, [current]) &&
        append(REFLECT_APPLY(OBJECT_IS, undefined, [current, -0]) ? "0" : STRING(current))
      );
    }
    if (typeof current === "string") return appendString(current);
    if (typeof current !== "object") return false;
    if (REFLECT_APPLY(SET_HAS, active, [current])) return false;
    REFLECT_APPLY(SET_ADD, active, [current]);
    try {
      if (isArray(current)) {
        if (!append("[")) return false;
        for (let index = 0; index < current.length; index += 1) {
          if (index > 0 && !append(",")) return false;
          const descriptor = REFLECT_APPLY(OBJECT_GET_OWN_PROPERTY_DESCRIPTOR, undefined, [
            current,
            STRING(index),
          ]);
          if (
            descriptor === undefined ||
            !REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [descriptor, "value"]) ||
            !write(descriptor.value, depth + 1)
          ) {
            return false;
          }
        }
        return append("]");
      }
      if (!append("{")) return false;
      const keys = REFLECT_APPLY(OBJECT_KEYS, undefined, [current]);
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        if (key === undefined) return false;
        if (index > 0 && !append(",")) return false;
        const descriptor = REFLECT_APPLY(OBJECT_GET_OWN_PROPERTY_DESCRIPTOR, undefined, [
          current,
          key,
        ]);
        if (
          descriptor === undefined ||
          !REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [descriptor, "value"]) ||
          !appendString(key) ||
          !append(":") ||
          !write(descriptor.value, depth + 1)
        ) {
          return false;
        }
      }
      return append("}");
    } finally {
      REFLECT_APPLY(SET_DELETE, active, [current]);
    }
  };

  try {
    return write(value, 0) ? REFLECT_APPLY(ARRAY_JOIN, parts, [""]) : null;
  } catch {
    return null;
  }
}

function isArray(value: object): value is readonly unknown[] {
  return REFLECT_APPLY(ARRAY_IS_ARRAY, undefined, [value]);
}
