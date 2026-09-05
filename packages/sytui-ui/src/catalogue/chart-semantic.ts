import { boundedGraphemePrefix } from "@sytui/controllers";
import { customPaintValueFor, type UIElement, type UIKey, type UISemantics } from "@sytui/jsx";

import { CHART_PAINT_TEXT_DISCLOSURE } from "./chart-renderer.ts";
import { sanitizeChartText } from "./chart-model.ts";

/** Maximum semantic chart summary admitted by the accessibility contract. */
export const MAX_CHART_SEMANTIC_VALUE_LENGTH = 65_536;
/** Disclosure retained when a chart summary exceeds the semantic bound. */
export const CHART_SEMANTIC_TRUNCATION_DISCLOSURE = "chart semantic summary truncated";
const MAX_CHART_SEMANTIC_DESCRIPTION_LENGTH = 16_384;

export function boundedChartSemanticSummary(
  parts: readonly string[],
): Readonly<{ value: string; truncated: boolean }> {
  let value = "";
  for (const part of parts) {
    const separator = value.length === 0 ? "" : ", ";
    const available = MAX_CHART_SEMANTIC_VALUE_LENGTH - value.length - separator.length;
    if (available <= 0) return Object.freeze({ truncated: true, value });
    const bounded = boundedGraphemePrefix(part, available);
    if (bounded.length === 0 && part.length > 0) {
      return Object.freeze({ truncated: true, value });
    }
    value += separator + bounded;
    if (bounded.length < part.length) return Object.freeze({ truncated: true, value });
  }
  return Object.freeze({ truncated: false, value });
}

export function chartVisualDisclosure(
  acceptedPaint: readonly UIElement[],
  summaryTruncated: boolean,
): string | undefined {
  return chartDisclosures(
    customPaintTextDisclosure(acceptedPaint),
    summaryTruncated ? CHART_SEMANTIC_TRUNCATION_DISCLOSURE : undefined,
  );
}

export function chartSemantics(
  source: UISemantics | undefined,
  label: string,
  summary: string,
  disclosure: string | undefined,
  pointIds: readonly UIKey[],
  disabled = false,
): UISemantics {
  const name = boundedChartSemanticText(source?.name, 256, label);
  const value = boundedChartSemanticText(source?.value, MAX_CHART_SEMANTIC_VALUE_LENGTH, summary);
  const description = boundedChartDescription(source?.description, disclosure);
  return {
    ...source,
    role: "chart",
    name,
    value,
    ...(description === undefined ? {} : { description }),
    ...(disabled ? { state: { ...source?.state, disabled: true } } : {}),
    relationships: appendRelationships(source?.relationships, pointIds),
  };
}

function customPaintTextDisclosure(value: readonly UIElement[]): string | undefined {
  for (const candidate of value) {
    try {
      if (customPaintValueFor(candidate)?.payload.kind === "text") {
        return CHART_PAINT_TEXT_DISCLOSURE;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function boundedChartSemanticText(value: unknown, maximum: number, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const sanitized = sanitizeChartText(value, Math.max(maximum, value.length), fallback);
  return boundedGraphemePrefix(sanitized, maximum);
}

function boundedChartDescription(
  value: unknown,
  disclosure: string | undefined,
): string | undefined {
  const authoredValue = boundedChartSemanticText(value, MAX_CHART_SEMANTIC_DESCRIPTION_LENGTH, "");
  const generated = chartDescriptionParts(disclosure);
  const occurrences = [
    ...(disclosure?.includes(CHART_PAINT_TEXT_DISCLOSURE) === true
      ? [CHART_PAINT_TEXT_DISCLOSURE]
      : []),
    ...(disclosure?.includes(CHART_SEMANTIC_TRUNCATION_DISCLOSURE) === true
      ? [CHART_SEMANTIC_TRUNCATION_DISCLOSURE]
      : []),
  ];
  const authored = chartDescriptionParts(removeDisclosureOccurrences(authoredValue, occurrences));
  const generatedSet = new Set(generated);
  const authoredText = authored.filter((part) => !generatedSet.has(part)).join("; ");
  const generatedText = generated.join("; ");
  if (generatedText.length === 0) {
    const bounded = boundedGraphemePrefix(authoredText, MAX_CHART_SEMANTIC_DESCRIPTION_LENGTH);
    return bounded.length === 0 ? undefined : bounded;
  }
  const available =
    MAX_CHART_SEMANTIC_DESCRIPTION_LENGTH -
    generatedText.length -
    (authoredText.length === 0 ? 0 : 2);
  const boundedAuthored = available > 0 ? boundedGraphemePrefix(authoredText, available) : "";
  return boundedAuthored.length === 0 ? generatedText : `${boundedAuthored}; ${generatedText}`;
}

function chartDescriptionParts(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function removeDisclosureOccurrences(value: string, disclosures: readonly string[]): string {
  let result = value;
  for (const disclosure of disclosures) {
    if (disclosure.length === 0) continue;
    result = result.replace(new RegExp(`\\s*${escapeRegExp(disclosure)}\\s*`, "gu"), " ");
  }
  return result;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function chartDisclosures(...values: readonly (string | undefined)[]): string | undefined {
  const parts: string[] = [];
  for (const value of values) {
    for (const part of chartDescriptionParts(value)) {
      if (!parts.includes(part)) parts.push(part);
    }
  }
  return parts.length === 0 ? undefined : parts.join("; ");
}

function appendRelationships(
  source: readonly UIKey[] | undefined,
  targets: readonly UIKey[],
): readonly UIKey[] {
  const relationships = [...(source ?? [])];
  for (const target of targets) {
    if (!relationships.some((candidate) => String(candidate) === String(target))) {
      relationships.push(target);
    }
  }
  return relationships;
}
