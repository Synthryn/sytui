import type { ReactElement } from "react";

export type ComponentGroup =
  | "Actions"
  | "Selection"
  | "Navigation"
  | "Text input"
  | "Number"
  | "Date and time"
  | "Color"
  | "Status"
  | "Media"
  | "Typography"
  | "Layout"
  | "Forms";

/**
 * What a component ships for the showcase: a module `<name>.doc.tsx` default-exports one.
 * Docs are written in JSX against the package's own JSX runtime, exactly as user code is (the build
 * compiles `src/**\/*.tsx` with `jsxImportSource: "@synthryn/sytui"`), so `source` is the JSX a user pastes into a
 * `.tsx` file. It is the text between `// #region demo` and `// #endregion` in the
 * same file, duplicated as a literal because a shipped bundle cannot read its own source;
 * `checkDoc` (test helper) verifies the duplicate against the file.
 */
export interface ComponentDoc {
  /** `"Button"` */
  name: string;
  /** `"button"` */
  slug: string;
  group: ComponentGroup;
  /** At most two sentences, plain text. */
  description: string;
  /** Where the examples sit in their card: `center` at their own width (the default for compact groups: actions, status, media, typography, layout; fields and lists keep a stretched column), `fill` across the card (block-level components such as a diff or a document). */
  stage?: "center" | "fill";
  /** Live and self-contained: no showcase imports; renders at 40, 80 and 150 columns. */
  Demo: () => ReactElement;
  /**
   * Further examples. `source` is the text between `// #region variant: <title>` and
   * `// #endregion` in the doc module, duplicated like `source`.
   */
  variants?: { title: string; Demo: () => ReactElement; source?: string }[];
  props: { name: string; type: string; default?: string; description: string }[];
  renderProps: { name: string; type: string; description: string }[];
  /** The `data-*` attributes the root element emits. */
  dataAttributes: { name: string; description: string }[];
  keys: { key: string; action: string }[];
  a11y: { role: string; name: string; states: string[]; notes: string[] };
  /** Copyable code: the `#region demo` text of the doc module. */
  source: string;
  /**
   * Sub-components documented as sections of this page instead of pages of their own (`MenuItem`
   * under `Menu`). Only the registry sets it; a part has no parts.
   */
  parts?: readonly ComponentDoc[];
}

/** The marker lines `source` is cut between. */
export const DEMO_REGION = { start: "// #region demo", end: "// #endregion" } as const;

/** The start marker of a variant's region; it shares `DEMO_REGION.end`. */
export const variantRegionStart = (title: string): string => `// #region variant: ${title}`;
