/* Public facade contracts keep implementation types behind type-only seams. */
import type {
  SytuiKeymapConflictDiagnostic,
  SytuiKeymapLayer,
  SytuiKeymapLegendEntry,
} from "./public-types-interaction.ts";
import type { SytuiKeymapTimeoutProfile } from "./key-sequence-types.ts";

export type {
  SytuiKeymapTimeoutProfile,
  SytuiKeySequenceConflict,
  SytuiKeySequenceContract,
  SytuiKeySequenceProgress,
} from "./key-sequence-types.ts";
export type {
  SytuiClassNameValue,
  SytuiComposedClassName,
  SytuiStyleClassName,
  SytuiStyleClassNameForTheme,
  SytuiStyleUtilityToken,
} from "./style-types.ts";

/** Shared inspection projection for keyboard legends and command palettes. */
export interface SytuiKeymapInspection {
  readonly revision: number;
  readonly layers: readonly SytuiKeymapLayer[];
  readonly legend: readonly SytuiKeymapLegendEntry[];
  readonly palette: readonly SytuiKeymapLegendEntry[];
  readonly diagnostics: readonly SytuiKeymapConflictDiagnostic[];
  readonly timeoutMs: number;
  /** Timeout used by the terminal transport parser for split escape records. */
  readonly transportTimeoutMs: number;
  /** Application and transport deadlines used by this compiled keymap. */
  readonly timeoutProfile: SytuiKeymapTimeoutProfile;
  readonly truncated: boolean;
}

export type * from "./public-types-style.ts";
export type * from "./public-types-source.ts";
export type * from "./public-types-input.ts";
export type * from "./public-types-interaction.ts";
export type * from "./public-types-frame.ts";
