import { Buffer } from "node:buffer";
import { SLICE_MAX_TEXT_BYTES } from "../jsx/mutation-slice.ts";
export const MAX_CHILDREN = 65_536;
export const MAX_DEPTH = 256;
export const MAX_PROPS = 256;
export const MAX_STRING_LENGTH = 1_048_576;

export class ReactHostError extends Error {
  /** What to change, when an error boundary cannot help. */
  declare readonly remedy?: string;

  constructor(message: string, remedy?: string) {
    super(message);
    this.name = "ReactHostError";
    if (remedy !== undefined) this.remedy = remedy;
  }
}

/**
 * The text an element draws. One over the byte limit is replaced by a notice and reported, so the
 * rest of the screen still draws; values and styles are not replaced, see {@link validateText}.
 */
export function shownText(value: string, cut: (message: string) => void): string {
  if (value.length * 3 <= SLICE_MAX_TEXT_BYTES) return value;
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes <= SLICE_MAX_TEXT_BYTES) return value;
  const message = `one text element holds at most ${SLICE_MAX_TEXT_BYTES} bytes, this one has ${bytes}; split it`;
  cut(message);
  return `[text not shown: ${message}]`;
}

export function validateText(value: string): void {
  if (value.length > MAX_STRING_LENGTH) throw new ReactHostError("text exceeds the adapter limit");
  // Refused here, while React builds the element, an error boundary can catch it; the encoder's own check runs after the commit.
  if (value.length * 3 <= SLICE_MAX_TEXT_BYTES) return;
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > SLICE_MAX_TEXT_BYTES)
    throw new ReactHostError(
      `one text element holds at most ${SLICE_MAX_TEXT_BYTES} bytes, this one has ${bytes}; split it`,
    );
}
