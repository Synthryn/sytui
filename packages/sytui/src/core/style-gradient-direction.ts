import type { StyleGradientDirection } from "../spec/index.ts";

const KEYWORDS: ReadonlySet<string> = new Set([
  "to top",
  "to top right",
  "to right",
  "to bottom right",
  "to bottom",
  "to bottom left",
  "to left",
  "to top left",
]);

/** Whether `value` is a gradient direction the native renderer accepts. */
export function isStyleGradientDirection(value: unknown): value is StyleGradientDirection {
  return typeof value === "string" && (KEYWORDS.has(value) || /^-?\d{1,6}deg$/u.test(value));
}
