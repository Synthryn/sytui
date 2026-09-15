# @sytui/jsx

Owns SyTUI's native TSX authoring runtime and framework-neutral element values.
It does not require React, Preact, a DOM, or a terminal handle.

Use `jsxImportSource: "@sytui/jsx"` or import the runtime subpaths directly:

- `@sytui/jsx/jsx-runtime` for production TSX
- `@sytui/jsx/jsx-dev-runtime` for development TSX

`UIElement` values are immutable, bounded semantic descriptions.
`lowerSemanticTree` turns a tree into a validated `SceneSnapshot` for the native
component reconciler; the native bridge owns layout, frame construction, and
terminal output. `mount` subscribes to an `AppSource`, tracks complete
revisions, and exposes only semantic `NodeHandle` requests for focus, scroll,
measurement, and commands. No DOM, framework object, or terminal handle
crosses this package.

Interactive props use explicit semantic `bindings`: every action carries both
keyboard routes and pointer routes. Callback functions are not serialized into
terminal props; register them in a `UIActionRegistry` and dispatch a committed
scene input so keyboard and pointer routes resolve to the same command handler.
Adapters that temporarily own a shared command should use
`registry.registerLease(commandId, handler)`. The returned opaque lease releases
only that registration, so layered owners can tear down in either order while
the newest live lease or direct registration remains active. Lease counts are
bounded by `maxLeases`; direct `register` and `unregister` calls remain the
application-owned replacement boundary.

Mount a bounded `@sytui/core` custom surface with `mountCustomSurface`. The
surface remains viewport-aware, while a native-admitted snapshot becomes
ordinary semantic rows with measured styles, owners, fallback text, and paired
keyboard/primary-pointer routes. Supply the host's native admission callback;
an unadmitted render descriptor stays on its fallback path instead of being
projected directly:

```ts
import { mountCustomSurface } from "@sytui/jsx";

const telemetry = mountCustomSurface(surface, regions, {
  hitBindings: {
    "region-a": { commandId: "region.select.a", title: "Inspect region A" },
  },
});
```

The host supplies `nativeAdmission` with its loaded Rust renderer when visual
entries are available; without it, the descriptor remains fallback-only.

The render callback receives the live viewport on each projection, including
the selected Unicode profile and bounded clip/origin. Supply `fallback` when
the surface has no visual entries or has been disposed; its accessible summary
remains on the mounted custom-surface node.

Typed theme helpers are re-exported from `@sytui/core`, so a JSX author can use
the same canonical compiler and semantic references:

```ts
import { createThemeProvider, cx, defineTheme, Text, jsx } from "@sytui/jsx";
import { DEFAULT_THEME } from "@sytui/core";

const provider = createThemeProvider(defineTheme({ ...DEFAULT_THEME, id: "app-theme" }));
const title = jsx(Text, {
  glyph: provider.glyph("selection"),
  style: { paint: { foreground: provider.token("accent") } },
});
```

## Tailwind-like styles

SyTUI accepts a bounded utility vocabulary inspired by Tailwind, without a
Tailwind or CSS runtime. `className` is the short form for utility tokens and
uses a plain `string` boundary so arbitrary, long, dynamic, and theme-authored
values stay fast to typecheck; runtime compilation remains authoritative for
the supported utility vocabulary. `style.utilities` remains available when a
style object is more convenient. Use `cx` when a component needs conditional
or nested utility groups; it joins bounded text and preserves a branded
composition for the canonical compiler:

```ts
import { cx, Text } from "@sytui/jsx";

const status = Text({
  text: "connected",
  className: cx("row gap-1", online && "fg-success", ["p-1", "bg-surface"]),
});
```

`StyleClassName` and `StyleClassNameForTheme` remain exported as string aliases
for source compatibility with existing wrappers. They do not expand a closed
utility union at the direct prop boundary; runtime compilation remains the
source of truth for utility, token, and alias validation. Use `cx` when a
component needs conditional or nested utility groups. A call with a statically
non-whitespace literal first value returns a non-optional branded class name;
calls made only from conditional values remain optional.

