import { MAX_COMPOSITION_TEXT_LENGTH } from "./controllers/shared.ts";
import type { SytuiInputCompositionPhase } from "./public-types.ts";
import { optionalField, nonNegativeInteger, requiredEnum } from "./receipt-boundary-validation.ts";

export interface InputTextCompositionFields {
  readonly composition?: SytuiInputCompositionPhase;
  readonly preedit?: string;
  readonly compositionCursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
}

export function adaptInputTextCompositionFields(
  event: Record<string, unknown>,
  text: string,
): InputTextCompositionFields {
  const composition = optionalField(event, "composition");
  const preedit = optionalField(event, "preedit");
  const resolvedPreedit = preedit === undefined ? undefined : requiredString(preedit, "preedit");
  const resolvedComposition =
    composition === undefined
      ? undefined
      : requiredEnum(composition, ["start", "update", "end", "cancel"] as const, "composition");
  const resolvedCursor = optionalInteger(event, "compositionCursor", "composition cursor");
  const resolvedSelectionStart = optionalInteger(
    event,
    "selectionStart",
    "composition selection start",
  );
  const resolvedSelectionEnd = optionalInteger(event, "selectionEnd", "composition selection end");
  if (resolvedComposition !== undefined || resolvedPreedit !== undefined) {
    const { length } = resolvedPreedit ?? text;
    if (length > MAX_COMPOSITION_TEXT_LENGTH) {
      throw new TypeError(
        `composition pre-edit is ${length} UTF-16 units; the limit is ${MAX_COMPOSITION_TEXT_LENGTH}`,
      );
    }
  }
  if (resolvedComposition !== undefined) {
    const compositionText = resolvedPreedit ?? text;
    if (
      !compositionText.isWellFormed() ||
      (resolvedCursor !== undefined && !validCompositionOffset(compositionText, resolvedCursor)) ||
      (resolvedSelectionStart !== undefined &&
        !validCompositionOffset(compositionText, resolvedSelectionStart)) ||
      (resolvedSelectionEnd !== undefined &&
        !validCompositionOffset(compositionText, resolvedSelectionEnd)) ||
      (resolvedSelectionStart !== undefined &&
        resolvedSelectionEnd !== undefined &&
        resolvedSelectionStart > resolvedSelectionEnd)
    ) {
      throw new TypeError("invalid composition caret or selection metadata");
    }
  }
  return Object.freeze({
    ...(resolvedComposition === undefined ? {} : { composition: resolvedComposition }),
    ...(resolvedPreedit === undefined ? {} : { preedit: resolvedPreedit }),
    ...(resolvedCursor === undefined ? {} : { compositionCursor: resolvedCursor }),
    ...(resolvedSelectionStart === undefined ? {} : { selectionStart: resolvedSelectionStart }),
    ...(resolvedSelectionEnd === undefined ? {} : { selectionEnd: resolvedSelectionEnd }),
  });
}

function optionalInteger(
  event: Record<string, unknown>,
  key: string,
  label: string,
): number | undefined {
  const value = optionalField(event, key);
  return value === undefined ? undefined : nonNegativeInteger(value, label);
}

function validCompositionOffset(value: string, offset: number): boolean {
  if (offset > value.length) return false;
  if (offset === 0 || offset === value.length) return true;
  const previous = value.charCodeAt(offset - 1);
  const current = value.charCodeAt(offset);
  return !(previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`invalid ${label}`);
  }
  return value;
}
