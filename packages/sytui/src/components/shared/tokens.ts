/**
 * The theme token vocabulary of the default `className`s. A component default uses only these
 * names (`bg-primary`, `text-muted-foreground`, `border-border`, `ring-ring`, ...), never a
 * literal color, so one `@theme` re-skins every component:
 *
 * | token | used for |
 * |---|---|
 * | `background` / `foreground` | the page and its default text |
 * | `card` | a raised surface on the page: panels, example frames, code blocks |
 * | `primary` / `primary-foreground` | the main action, checked fills and selected tabs, and the text on them |
 * | `accent` / `accent-foreground` | the selected row or item of a list, table, tree or menu: a tint that leaves the row's own marks readable |
 * | `secondary` / `secondary-foreground` | a lower-emphasis action and the text on it |
 * | `muted` / `muted-foreground` | quiet surfaces (tracks, keycaps) and secondary text (descriptions) |
 * | `border` | outlines and separators |
 * | `ring` | the focus indicator colour (`text-ring`) |
 * | `destructive` / `destructive-foreground` | invalid state, error messages, and the text on them |
 * | `success` | added lines of a diff and other positive marks (`text-success`, tinted with `bg-success/6`) |
 * | `scrim` | the layer that dims the page behind a modal; its alpha is the dimming (`bg-scrim`) |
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
  "card",
  "primary",
  "primary-foreground",
  "accent",
  "accent-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "border",
  "ring",
  "destructive",
  "destructive-foreground",
  "success",
  "scrim",
] as const;

export type ComponentToken = (typeof COMPONENT_TOKENS)[number];

/** The dark default value of every token. */
export const DEFAULT_COMPONENT_THEME: Readonly<Record<`--color-${ComponentToken}`, string>> =
  Object.freeze({
    "--color-background": "#18181b",
    "--color-foreground": "#f4f4f5",
    "--color-card": "#222226",
    "--color-primary": "#5b5bf0",
    "--color-primary-foreground": "#ffffff",
    "--color-accent": "#2d2c63",
    "--color-accent-foreground": "#f4f4f5",
    "--color-secondary": "#34343a",
    "--color-secondary-foreground": "#f4f4f5",
    "--color-muted": "#2a2a2f",
    "--color-muted-foreground": "#b4b4bd",
    "--color-border": "#71717a",
    "--color-ring": "#a5b4fc",
    "--color-destructive": "#f87171",
    "--color-destructive-foreground": "#18181b",
    "--color-success": "#4ade80",
    "--color-scrim": "#000000cc",
  });

/** `@theme { ... }` CSS declaring every token, with `overrides` replacing default values. */
export function componentThemeCss(
  overrides: Readonly<Partial<Record<`--color-${ComponentToken}`, string>>> = {},
): string {
  const values = { ...DEFAULT_COMPONENT_THEME, ...overrides };
  const lines = Object.entries(values).map(([name, value]) => `  ${name}: ${value};`);
  return `@theme {\n${lines.join("\n")}\n}`;
}
