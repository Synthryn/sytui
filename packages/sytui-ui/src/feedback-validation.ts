import { boundedGraphemeText } from "./catalogue-phase2-shared.ts";

export const MAX_FEEDBACK_TEXT = 65_536;
export const MAX_FEEDBACK_LABEL = 4_096;

export function boundedDetails(details: string | readonly string[] | undefined): readonly string[] {
  if (details === undefined) return [];
  const values = typeof details === "string" ? [details] : details.slice(0, 32);
  return values
    .map((value) => boundedText(value, MAX_FEEDBACK_TEXT, ""))
    .filter((value) => value.length > 0);
}

export function boundedOptional(value: string | undefined, maximum: number): string | undefined {
  return value === undefined ? undefined : boundedText(value, maximum, "");
}

export function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  if (value === undefined) return fallback;
  const bounded = boundedGraphemeText(value, maximum, fallback);
  return bounded.trim().length === 0 ? fallback : bounded;
}
