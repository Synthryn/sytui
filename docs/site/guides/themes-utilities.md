# Themes and utilities

## Choose a semantic token vocabulary

The default TypeScript theme declares these semantic tokens. The value in the
second column is the default dark-profile terminal color before the host lowers
it for the active route; adaptive light mode supplies its own branch values:

| Token       | Default dark-profile terminal color |
| ----------- | ----------------------------------- |
| `default`   | `default`                           |
| `canvas`    | `default`                           |
| `surface`   | `black`                             |
| `raised`    | `blue`                              |
| `text`      | `white`                             |
| `muted`     | `cyan`                              |
| `heading`   | `white`                             |
| `accent`    | `cyan`                              |
| `focus`     | `yellow`                            |
| `selection` | `blue`                              |
| `border`    | `blue`                              |
| `success`   | `green`                             |
| `warning`   | `yellow`                            |
| `danger`    | `red`                               |

`brand` is not a default token. All four UI presets declare it, and an
application can add or override it. Keep these names in `className` values:
`fg-TOKEN`, `bg-TOKEN`, and `border-TOKEN` resolve semantic paint without
coupling a component to one terminal palette.

The Rust class runtime also seeds its default theme with the Tailwind palette
colors, such as `red-500` and `sky-50`, as opaque truecolor values; the
TypeScript compiler lowers the same names to the same literals. Application
tokens can override these by name. Gradient stops (`from-`, `via-`, `to-`)
resolve palette names the same way in both compilers. Slash-alpha forms such as
`red-500/50` are not supported as gradient stops.

Unshaded color names follow one rule in every namespace (`bg-`, `text-`,
`fg-`, `border-`, and gradient stops), in both compilers. Tailwind defines
only `black`, `white`, `transparent`, `current`, and `inherit` without a shade;
`black` and `white` are terminal slots. SyTUI additionally binds `red`, `green`,
`yellow`, `blue`, `magenta`, `cyan`, and `gray` (ANSI16 bright black) to their
terminal slot, so `bg-blue` follows the terminal's palette and is lowered by
the negotiated color depth. Use a shaded name (`bg-blue-500`) or an arbitrary
value (`bg-[#0000ff]`) for a fixed truecolor. Other CSS names such as `fuchsia`
are truecolor.

## Inherit a parent background

`bg-inherit` and CSS `background-color: inherit` (in inline CSS or a matched
stylesheet rule) follow CSS semantics: the element paints its parent's computed
background. The compiler records the intent and the Rust paint pass resolves it
against the retained parent chain on every frame, so a parent style change or a
reparent recolors the child without recompiling it.

| Parent background                                    | The inheriting element paints                                  |
| ---------------------------------------------------- | -------------------------------------------------------------- |
| A color, such as `bg-blue-500`                       | That color as an opaque fill that covers whatever is beneath.  |
| The terminal default (`bg-default`)                  | An opaque terminal-default fill that also covers the underlay. |
| Absent, `bg-transparent`, or the low-level `inherit` | Nothing: the fill stays nonopaque and the underlay shows.      |
| No parent (the root)                                 | CSS's initial `transparent`: nonopaque.                        |

An element that inherits from a parent that itself inherits uses the nearest
ancestor that does not. Under `NO_COLOR` a colored parent lowers to the explicit
terminal default, which is still an opaque fill, so the child inherits that
default and still covers the underlay. A later `bg-*` utility or inline color
overrides `bg-inherit` by source order. Only `background-color` inherits: `text-inherit` and `border-inherit` are
not supported.

The typed `style.paint.background: "inherit"` value is the unchanged low-level
marker that only preserves a nonopaque underlay. It does not read the parent's
color, so use `bg-inherit` when you want the parent's fill.

## Name terminal styling semantically

Use `defineTheme` for semantic tokens and `cx` for conditional utility
composition. Start from a built-in preset so public app themes keep every
required semantic role, including `focus` and `selection`, when you override
palette values. UI presets alias `accent` to `brand`, so override `brand` to
change the accent color. A token can be a terminal name or a truecolor `#RRGGBB` value;
keep the token name semantic so the host can lower it for the active terminal.
The compiler lowers this bounded vocabulary to terminal layout and paint. It is
not a DOM or browser CSS runtime, but the separate Tailwind/CSS compatibility
boundary can parse selected v4 theme, utility, and declaration inputs with
explicit diagnostics.

