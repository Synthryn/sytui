# Themes and utilities

## Name terminal styling semantically

Use `defineTheme` for tokens and `cx` for conditional utility composition.
The compiler lowers this bounded vocabulary to terminal layout and paint. It is
not a DOM or browser CSS runtime, but the separate Tailwind/CSS compatibility
boundary can parse selected v4 theme, utility, and declaration inputs with
explicit diagnostics.

```tsx
/** @jsxImportSource sytui */

import { cx, defineTheme } from "sytui";
import { Panel, Text } from "sytui/ui";

const theme = defineTheme({
  id: "console",
  mode: "dark",
  colorDepth: "ansi256",
  tokens: { surface: "black", text: "white", accent: "cyan" },
  utilityAliases: { card: "col gap-1 p-2 bg-surface border-accent" },
  glyphs: {},
});

const card = (
  <Panel
    className={cx("card", "focus-within:border-accent", "@compact:p-1")}
    style={{ conditions: ["compact"] }}
    label="status"
  >
    <Text className="fg-accent bold" text="ready" />
    <Text className="fg-text truncate" text="terminal status" />
  </Panel>
);

void theme;
void card;
```

Validate the public style contract through the package checks:

```sh
npm run build:styles
npm run format:check
```

Use `row`, `col`, `gap-N`, directional padding (`p-N`, `px-N`, `py-N`,
`pt-N`, `pr-N`, `pb-N`, `pl-N`, `pbs-N`, and `pbe-N`), `w-N`, `h-N`,
`w-full`, `h-full`, and `overflow-clip`, `overflow-hidden`, `overflow-scroll`,
or `overflow-visible`. Alignment utilities include `justify-start` through
`justify-evenly` and `items-start`, `items-center`, `items-end`, or
`items-stretch`. Bounded paint utilities include `opacity-N`, `rounded`,
`rounded-N`, and named `rounded-sm` through `rounded-full` forms, plus
`fg-TOKEN`, `bg-TOKEN`, and `border-TOKEN`; emphasis utilities include `bold`
`font-bold`, `italic`, and `underline`; text alignment utilities include
`text-left`, `text-center`, `text-right`, `text-start`, and `text-end`. State
prefixes include `focus:`,
`focus-within:`, `selected:`, `active:`, and `disabled:`; capability prefixes
include `mono:`, `ansi256:`, `truecolor:`, `mouse:`, and `reduced-motion:`. A
named `@condition:` requires that condition on the style object.

Terminal caveats:

- `TOKEN` must be a declared theme token or alias; unknown utilities and alias
  cycles fail at the public boundary instead of being silently ignored.
- Semantic tokens let the host resolve ANSI or monochrome output. Keep focus,
  selected, loading, and disabled cues visible without colour.
- Interactive catalogue recipes combine the selection background with the focus
  border while pressed and add an underline in monochrome; hover, focus, and
  selected remain separate cues.
- Full browser DOM/layout behavior, arbitrary selectors, and unregistered
  plugins are not part of this contract. For a bounded migration, see the
  [Tailwind/CSS guide](tailwind-css-migration.md) and the [generated support
  reference](../reference/tailwind-compatibility.md).

Next: add a theme preset only when the application needs a second palette;
keep one semantic token vocabulary across both.
