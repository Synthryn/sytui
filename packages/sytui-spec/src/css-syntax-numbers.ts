import { cssFailure } from "./css-result.ts";
import { consumeName, wouldStartIdentifier } from "./css-syntax-escapes.ts";
import { scannedNumeric } from "./css-syntax-consumers.ts";
import type {
  CssParseLimits,
  CssResult,
  CssSourceInfo,
  ScannedToken,
} from "./css-syntax-tokens.ts";

export function scannedNumber(
  source: string,
  info: CssSourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<ScannedToken> {
  const end = consumeNumberEnd(source, start);
  const representation = source.slice(start, end);
  const value = Number(representation);
  if (!Number.isFinite(value))
    return cssFailure(
      "SYTUI_STYLE_INVALID_VALUE",
      info,
      start,
      end,
      "a finite CSS number",
      representation,
    );
  if (source[end] === "%") {
    const result = scannedNumeric(
      source,
      info,
      start,
      end + 1,
      "percentage",
      value,
      representation,
      undefined,
      limits,
    );
    if (!result.ok) return result;
    return result;
  }
  if (wouldStartIdentifier(source, end)) {
    const unitResult = consumeName(source, info, end);
    if (!unitResult.ok) return { ok: false, error: unitResult.error };
    return scannedNumeric(
      source,
      info,
      start,
      unitResult.value.next,
      "dimension",
      value,
      representation,
      unitResult.value.value,
      limits,
    );
  }
  return scannedNumeric(
    source,
    info,
    start,
    end,
    "number",
    value,
    representation,
    undefined,
    limits,
  );
}

export function wouldStartNumber(source: string, start: number): boolean {
  const first = source[start];
  const second = source[start + 1];
  const third = source[start + 2];
  if (first === "+" || first === "-") {
    return /[0-9]/u.test(second ?? "") || (second === "." && /[0-9]/u.test(third ?? ""));
  }
  return /[0-9]/u.test(first ?? "") || (first === "." && /[0-9]/u.test(second ?? ""));
}

export function consumeNumberEnd(source: string, start: number): number {
  let index = start;
  if (source[index] === "+" || source[index] === "-") index += 1;
  while (/[0-9]/u.test(source[index] ?? "")) index += 1;
  if (source[index] === "." && /[0-9]/u.test(source[index + 1] ?? "")) {
    index += 1;
    while (/[0-9]/u.test(source[index] ?? "")) index += 1;
  }
  if (source[index] === "e" || source[index] === "E") {
    const exponentStart = index;
    index += 1;
    if (source[index] === "+" || source[index] === "-") index += 1;
    const digitsStart = index;
    while (/[0-9]/u.test(source[index] ?? "")) index += 1;
    if (digitsStart === index) index = exponentStart;
  }
  return index;
}
