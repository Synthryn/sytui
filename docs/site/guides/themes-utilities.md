# Themes and utilities

## Name terminal styling semantically

Use `defineTheme` for semantic tokens and `cx` for conditional utility
composition. A token can be a terminal name or a truecolor `#RRGGBB` value;
keep the token name semantic so the host can lower it for the active terminal.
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
  colorDepth: "truecolor",
  tokens: {
    surface: "#101827",
    text: "#f8fafc",
    muted: "#94a3b8",
    accent: "#22d3ee",
  },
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

## Start from a built-in preset

The UI package ships four terminal-native presets: `dark`, `light`,
`high-contrast`, and `distinctive`. `UI_THEME_PRESET_NAMES` gives selectors a
stable order, while `UI_THEME_PRESETS` maps each name to its immutable theme.
Select a base palette, spread it into `defineTheme`, and override only the
semantic values your application needs:

```ts
import { defineTheme } from "sytui";
import { UI_THEME_PRESET_NAMES, UI_THEME_PRESETS } from "sytui/ui";

type PresetName = (typeof UI_THEME_PRESET_NAMES)[number];
const selectedName: PresetName = "distinctive";
const preset = UI_THEME_PRESETS[selectedName];

const theme = defineTheme({
  ...preset,
  id: "console-theme",
  tokens: {
    ...preset.tokens,
    brand: "truecolor:ff4f8b",
  },
});

void theme;
```

The spread preserves the preset's recipes, aliases, and glyph fallbacks;
putting `tokens` later replaces just the selected semantic roles. Use the same
token names in `className` utilities, so changing from `dark` to `light`,
`high-contrast`, or `distinctive` does not require browser CSS or a second
component tree. These presets are starting palettes for terminal cells, not
DOM themes; the host still negotiates color depth and no-color behavior.

## Let the host lower color depth

Theme colors are authored once at their strongest useful representation. At
render time, the host's resolved `styleEnvironment.colorDepth` selects the
strongest representation the terminal can emit:

| Resolved color depth | Lowering of `#22d3ee`                                         |
| -------------------- | ------------------------------------------------------------- |
| `truecolor`          | Preserve the truecolor value.                                 |
| `ansi256`            | Use the nearest xterm-256 palette entry.                      |
| `ansi16`             | Use the nearest ANSI16 color name.                            |
| `monochrome`         | Use the terminal default color; state emphasis still applies. |

The negotiated ladder is `truecolor → ansi256 → ansi16 → monochrome`; the
renderer lowers directly to the active route rather than emitting intermediate
escape sequences.

Lowering happens after semantic token resolution, so a single `fg-accent`,
`bg-accent`, or `border-accent` utility works on every route. A theme token
cannot upgrade a route that the host resolved as no-color, and applications
should not duplicate their semantic palette with depth-specific classes.

`colorDepth` on a theme is the fallback used when no environment depth is
provided. The host-resolved snapshot is authoritative for a running app:

```ts
import type { SytuiApp } from "sytui";

function reportStyleEnvironment(app: SytuiApp<unknown>) {
  const { colorDepth, noColor, ascii } = app.styleEnvironment;
  return { colorDepth, noColor, ascii };
}

void reportStyleEnvironment;
```

`NO_COLOR` has precedence over color hints: an unset or empty value makes no
request, while any non-empty value—including `0` and `false`—requests
no-color. On an otherwise interactive TTY this resolves to
`noColor: true`, `ascii: true`, and `colorDepth: "monochrome"`. Non-TTY output
and `TERM=dumb` also use the plain profile. See [style environment and
no-color negotiation](../concepts/terminal-model.md#style-environment-and-no-color-negotiation)
for the complete host decision and [`app.styleEnvironment`](../concepts/lifecycle.md)
for the public read-only snapshot.

## Map a Tailwind variable into a semantic token

The bounded Tailwind route can supply the same semantic palette. Put an
application override later in the `@theme` source, read the winning variable,
then map it to the token used by the component utilities:

```ts
import { compileTailwindUtilities, parseTailwindTheme } from "@sytui/core";
import { defineTheme } from "sytui";

const tailwind = parseTailwindTheme(`
  @theme {
    --color-console-accent: #22d3ee;
  }
  @theme {
    --color-console-accent: #fbbf24;
  }
`);
if (!tailwind.ok) throw new Error(tailwind.error.code);

const accent = tailwind.value.resolve("color", "console-accent");
if (accent === null) throw new Error("missing console accent");

const theme = defineTheme({
  id: "console-tailwind",
  mode: "dark",
  colorDepth: "truecolor",
  tokens: { accent },
  glyphs: {},
});
const utility = compileTailwindUtilities("text-console-accent", tailwind.value);
if (!utility.ok) throw new Error(utility.error.code);

void theme;
void utility;
```

The second `@theme` declaration wins by source order. Tailwind variables feed
the bounded compatibility compiler; they do not add browser font metrics,
layout, or plugin execution to the terminal renderer. For the full migration
boundary, see the [Tailwind/CSS guide](tailwind-css-migration.md).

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