For accepted font weights, families, and sizes—and their current cell-only text
behavior—see [typography, graphics, and cell fallbacks](typography-graphics.md).

These TSX examples require project-level `jsxImportSource: "@sytui/react"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { Panel, Text } from "@sytui/react";
import { cx, defineTheme } from "sytui";
import { UI_THEME_PRESETS } from "sytui/ui";

const preset = UI_THEME_PRESETS.dark;
const theme = defineTheme({
  ...preset,
  id: "console",
  tokens: {
    ...preset.tokens,
    surface: "#101827",
    text: "#f8fafc",
    muted: "#94a3b8",
    brand: "#22d3ee",
  },
});

const card = (
  <Panel
    className={cx(
      "col gap-1 p-2 bg-surface border-accent",
      "focus-within:border-accent",
      "@compact:p-1",
    )}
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

## Declare or override tokens

Use a preset as a base when a component should retain first-party recipes, then
add or replace only application-owned roles. The spread is intentional:
`tokens` later in the object overrides matching names without dropping the
remaining preset values.

```ts
import { defineTheme } from "sytui";
import { UI_THEME_PRESETS } from "sytui/ui";

const theme = defineTheme({
  ...UI_THEME_PRESETS.dark,
  id: "console",
  tokens: {
    ...UI_THEME_PRESETS.dark.tokens,
    brand: "#ff4f8b",
  },
});

void theme;
```

The active theme must declare every custom name used by a paint utility. For
example, `fg-brand`, `bg-brand`, and `border-brand` are valid with the theme
above. An undeclared name is an input error, not a request to read an
environment variable: the exact remedy is **declare the paint value in the
active theme and retry**.

For a visible cell border, author both its width and color, for example
`className={cx("border border-brand")}`. On the cell route a one-cell side is
drawn with box-drawing lines in the border color over the box's own background;
`rounded` (any non-zero radius) switches the corners to `╭ ╮ ╰ ╯`. Wider sides
paint solid colored edge cells. Borders stay within the solved border box,
respect ancestor/viewport clipping, and clear when the width becomes zero. A
width without a color reserves layout space but stays transparent; a color
alone does not add a cell outline. Pixel-rounded corners belong to a separately
qualified graphics route.

Use the same semantic roles on distinct surfaces instead of duplicating a
palette in each component:

```tsx
import { Panel, Text } from "@sytui/react";

const surfaces = (
  <Panel className="col gap-1 p-1 bg-canvas" label="screen">
    <Panel className="col gap-1 p-1 bg-surface border-border" label="status">
      <Text className="fg-heading bold" text="connected" />
    </Panel>
    <Panel className="col gap-1 p-1 bg-raised border-accent" label="details">
      <Text className="fg-text" text="watching terminal capabilities" />
    </Panel>
    <Panel className="col gap-1 p-1 bg-surface border-danger" label="warning">
      <Text className="fg-danger" text="check the route" />
    </Panel>
  </Panel>
);

void surfaces;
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
component tree. Choose `dark` for a dark terminal baseline, `light` for a light
background, `high-contrast` when state must remain maximally distinct, or
`distinctive` for the alternate palette and glyphs. These presets are starting
palettes for terminal cells, not DOM themes;
the host still negotiates color depth and no-color behavior.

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

`colorDepth` on a theme is only a fallback. A non-headless native observation
captured by the host is authoritative before the first frame, and the
host-resolved snapshot is authoritative for a running app:

```ts
import type { SytuiApp } from "sytui";

function reportStyleEnvironment(app: SytuiApp<unknown>) {
  const { colorDepth, noColor, ascii } = app.styleEnvironment;
  return { colorDepth, noColor, ascii };
}

void reportStyleEnvironment;
```

An explicit `styleEnvironment` request can only narrow observed capability; it
cannot claim a deeper color route than the host proved. A route-scoped color
witness is accepted only when its route matches the selected route. Headless
observation is useful for dimensions and lifecycle, but does not prove color;
its color evidence is `Unknown` (unproven) until the host observes it, so the
renderer keeps a safe monochrome fallback.

