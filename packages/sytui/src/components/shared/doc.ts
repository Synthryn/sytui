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
 * What a component ships for the showcase: a module `<name>.doc.ts` default-exports one.
 * Components are `.ts` files written with `createElement` (the package build compiles only `src/**\/*.ts`),
 * so `source` is that code, not JSX. It is the text between `// #region demo` and `// #endregion` in the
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
  /** Live and self-contained: no showcase imports; renders at 40, 80 and 150 columns. */
  Demo: () => ReactElement;
  variants?: { title: string; Demo: () => ReactElement }[];
  props: { name: string; type: string; default?: string; description: string }[];
  renderProps: { name: string; type: string; description: string }[];
  /** The `data-*` attributes the root element emits. */
  dataAttributes: { name: string; description: string }[];
  keys: { key: string; action: string }[];
  a11y: { role: string; name: string; states: string[]; notes: string[] };
  /** Copyable code: the `#region demo` text of the doc module. */
  source: string;
}

/** The marker lines `source` is cut between. */
export const DEMO_REGION = { start: "// #region demo", end: "// #endregion" } as const;
