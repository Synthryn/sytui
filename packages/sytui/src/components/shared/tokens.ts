/**
 * The theme token vocabulary of the default `className`s. A component default uses only these
 * names (`bg-primary`, `text-muted-foreground`, `border-border`, `ring-ring`, ...), never a
 * literal color, so one `@theme` re-skins every component:
 *
 * | token | used for |
 * |---|---|
 * | `background` / `foreground` | the surface and its default text |
 * | `primary` / `primary-foreground` | the main action, selected and checked fills, and the text on them |
 * | `muted` / `muted-foreground` | quiet surfaces (tracks, keycaps) and secondary text (descriptions) |
 * | `border` | outlines and separators |
 * | `ring` | the focus indicator colour (`text-ring`) |
 * | `destructive` / `destructive-foreground` | invalid state, error messages, and the text on them |
 *
 * Focus is shown with `data-[focus-visible]:` text/background/underline utilities, not `ring-*` or
 * `outline-*`. Both paint on the cell route (a probe with `ring-1 ring-primary` tints the cells
 * around the box; `outline outline-primary` draws a box-drawing frame outside it), but they paint
 * outside the border box, so a default ring would overlap the neighbours of a tight toolbar or
 * button row; an app with room around its controls can add them through `className`.
 *
 * Apps declare these in their `@theme` (`tailwind.theme` of `run`/`render`, plus a
 * `ThemeProvider` to swap values at runtime); `componentThemeCss()` is a ready dark default.
 */
export const COMPONENT_TOKENS = [
  "background",
  "foreground",
  "primary",
  "primary-foreground",
  "muted",
  "muted-foreground",
  "border",
  "ring",
  "destructive",
  "destructive-foreground",
] as const;

export type ComponentToken = (typeof COMPONENT_TOKENS)[number];

/** The dark default value of every token. */
export const DEFAULT_COMPONENT_THEME: Readonly<Record<`--color-${ComponentToken}`, string>> =
  Object.freeze({
    "--color-background": "#09090b",
    "--color-foreground": "#fafafa",
    "--color-primary": "#38bdf8",
    "--color-primary-foreground": "#082f49",
    "--color-muted": "#27272a",
    "--color-muted-foreground": "#a1a1aa",
    "--color-border": "#3f3f46",
    "--color-ring": "#38bdf8",
    "--color-destructive": "#ef4444",
    "--color-destructive-foreground": "#fafafa",
  });

/** `@theme { ... }` CSS declaring every token, with `overrides` replacing default values. */
export function componentThemeCss(
  overrides: Readonly<Partial<Record<`--color-${ComponentToken}`, string>>> = {},
): string {
  const values = { ...DEFAULT_COMPONENT_THEME, ...overrides };
  const lines = Object.entries(values).map(([name, value]) => `  ${name}: ${value};`);
  return `@theme {\n${lines.join("\n")}\n}`;
}