`NO_COLOR` is absolute: an unset or empty value makes no request, while
any non-empty value—including `0` and `false`—forces `noColor: true`,
`ascii: true`, and `colorDepth: "monochrome"`. Non-TTY output and `TERM=dumb`
also use the plain profile. `COLORTERM` and `TERM` are hints for an otherwise
unobserved route, not switches that override native truth. Do not set them to
force a color mode. See [style environment and no-color
negotiation](../concepts/terminal-model.md#style-environment-and-no-color-negotiation)
for the complete host decision and
[`app.styleEnvironment`](../concepts/lifecycle.md) for the public read-only
snapshot.

When no native observation is available, validated route evidence may select a
color floor: `COLORTERM=truecolor` or `24bit` requests truecolor, `TERM`
containing `256color` requests ANSI256, and other validated color TTYs use
ANSI16. The request remains bounded by the selected route and any matching
physical capability evidence; unknown or malformed evidence uses plain
monochrome.

### Safe SGR diagnostic checklist

When a color report looks wrong, check the resolved profile before changing
configuration:

1. Read `app.styleEnvironment`; do not infer capability from an emulator name
   or treat `$TERM`/`$COLORTERM` as proof.
2. Check whether `NO_COLOR` is non-empty. `NO_COLOR=0` and `NO_COLOR=false`
   still win over `TERM`, `COLORTERM`, and the theme's `colorDepth`.
3. Print ambient values with shell quoting, not escape interpretation:

   ```sh
   printf 'TERM=%q\nCOLORTERM=%q\n' "${TERM-}" "${COLORTERM-}"
   if [ -n "${NO_COLOR-}" ]; then printf 'NO_COLOR=present\n'; else printf 'NO_COLOR=unset\n'; fi
   ```

4. If you need to inspect emitted SGR, use a bounded foreground-only probe and
   reset every span. Avoid cursor, OSC, APC, and device-control sequences:

   ```sh
   printf '\033[31mansi16\033[0m \033[38;5;45mansi256\033[0m \033[38;2;34;211;238mtruecolor\033[0m\n'
   ```

   Pipe the probe to `cat -v` when checking bytes rather than terminal pixels.
   The probe bypasses SyTUI; it does not override `NO_COLOR` in the app.

## Render a 120x20 visual recipe

This uses only public packages and the same semantic surfaces above. It checks
three distinct surfaces at both 120 and 20 columns, then prints each
deterministic cell capture. The renderer still resolves the preset through its
host environment:

```tsx
import { Panel, Stack, Text, createRoot } from "@sytui/react";
import assert from "node:assert/strict";
import { renderComponent } from "@sytui/testing";
import { UI_THEME_PRESETS } from "sytui/ui";

for (const columns of [120, 20]) {
  const root = createRoot();
  root.render(
    <Stack className="col gap-1 p-1 bg-canvas" direction="column" label="theme preview">
      <Panel className="col gap-1 p-1 bg-surface border-border" label="status">
        <Text className="fg-heading bold" text="status: connected" />
        <Text className="fg-muted" text="surface / raised / warning" />
      </Panel>
      <Panel className="col gap-1 p-1 bg-raised border-accent" label="details">
        <Text className="fg-brand" text="details: distinctive brand" />
      </Panel>
      <Panel className="col gap-1 p-1 bg-surface border-danger" label="warning">
        <Text className="fg-danger" text="warning: semantic colors lower safely" />
      </Panel>
    </Stack>,
  );
  const renderer = renderComponent(root, {
    actionRegistry: root.actionRegistry,
    theme: UI_THEME_PRESETS.distinctive,
    viewport: { columns, rows: 20 },
  });

  try {
    assert.equal(renderer.output.frame.columns, columns);
    assert.equal(renderer.output.frame.rows, 20);
    for (const role of ["status", "details", "warning"]) {
      assert.ok(renderer.screen.getByRole("region", { name: role }));
    }
    process.stdout.write(`${renderer.screen.captureText()}\n`);
  } finally {
    renderer.dispose();
  }
}
```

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
