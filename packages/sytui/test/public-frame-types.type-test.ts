import type { AccessibilitySnapshot, CellFrame } from "../src/spec/index.ts";

import type { SytuiAccessibilitySnapshot, SytuiCellFrame } from "../src/public-types.ts";

type Assert<Value extends true> = Value;
type IsAssignable<From, To> = [From] extends [To] ? true : false;

export type PublicCellFrameAcceptsCanonical = Assert<IsAssignable<CellFrame, SytuiCellFrame>>;
export type CanonicalCellFrameAcceptsPublic = Assert<IsAssignable<SytuiCellFrame, CellFrame>>;
export type PublicAccessibilityAcceptsCanonical = Assert<
  IsAssignable<AccessibilitySnapshot, SytuiAccessibilitySnapshot>
>;
export type CanonicalAccessibilityAcceptsPublic = Assert<
  IsAssignable<SytuiAccessibilitySnapshot, AccessibilitySnapshot>
>;
