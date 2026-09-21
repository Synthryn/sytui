import type { UIKey } from "@sytui/jsx";

/** Hard limits keep filtering work proportional to the caller's visible data. */
export const MAX_COMMAND_PALETTE_ITEMS = 4_096;
export const MAX_COMMAND_PALETTE_RESULTS = 256;
export const MAX_COMMAND_PALETTE_QUERY_LENGTH = 512;
export const MAX_COMMAND_PALETTE_QUERY_TOKENS = 32;
export const MAX_COMMAND_PALETTE_ROUTES = 8;
export const MAX_COMMAND_PALETTE_CONFLICTS = 8;
export const MAX_COMMAND_PALETTE_TEXT_LENGTH = 4_096;
export const MAX_COMMAND_PALETTE_KEYWORDS = 64;

export function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value === undefined || value.trim().length === 0 ? fallback : value;
  return source.slice(0, maximum);
}

export function encodedSegment(value: UIKey): string {
  const text = String(value);
  return `${text.length}:${text}`;
}
