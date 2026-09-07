import { invalid, validateBound } from "./style-validation.ts";

export const MAX_ALIAS_DEPTH = 32;

export function utilityValue(utility: string, prefix: string): string | undefined {
  const marker = `${prefix}-`;
  return utility.startsWith(marker) ? utility.slice(marker.length) : undefined;
}

export function boundedUtilityNumber(value: string, label: string): number {
  if (!/^\d+$/u.test(value)) invalid(`a non-negative integer ${label}`, value);
  const number = Number(value);
  validateBound(number, label);
  return number;
}
