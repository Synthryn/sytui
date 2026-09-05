import type { UIPropValue } from "./types.ts";
import { SemanticInputError } from "./semantic-errors.ts";

export const UINT64_MAX = 18_446_744_073_709_551_615n;
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]*)$/u;

export function identifierValue(value: UIPropValue, label: string, used?: Set<string>): string {
  const raw =
    typeof value === "bigint" || typeof value === "number"
      ? String(value)
      : typeof value === "string"
        ? value
        : null;
  if (raw === null || raw.length === 0 || raw.length > 128)
    throw new SemanticInputError(`${label} must be bounded`);
  const normalized = DECIMAL_PATTERN.test(raw) ? String(BigInt(raw)) : hashIdentifier(raw);
  if (BigInt(normalized) > UINT64_MAX)
    throw new SemanticInputError(`${label} exceeds unsigned 64-bit range`);
  if (used !== undefined) {
    if (used.has(normalized)) throw new SemanticInputError(`duplicate ${label} ${normalized}`);
    used.add(normalized);
  }
  return normalized;
}

export function nodeIdFromSeed(seed: string, used: Set<string>): string {
  let value = hashIdentifier(seed);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (!used.has(value)) {
      used.add(value);
      return value;
    }
    value = String(BigInt(value) === UINT64_MAX ? 2n : BigInt(value) + 1n);
  }
  throw new SemanticInputError("stable node ID collision exceeds the retry bound");
}

function hashIdentifier(value: string): string {
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & UINT64_MAX;
  }
  const normalized = hash === 0n || hash === 1n ? 2n : hash;
  return String(normalized);
}
