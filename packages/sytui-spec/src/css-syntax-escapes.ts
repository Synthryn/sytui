import { cssFailure } from "./css-result.ts";
import type { CssParseError, CssResult, CssSourceInfo, ScanResult } from "./css-syntax-tokens.ts";

export const ASCII_WHITESPACE = new Set(["\t", "\n", "\f", "\r", " "]);

export function consumeName(
  source: string,
  info: CssSourceInfo,
  start: number,
): ScanResult<{ readonly value: string; readonly next: number }> {
  let index = start;
  let value = "";
  while (index < source.length) {
    const codePoint = source.codePointAt(index) ?? 0;
    if (isNameCodePoint(codePoint)) {
      value += String.fromCodePoint(codePoint);
      index += codePoint > 0xffff ? 2 : 1;
      continue;
    }
    if (source[index] === "\\") {
      const escape = consumeEscape(source, info, index);
      if (!escape.ok) return { ok: false, error: escape.error };
      value += escape.value.value;
      index = escape.value.next;
      continue;
    }
    break;
  }
  return { ok: true, value: { value, next: index } };
}

export function consumeEscape(
  source: string,
  info: CssSourceInfo,
  start: number,
): ScanResult<{ readonly value: string; readonly next: number }> {
  const next = start + 1;
  if (
    next >= source.length ||
    source[next] === "\n" ||
    source[next] === "\r" ||
    source[next] === "\f"
  ) {
    return {
      ok: false,
      error: failureError(
        cssFailure("SYTUI_STYLE_DANGLING_ESCAPE", info, start, Math.min(next + 1, source.length)),
      ),
    };
  }
  let index = next;
  let digits = "";
  while (index < source.length && digits.length < 6 && /[0-9A-Fa-f]/u.test(source[index])) {
    digits += source[index];
    index += 1;
  }
  if (digits.length > 0) {
    if (ASCII_WHITESPACE.has(source[index])) {
      if (source[index] === "\r" && source[index + 1] === "\n") index += 2;
      else index += 1;
    }
    const codePoint = Number.parseInt(digits, 16);
    return {
      ok: true,
      value: {
        value:
          codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)
            ? "�"
            : String.fromCodePoint(codePoint),
        next: index,
      },
    };
  }
  const codePoint = source.codePointAt(next) ?? 0;
  return {
    ok: true,
    value: {
      value: codePoint >= 0xd800 && codePoint <= 0xdfff ? "�" : String.fromCodePoint(codePoint),
      next: next + (codePoint > 0xffff ? 2 : 1),
    },
  };
}

export function consumeString(
  source: string,
  info: CssSourceInfo,
  start: number,
  quote: string,
): ScanResult<{ readonly value: string; readonly next: number }> {
  let index = start + 1;
  let value = "";
  while (index < source.length) {
    if (source[index] === quote) return { ok: true, value: { value, next: index + 1 } };
    if (source[index] === "\n" || source[index] === "\r" || source[index] === "\f") {
      return {
        ok: false,
        error: failureError(
          cssFailure("SYTUI_STYLE_SOURCE_INCOMPLETE_STRING", info, start, index + 1),
        ),
      };
    }
    if (source[index] === "\\") {
      const escape = consumeEscape(source, info, index);
      if (!escape.ok) return { ok: false, error: escape.error };
      value += escape.value.value;
      index = escape.value.next;
      continue;
    }
    const codePoint = source.codePointAt(index) ?? 0;
    if (isControl(codePoint))
      return {
        ok: false,
        error: failureError(cssFailure("SYTUI_STYLE_CONTROL_CHARACTER", info, index, index + 1)),
      };
    value += String.fromCodePoint(codePoint);
    index += codePoint > 0xffff ? 2 : 1;
  }
  return {
    ok: false,
    error: failureError(
      cssFailure("SYTUI_STYLE_SOURCE_INCOMPLETE_STRING", info, start, source.length),
    ),
  };
}

export function wouldStartIdentifier(source: string, start: number): boolean {
  const first = source[start];
  if (first === "\\")
    return source[start + 1] !== undefined && !["\n", "\r", "\f"].includes(source[start + 1]);
  if (first === "-")
    return (
      isNameStart(source.codePointAt(start + 1) ?? 0) ||
      source[start + 1] === "-" ||
      source[start + 1] === "\\"
    );
  return isNameStart(source.codePointAt(start) ?? 0);
}

export function isNameStart(codePoint: number): boolean {
  return (
    (codePoint >= 0x41 && codePoint <= 0x5a) ||
    (codePoint >= 0x61 && codePoint <= 0x7a) ||
    codePoint === 0x5f ||
    codePoint >= 0x80
  );
}

export function isNameCodePoint(codePoint: number): boolean {
  return isNameStart(codePoint) || (codePoint >= 0x30 && codePoint <= 0x39) || codePoint === 0x2d;
}

export function isControl(codePoint: number): boolean {
  return (
    (codePoint >= 0 && codePoint <= 0x08) ||
    codePoint === 0x0b ||
    (codePoint >= 0x0e && codePoint <= 0x1f) ||
    (codePoint >= 0x7f && codePoint <= 0x9f)
  );
}

function failureError(result: CssResult<never>): CssParseError {
  if (!result.ok) return result.error;
  throw new Error("unreachable CSS failure");
}
