# Migrate Tailwind and CSS styling

SyTUI is a useful destination for a Tailwind v4 application when the product
is becoming a terminal app. Keep the state, commands, and content model. Move
the view to `sytui/ui`, then let the style boundary decide which parts of the
old stylesheet have a deterministic terminal meaning.

This is a bounded migration, not browser compatibility. SyTUI does not create
a DOM, run a browser layout engine, load a stylesheet through a browser, or
promise CSS pixels, fonts, animations, or arbitrary selectors. It does accept
selected Tailwind-like utilities and a bounded CSS input contract; unsupported
semantics produce a stable diagnostic instead of disappearing.

Treat this as a design migration, not a drop-in browser renderer. Replace
browser tags and event props with catalogue components and semantic commands;
replace CSS pixels and selector assumptions with terminal-cell layout and
explicit state or capability evidence.

## The short answer

| Existing input                   | SyTUI migration route                                                                                 | What to expect                                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `className="..."` on a component | Keep it when the classes are in the [compatibility reference](../reference/tailwind-compatibility.md) | Typed class names and runtime validation lower to cell layout, paint, or state.                               |
| A component's `style` object     | Keep the intent and express it as typed layout, paint, interaction, or conditions                     | The public `sytui` facade owns the application boundary; use semantic theme tokens instead of browser values. |
| CSS declaration text             | Pass a bounded declaration string through the core style adapter                                      | This is declarations, not a browser stylesheet. Values are parsed and bounded.                                |
| A serialized CSS style snapshot  | Pass a JSON string, not a live object or proxy                                                        | The snapshot adapter parses data properties and preserves source order.                                       |
| A stylesheet                     | Parse it, match rules in the owning adapter, then pass matched rules                                  | SyTUI never guesses which selector matches a node.                                                            |
| `@theme` or `@utility`           | Parse the bounded Tailwind v4 theme and custom utility forms                                          | Registered values use the same typed compiler; plugins are not arbitrary code execution.                      |
| DOM event handlers               | Give a catalogue control a `commandId` and register one application action                            | Keyboard and pointer routes can share the same semantic command.                                              |
| `group-*` or `peer-*` selectors  | Use explicit state in `cx`, or provide relationship evidence in a lower-level compiler owner          | Ordinary JSX does not infer ancestor or preceding-sibling relationships from nesting or source order.         |

Start with the public component path:

These TSX examples require project-level `jsxImportSource: "@sytui/react"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { Panel, Text } from "@sytui/react";
import { cx } from "sytui";

export function StatusCard() {
  return (
    <Panel
      className={cx("col gap-1 p-2 bg-surface border-border", "@compact:p-1")}
      style={{ conditions: ["compact"] }}
      label="status"
    >
      <Text className="fg-accent bold" text="ready" />
      <Text className="fg-muted truncate" text="terminal status" />
    </Panel>
  );
}
```

`className` is a typed, Tailwind-like vocabulary - not the Tailwind runtime.
`cx` composes conditional values without manufacturing an unbounded CSS
selector language. `style.utilities` is the equivalent array-or-string form
when a typed style object is more convenient. When both are present, class
utilities are compiled first and `style.utilities` second.
These web-to-terminal boundaries do not change the supported cascade: preserve
the documented utility, matched stylesheet, typed style, and inline CSS order
when resolving an override.

## A staged migration

