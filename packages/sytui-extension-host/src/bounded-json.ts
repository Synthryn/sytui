const FRAME_CHUNK_LENGTH = 256;
const MAX_FRAME_DEPTH = 256;
const TEXT_ENCODER = new TextEncoder();

export function encodedByteLength(value: string): number {
  return TEXT_ENCODER.encode(value).byteLength;
}

/** Serialize JSON values without ever allocating a frame larger than limit. */
export function boundedJsonFrame(value: unknown, limit: number): string | null {
  if (!Number.isSafeInteger(limit) || limit < 2) return null;
  const parts: string[] = [];
  const active = new Set<object>();
  let bytes = 0;

  const append = (part: string): boolean => {
    const partBytes = TEXT_ENCODER.encode(part).byteLength;
    if (partBytes > limit - bytes) return false;
    bytes += partBytes;
    parts.push(part);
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
      const code = text.charCodeAt(index);
      let escaped: string | null = null;
      if (code === 0x22) escaped = '\\"';
      else if (code === 0x5c) escaped = "\\\\";
      else if (code === 0x08) escaped = "\\b";
      else if (code === 0x0c) escaped = "\\f";
      else if (code === 0x0a) escaped = "\\n";
      else if (code === 0x0d) escaped = "\\r";
      else if (code === 0x09) escaped = "\\t";
      else if (code < 0x20) escaped = `\\u${code.toString(16).padStart(4, "0")}`;
      else if (code >= 0xd800 && code <= 0xdfff) {
        const next = text.charCodeAt(index + 1);
        if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
          chunk += text.charAt(index) + text.charAt(index + 1);
          index += 1;
        } else {
          escaped = `\\u${code.toString(16).padStart(4, "0")}`;
        }
      } else {
        chunk += text.charAt(index);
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
      return Number.isFinite(current) && append(Object.is(current, -0) ? "0" : String(current));
    }
    if (typeof current === "string") return appendString(current);
    if (typeof current !== "object") return false;
    if (active.has(current)) return false;
    active.add(current);
    try {
      if (Array.isArray(current)) {
        if (!append("[")) return false;
        const array = current as readonly unknown[];
        for (let index = 0; index < array.length; index += 1) {
          if (index > 0 && !append(",")) return false;
          const descriptor = Object.getOwnPropertyDescriptor(array, String(index));
          if (
            descriptor === undefined ||
            !Object.hasOwn(descriptor, "value") ||
            !write(descriptor.value, depth + 1)
          ) {
            return false;
          }
        }
        return append("]");
      }
      if (!append("{")) return false;
      const keys = Object.keys(current);
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        if (key === undefined) return false;
        if (index > 0 && !append(",")) return false;
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (
          descriptor === undefined ||
          !Object.hasOwn(descriptor, "value") ||
          !appendString(key) ||
          !append(":") ||
          !write(descriptor.value, depth + 1)
        ) {
          return false;
        }
      }
      return append("}");
    } finally {
      active.delete(current);
    }
  };

  try {
    return write(value, 0) ? parts.join("") : null;
  } catch {
    return null;
  }
}
