import type { UIKey } from "@sytui/jsx";

/** Keep collection identities bounded before they reach the retained scene. */
export const MAX_DATA_GRID_IDENTITY_LENGTH = 256;

const MAX_DATA_GRID_BIGINT_IDENTITY = 10n ** BigInt(MAX_DATA_GRID_IDENTITY_LENGTH) - 1n;

export function normalizeDataGridIdentity(
  value: unknown,
  path: string,
  required = false,
): UIKey | undefined {
  if (value === undefined) {
    if (required) {
      throw new TypeError(`${path} must be a string, number, or bigint`);
    }
    return undefined;
  }
  if (typeof value === "string") {
    if (value.length > MAX_DATA_GRID_IDENTITY_LENGTH) {
      throw new RangeError(`${path} exceeds ${MAX_DATA_GRID_IDENTITY_LENGTH} characters`);
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${path} must be a non-negative safe integer`);
    }
    return value;
  }
  if (typeof value === "bigint") {
    if (value < 0n || value > MAX_DATA_GRID_BIGINT_IDENTITY) {
      throw new RangeError(
        `${path} must be a non-negative bigint with at most ${MAX_DATA_GRID_IDENTITY_LENGTH} digits`,
      );
    }
    return value;
  }
  throw new TypeError(`${path} must be a string, number, or bigint`);
}

export function normalizeDataGridIdentifier(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TypeError(`${path} must be text`);
  if (value.length > MAX_DATA_GRID_IDENTITY_LENGTH) {
    throw new RangeError(`${path} exceeds ${MAX_DATA_GRID_IDENTITY_LENGTH} characters`);
  }
  return value;
}