When both are present, `className` utilities are applied first and
`style.utilities` utilities second. Both forms are lowered by the same core
compiler before semantic admission, so a utility style and its typed equivalent
produce the same semantic style:

```ts
const utilityTitle = jsx(Text, {
  className: cx("row gap-1", "fg-heading", "bold"),
  text: "SyTUI",
});

const composedTitle = jsx(Text, {
  style: {
    conditions: ["compact"],
    recipe: "heading",
    utilities: "p-1",
    variant: { paint: { emphasis: ["underline"] } },
  },
  text: "SyTUI",
});
```

Recipes hold reusable base styles and state or capability variants. Themes
also declare custom color tokens and utility aliases; `createThemeProvider`
keeps token and glyph names typed for component authors:

```ts
const theme = defineTheme({
  ...DEFAULT_THEME,
  id: "app-theme",
  tokens: { ...DEFAULT_THEME.tokens, brand: "truecolor:5b8cff" },
  utilityAliases: { card: "col gap-1 p-2 bg-surface border-border" },
  recipes: {
    button: {
      base: { paint: { background: "surface" } },
      variants: [
        { when: { state: { focus: true } }, style: { paint: { background: "focus" } } },
        {
          when: { capabilities: { colorDepth: "ansi256" } },
          style: { paint: { foreground: "brand" } },
        },
      ],
    },
  },
});
const provider = createThemeProvider(theme);
const card = jsx(Text, {
  className: cx("card"),
  style: {
    recipe: "button",
    paint: { foreground: provider.token("brand") },
  },
});
```

Library wrappers can specialize style metadata to a literal theme. Direct
`className` props remain plain strings through `UICommonPropsForTheme`, and the
exported `StyleClassNameForTheme` alias remains available for compatibility.
`UIStyleForTheme` keeps recipe metadata specialized while utility arrays remain
runtime-validated strings:

```ts
import { Text, type TextProps } from "@sytui/jsx";
import type {
  UICommonPropsForTheme,
  UIComponentForTheme,
  UIPropsForTheme,
  StyleClassNameForTheme,
  UIStyleForTheme,
} from "@sytui/jsx";

type AppProps = UICommonPropsForTheme<typeof theme>;
const dynamicClassName: AppProps["className"] = `card theme-${theme.id}`;
const className: StyleClassNameForTheme<typeof theme> = `card theme-${theme.id}`;
const cardStyle: UIStyleForTheme<typeof theme> = {
  recipe: "button",
  utilities: ["card", "hover:card"],
};

// Catalogue components stay runtime-neutral; bind one to the app vocabulary
// explicitly when a wrapper should accept custom classes.
type AppTextProps = UIPropsForTheme<TextProps, typeof theme>;
const AppText: UIComponentForTheme<typeof Text, typeof theme> = (props: AppTextProps) =>
  Text(props as TextProps);
```

The style object is a closed contract. Unknown style keys, malformed values,
and unknown utility tokens are rejected at the JSX boundary instead of silently
becoming CSS or being ignored. Capability-dependent utilities only apply when
the renderer supports them; unmatched recipe variants are skipped. Direct
`className` values accept strings at the TypeScript boundary, while runtime
compilation still validates utility text and never creates an arbitrary CSS
cascade.

Component calls keep their declared prop shape when values come from a
variable as well as an object literal. Custom components can opt into the
same check with `UIComponent<Props>`; unknown keys become a type error instead
of silently disappearing during normalization. Low-level `createElement`
remains intentionally open for bounded extension records, so integrations can
preserve namespaced metadata without widening catalogue component props.

Pass `theme` and `styleEnvironment` to `lowerSemanticTree` when semantic
lowering needs a non-default theme, ASCII glyphs, or `NO_COLOR` behavior.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
