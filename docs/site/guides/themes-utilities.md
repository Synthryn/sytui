# Themes and utilities

## Name terminal styling semantically

Use `defineTheme` for tokens and `cx` for conditional utility composition.
The compiler lowers this bounded vocabulary to terminal layout and paint; it
does not load Tailwind or parse browser CSS.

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

Use `row`, `col`, `gap-N`, `p-N`, `w-N`, `h-N`, `overflow-*`, `fg-TOKEN`,
`bg-TOKEN`, `border-TOKEN`, and emphasis utilities such as `bold` or `dim`.
State prefixes include `focus:`, `focus-within:`, `selected:`, `active:`, and
`disabled:`; capability prefixes include `mono:`, `ansi256:`, `truecolor:`,
`mouse:`, and `reduced-motion:`. A named `@condition:` requires that condition
on the style object.

Terminal caveats:

- `TOKEN` must be a declared theme token or alias; unknown utilities and alias
  cycles fail at the public boundary instead of being silently ignored.
- Semantic tokens let the host resolve ANSI or monochrome output. Keep focus,
  selected, loading, and disabled cues visible without colour.
- Full Tailwind, arbitrary CSS selectors, plugins, and browser cascade support
  are not part of this contract.

See [Reference](../reference/index.md) for the public boundary. The complete
utility vocabulary is in `packages/sytui/docs/api.md` in the checkout.
