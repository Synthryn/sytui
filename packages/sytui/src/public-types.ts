/* Public facade contracts keep implementation types behind type-only seams. */
import type {
  SytuiKeymapConflictDiagnostic,
  SytuiKeymapLayer,
  SytuiKeymapLegendEntry,
} from "./public-types-interaction.ts";
import type { SytuiKeymapTimeoutProfile } from "./key-sequence-types.ts";
import type { SytuiCellFrame } from "./public-types-frame.ts";
import type { SytuiTheme, StyleEnvironment } from "./public-types-style.ts";
import type { UIElement, UIViewport } from "./public-types-source.ts";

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

/** Options for projecting one public element through the native cell renderer. */
export interface SytuiCellFrameProjectionOptions {
  readonly viewport: UIViewport;
  readonly theme?: SytuiTheme;
  readonly styleEnvironment?: StyleEnvironment;
}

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

/** Public physical-row evidence produced by a bounded content projector. */
export interface SytuiCellFrameWindowInput {
  readonly element: UIElement;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly totalRows: number;
  readonly start: number;
  readonly end: number;
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly continuation: Readonly<{
    readonly before: boolean;
    readonly after: boolean;
  }>;
}

/** A production CellFrame paired with its source row-window evidence. */
export interface SytuiCellFrameWindow {
  readonly frame: SytuiCellFrame;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly totalRows: number;
  readonly start: number;
  readonly end: number;
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly continuation: Readonly<{
    readonly before: boolean;
    readonly after: boolean;
  }>;
}

export type * from "./public-types-style.ts";
export type * from "./public-types-source.ts";
export type * from "./public-types-input.ts";
export type * from "./public-types-interaction.ts";
export type * from "./public-types-frame.ts";
