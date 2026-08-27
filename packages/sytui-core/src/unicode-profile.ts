/** Stable profile identifiers understood by the native text pipeline. */
export type UnicodeProfileId = "sytui-unicode-17-narrow-v1" | "sytui-unicode-17-cjk-wide-v1";

export const UNICODE_PROFILE_IDS = Object.freeze([
  "sytui-unicode-17-narrow-v1",
  "sytui-unicode-17-cjk-wide-v1",
] as const satisfies readonly UnicodeProfileId[]);

export const DEFAULT_UNICODE_PROFILE: UnicodeProfileId = UNICODE_PROFILE_IDS[0];

export function isUnicodeProfileId(value: unknown): value is UnicodeProfileId {
  if (typeof value !== "string") return false;
  for (const profile of UNICODE_PROFILE_IDS) {
    if (profile === value) return true;
  }
  return false;
}
