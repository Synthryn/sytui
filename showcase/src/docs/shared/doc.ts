import type { ReactElement } from "react";
import type { StateAxes } from "./axes.ts";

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
 * The default export of a component's `<name>.doc.tsx`. `source` repeats the text between
 * `// #region demo` and `// #endregion` as a literal, because a shipped bundle cannot read its own
 * source; `checkDoc` verifies the two match.
 */
export interface ComponentDoc {
  name: string;
  slug: string;
  group: ComponentGroup;
  /** At most two sentences, plain text. */
  description: string;
  /** `center`: at its own width in the middle. `wide`: a card's width in the middle. `fill`: across the stage. */
  stage?: "center" | "wide" | "fill";
  /** Live and self-contained: no showcase imports; renders at 40, 80 and 150 columns. */
  Demo: () => ReactElement;
  /** A variant's `source` mirrors its `// #region variant: <title>` block. */
  variants?: { title: string; Demo: () => ReactElement; source?: string }[];
  /** Every row, size and state of the component; the page draws the whole product. */
  axes?: StateAxes;
  props: { name: string; type: string; default?: string; description: string }[];
  renderProps: { name: string; type: string; description: string }[];
  dataAttributes: { name: string; description: string }[];
  keys: { key: string; action: string }[];
  a11y: { role: string; name: string; states: string[]; notes: string[] };
  source: string;
  /**
   * The lines a copied sample declares a name by, for names the page defines outside
   * its `#region` blocks.
   */
  given?: Readonly<Record<string, string>>;
  /** Sub-components shown as sections of this page (`MenuItem` under `Menu`), set by the registry. */
  parts?: readonly ComponentDoc[];
}

export const DEMO_REGION = { start: "// #region demo", end: "// #endregion" } as const;

export const variantRegionStart = (title: string): string => `// #region variant: ${title}`;