1. **Inventory the source.** Search TSX for `className`, inline `style`, CSS
   declaration strings, snapshots, and stylesheet imports. Keep the six
   representative examples in the [fixture corpus](#the-six-migration-fixtures)
   as a smoke sample.
2. **Move the component boundary.** Replace browser tags with catalogue
   components, preserve labels and commands, and keep application state
   caller-owned. Replace DOM callbacks with a `commandId` and one action
   handler; do not translate a CSS selector into a guessed scene ID.
3. **Resolve each class.** Search the generated [compatibility reference](../reference/tailwind-compatibility.md).
   `exact-cell` is portable terminal output; `approximated-cell-fallback`
   requires an explicit degradation decision; `semantic-only` needs state or
   capability evidence; `unsupported` needs a replacement or a visible
   diagnostic.
4. **Move theme data.** Convert colors and spacing that have terminal meaning
   to semantic theme tokens. Parse Tailwind v4 `@theme` and `@utility` blocks
   only when the bounded core contract is the right integration boundary.
5. **Prove narrow and degraded routes.** Test 20, 40, 80, and 120 columns,
   monochrome/ANSI output, and a rich-capable route separately. A green local
   render is not evidence that a browser-only class is supported.

## Author relationships instead of browser selectors

Tailwind's `group-*` and `peer-*` variants describe relationships in a DOM.
Ordinary `sytui/ui` JSX lowers each element independently and does not infer
those predicates from a parent wrapper or sibling order. A relationship-aware
lower-level compiler can evaluate stateful forms such as `group-hover:` and
`peer-checked:` when its owner supplies explicit `group` or `peer` evidence;
the ordinary JSX `className` route has no such evidence source.
Selector-shaped forms such as `group-[.expanded]:` and `peer-[.checked]:` stay
unsupported; use explicit state instead.

For ordinary JSX, make the relationship part of caller-owned state and compose
a supported class explicitly:

```tsx
import { Button, Panel, Text } from "@sytui/react";
import { cx } from "sytui";

function Details({ open }: { open: boolean }) {
  return (
    <Panel className={cx("col gap-1 p-1", open && "bg-raised")} label="details">
      <Button commandId="details.toggle" label={open ? "Hide details" : "Show details"}>
        {open ? "Hide" : "Show"}
      </Button>
      <Text className={cx("fg-muted", open && "fg-accent")} text="Build details" />
    </Panel>
  );
}
```

If the style compiler is your boundary, pass the relationship witness instead
of expecting JSX nesting to supply it:

```ts
import { compileStyle } from "@sytui/core";

const result = compileStyle({
  utilities: "group-hover:bg-accent peer-checked:p-1",
  state: {
    group: { state: { hover: true } },
    peer: { state: { checked: true } },
  },
});
```

Keep the public JSX route on explicit state when that lower-level evidence is
not available. This preserves support for stateful relationship compilation
without claiming a browser selector engine.

## React uses the native semantic host

An existing React application can use the supported `@sytui/react` `0.0.0`
facade for component evaluation, hooks, and effect cleanup. It converts
supported primitives into SyTUI elements; it does not provide a DOM, browser
event model, browser layout engine, or direct terminal writer. The native host
still owns terminal-cell layout, semantic lowering, capability negotiation,
input routing, and lifecycle. The facade belongs to the exact-pinned private
SDK bundle; publication remains unauthorized. Use React `>=19.3.0 <20` and
`jsxImportSource: "@sytui/react"` for strict TSX.

## Five questions to answer before changing a class

### 1. Does `className` still mean what it meant in Tailwind?

Only for the bounded route. Layout utilities such as `row`, `col`, `gap-N`,
directional padding (`p-N`, `px-N`, `py-N`, `pt-N`, `pr-N`, `pb-N`, `pl-N`,
`pbs-N`, and `pbe-N`), `w-N`, `h-N`, `w-full`, `h-full`, and terminal overflow
have direct cell-oriented contracts. Terminal alignment (`justify-*` and
`items-*`), `font-bold`, and text alignment (`text-left`, `text-center`,
`text-right`, `text-start`, and `text-end`) also have direct cell-oriented
contracts. Bounded paint utilities such as `opacity-N`,
`rounded`, `rounded-N`, and named `rounded-sm` through `rounded-full` forms
(including side and corner forms such as `rounded-t-lg` and `rounded-tl-none`),
the `shadow` presets through `shadow-2xl` and `shadow-inner`, linear and radial
gradients (`bg-gradient-to-*`, `bg-linear-*`, `bg-radial` with opaque
`from-`/`via-`/`to-` colors), semantic colors such as `bg-surface`, and terminal
emphasis such as `bold` have documented routes. Rich paint draws on graphics
terminals; cells sample gradients, approximate rounded borders with glyphs,
and approximate shadows, rings and outlines as whole-cell bands. Font weights 100–900, `font-sans`, `font-mono`, and
`text-xs` through `text-9xl` are accepted authored intent with cell
approximations, not automatic raster text. See
[typography, graphics, and cell fallbacks](typography-graphics.md).
Browser-only classes such as `grid` and `backdrop-blur` remain unsupported
unless the reference gives a different route.

Do not infer support from a familiar spelling. Search the concrete listing,
then check its cell and rich routes. The reference is generated from the
canonical mapping; it is the authority for this migration, not a hand-written
sample table.

### 2. Can I keep my typed style object?

Yes, when its values fit `SytuiAuthorStyle`. The public facade keeps the useful
shape explicit:

```tsx
import { Panel } from "@sytui/react";

<Panel
  label="queue"
  style={{
    layout: { direction: "column", gap: 1, padding: 1, overflow: "scroll" },
    paint: { foreground: "text", background: "surface", emphasis: ["bold"] },
    interaction: { focusable: true },
  }}
>
  queue
</Panel>;
```

Typed style values are terminal values. A CSS `rem`, viewport unit, font stack,
or browser shadow is not made safe by putting it in an object. Use the
compatibility reference for the property route and keep the user's fallback
visible when the value is not representable.

### 3. What can a CSS string or snapshot contain?

The core adapter accepts a CSS **declaration string** or a serialized JSON
**style snapshot** through `inlineCss` (with `inlineDeclarations` retained as
the declaration spelling). A declaration string is not a stylesheet:

```ts
import { compileStyle } from "@sytui/core";

const declarationResult = compileStyle({
  className: "p-2 bg-surface",
  inlineCss: "color: #0af; padding: 2c !important;",
});

const snapshotResult = compileStyle({
  inlineCss: '{"color":"#0af","padding":"2c"}',
});
```

Snapshots are JSON strings so the boundary can reject accessors, proxies,
functions, non-finite numbers, and prototype tricks. Property names are
canonicalized (`backgroundColor` becomes `background-color`); each value must
be one bounded CSS value. Keep declaration order intentional when equal
precedence values compete.

### 4. How do matched stylesheet inputs work?

The stylesheet parser preserves selectors, source ranges, nested rules,
`@media`, `@container`, `@supports`, `@layer`, `@theme`, and `@utility` nodes.
It does **not** evaluate a UI tree or match selectors. The owner of the tree
must provide the matched rules, the matched selector arm when a selector list
was used, and an expanded selector for nested rules:

```ts
import { parseCssStylesheet } from "@sytui/spec";
import { compileStyle } from "@sytui/core";

const stylesheet = parseCssStylesheet(`
  @layer component { .card { color: #0af; } }
`);
if (!stylesheet.ok) throw new Error(stylesheet.error.code);

const rule = stylesheet.value.rules[0];
const matchedRule = rule?.kind === "at-rule" ? rule.block?.rules[0] : undefined;
if (matchedRule?.kind !== "style-rule") {
  throw new Error("expected one matched style rule");
}

const result = compileStyle({
  stylesheet: stylesheet.value,
  matchedStylesheetRules: [{ rule: matchedRule }],
  conditionEvidence: [],
});
```

For a conditional rule, pass typed `conditionEvidence` with `active`,
`inactive`, or `unsupported`. Missing evidence is an admission error; it is
never treated as true. For nested selectors, pass `expandedSelector`; an `&`
left unresolved is rejected. This is deliberate: a terminal style adapter
cannot safely invent selector matches.

The contract has a fixed split of responsibilities:

| Concern                                                       | Owner                                                                                  |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Which rules match which element, and the matched selector arm | The caller. SyTUI never infers a match.                                                |
| `@media`, `@container` and `@supports` outcomes               | The caller, as typed `conditionEvidence`. Missing evidence is rejected, never assumed. |
| Expanding a nested selector (`&`)                             | The caller, through `expandedSelector`.                                                |
| Source order between equal matches                            | The order the caller supplies, or an explicit `sourceOrder` when it differs.           |
| Parsing, limits, and every precedence decision                | SyTUI: one cascade for origin, layer, specificity, source order, and `!important`.     |

The parser is bounded, and input over a bound is rejected rather than
truncated: 64 KiB of source, 4,096 tokens, 8,192 nodes, nesting depth 32, 2,048
rules, 4,096 selectors, and 4,096 comments. They fail with
`SYTUI_STYLE_LIMIT_EXCEEDED`, `SYTUI_STYLE_TOO_MANY_TOKENS`, or
`SYTUI_STYLE_NESTING_TOO_DEEP`. `compileStyle` accepts at most 256 matched rules
and 512 declarations per element; past that it returns
`SYTUI_STYLE_INVALID_VALUE`; narrow the matched set before compiling.

### 5. Which override wins?

The integrated cascade records the source instead of flattening everything into
one object. The normal path is utilities, matched stylesheet declarations,
typed style, then inline CSS. Each declaration can carry:

- **origin**: `ua`, `theme`, `component`, `utility`, or `inline`;
- **layer**: the same bounded layer names;
- **specificity**: the matched selector's ID, class-like, and type counts;
- **source order**: an explicit bounded order for ties; and
- **important**: a separate normal/important precedence matrix.

Normal values resolve by important flag, origin, layer, specificity, then
source order. Important values use the corresponding important matrix; an
important declaration is not merely "the last string", and inline important
still wins over a lower origin. `!important` is preserved in parsed
declarations and appears in diagnostics when its value or source is invalid.

When a stylesheet and a component disagree, inspect the winning declaration's
origin, layer, selector specificity, and order. Changing class token order is
not a substitute for fixing source order or selector matching.

## Tailwind v4 themes and custom utilities

`@theme` supplies bounded variables and breakpoint values. `@utility` supplies
declarations that are compiled through the same typed value and cascade paths.
The parser keeps source order and rejects malformed or oversized input. Custom
plugins are not evaluated as arbitrary JavaScript; any extension must cross an
explicit registered boundary.

```ts
import { compileTailwindUtilities, parseTailwindTheme } from "@sytui/core";

const theme = parseTailwindTheme(`
  @theme {
    --color-brand: #0af;
    --breakpoint-tablet: 40rem;
  }
  @utility panel-* { color: --value([color]); }
`);
if (!theme.ok) throw new Error(theme.error.code);

const compiled = compileTailwindUtilities("tablet:panel-[#fff]", theme.value, {
  viewportWidth: 700,
});
if (!compiled.ok) throw new Error(compiled.error.code);
```

Theme values can feed semantic tokens and custom utilities, but they do not
bring the browser's font metrics, grid engine, or CSS plugin ecosystem with
them. If a custom utility resolves to an unsupported property, the result is a
diagnostic with a remedy rather than a guessed terminal effect.

When custom utility patterns overlap, matching is deterministic: an exact
utility name beats a wildcard, a longer wildcard prefix beats a shorter one
(`foo-bar-*` beats `foo-*`), and later source order wins ties. Duplicate
patterns therefore use the later declaration. The compiler and utility
registry apply the same precedence.

## Variants and arbitrary values

Supported variant behavior is evidence-driven:

- state variants such as `focus:`, `focus-visible:`, `focus-within:`,
  `hover:`, `selected:`, `active:`, and `disabled:` read committed terminal
  state;
- capability variants read color depth, mouse, reduced-motion, route, or
  graphics evidence;
- responsive and container variants read measured viewport/container values;
- `dark:`, direction, data, ARIA, group, peer, and arbitrary variants are
  admitted only where the current variant contract gives them a route.

An inactive variant is not an error; an unsupported or unknown variant is a
diagnostic or an explicitly inactive route according to the mapping. An
arbitrary value such as `w-[calc(100%-2rem)]`, `bg-[#316ff6]`, or
`grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]` is checked as a typed value.
The first may be approximated or rejected, the second may be exact, and the
third is browser grid syntax with no terminal route. Arbitrary properties such
as `[mask-type:luminance]` do not bypass the property registry.

Use the generated reference for the exact row. Never document "arbitrary
values are supported" without naming the property, route, bound, and remedy.

## Cell output and Kitty-rich output

The portable output is retained terminal-cell `StyleIR`. It owns cell geometry,
Unicode-safe text, semantic colors, emphasis, focus cues, and bounded layout.
That route must remain useful in ANSI, monochrome, plain pipes, and remote
sessions.

Some admitted paint values retain a richer `PaintIR` intent beside the cell
projection. Opacity, rounded paint, gradients, and other bounded rich values
can carry an explicit cell fallback or diagnostic. A Kitty-capable graphics
route may consume a `paintir` result when its capability evidence and host
contract admit it; Kitty is not inferred from `$TERM`, and it does not turn a
browser-only class into a terminal style. A cell-only route receives the
documented approximation or the stable unsupported diagnostic.

Test both outcomes when a migration uses rich paint:

1. assert the cell result and its fallback at the smallest supported width;
2. separately prove the Kitty/pixel capability and inspect the rich intent; and
3. keep semantic text, labels, and a safe cell alternative for no-graphics
   routes.

## Diagnostics: stop guessing

Style diagnostics are bounded, redacted, and stable. Preserve the code, source
span/token when present, and remedy in developer tooling. Common outcomes are:

| Code                                 | Use it for                                                 | First remedy                                                          |
| ------------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| `SYTUI_STYLE_UNKNOWN_UTILITY`        | A class body is not in the current utility vocabulary      | Replace it with a mapped utility or a typed style field.              |
| `SYTUI_STYLE_INVALID_VARIANT`        | A variant prefix or chain is malformed                     | Use a documented variant and provide its state/capability evidence.   |
| `SYTUI_STYLE_UNSUPPORTED_PROPERTY`   | The property has no safe cell or PaintIR route             | Replace it with a supported terminal property; do not ignore the row. |
| `SYTUI_STYLE_MAPPING_CELL_FALLBACK`  | Rich intent has a documented bounded cell approximation    | Accept the approximation or request a rich-capable route.             |
| `SYTUI_STYLE_UNSUPPORTED_CAPABILITY` | The requested route needs unavailable terminal evidence    | Test the available route and render the documented fallback.          |
| `SYTUI_STYLE_INVALID_VALUE`          | A value, CSS string, snapshot, or declaration is malformed | Fix the value and preserve units/bounds accepted by the contract.     |
| `SYTUI_STYLE_INVALID_VARIABLE`       | A custom property or `var()` chain cannot resolve          | Define the variable, use a bounded fallback, or remove the cycle.     |
| `SYTUI_STYLE_UNSUPPORTED_SYNTAX`     | A stylesheet or at-rule is outside the parser subset       | Keep only supported CSS/Tailwind forms or use typed style.            |
| `SYTUI_STYLE_LIMIT_EXCEEDED`         | A source, declaration, rule, or variant limit was exceeded | Split the input and keep the bounded source window.                   |

The [generated compatibility reference](../reference/tailwind-compatibility.md)
contains the canonical reason and remedy for every mapped row. Diagnostics are
not permission to claim browser CSS support; they are the evidence that lets a
migration choose a smaller terminal design.

## The six migration fixtures

The repository keeps six real Tailwind documentation-pattern fixtures. Their
original browser tags and migrated SyTUI tags are paired byte-for-byte for
`className` values, inline style objects, inline CSS strings, and source
provenance. They are intentionally representative rather than synthetic toy
snippets:

| Fixture                              | Migration question                                                 |
| ------------------------------------ | ------------------------------------------------------------------ |
| `responsive-card-profile`            | Responsive card composition, dark mode, focus, and truncation      |
| `dashboard-grid`                     | Responsive grid dashboard and utility-heavy status cards           |
| `form`                               | Form controls, validation, focus, and disabled states              |
| `modal`                              | Overlay/backdrop, z-order intent, focus, and action routes         |
| `prose-table`                        | Prose/table content, borders, overflow, and semantic rows          |
| `arbitrary-values-and-inline-styles` | Arbitrary values, arbitrary properties, CSS strings, and snapshots |

The test corpus lives under `packages/sytui-testing/fixtures/tailwind-migration/`
and the contract test is `tailwind-migration-fixtures.test.ts`. Run it together
with the style harness before declaring a migration complete:

```sh
npm --workspace=@sytui/testing run test -- test/tailwind-migration-fixtures.test.ts
npm --workspace=@sytui/core run test -- style-cascade tailwind-theme
```

## Final checklist

- [ ] Every retained class has an exact row in the generated reference.
- [ ] Typed `style` values use terminal geometry and semantic tokens.
- [ ] CSS strings and snapshots are bounded declarations, not a hidden DOM.
- [ ] Matched stylesheet rules include selector arms, expanded nesting, and
      condition evidence where required.
- [ ] Origin, layer, specificity, source order, and `!important` behavior are
      tested for every intentional override.
- [ ] `@theme` and `@utility` input is parsed and compiled through the typed
      contract; unregistered plugins are not executed.
- [ ] Variants and arbitrary values have explicit state/capability evidence.
- [ ] Cell and Kitty-rich routes each have a useful, tested outcome.
- [ ] Unsupported values show the stable diagnostic and its remedy.
- [ ] All six fixtures preserve their source values and provenance.
