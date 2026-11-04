# Migrate a rich Tailwind showcase

A rich showcase is a useful migration slice because it exercises the whole
boundary: familiar utility classes, a deliberate override, interaction, and a
visual that may have a richer terminal route. Keep the migration className
first. Add typed or rich paint only where the component needs it, and keep the
cell result useful when the host cannot provide graphics.

This page assumes a TypeScript/TSX application. It is a walkthrough, not a
browser compatibility promise. Check each retained class in the [Tailwind
compatibility reference](../reference/tailwind-compatibility.md), and use the
[full migration guide](tailwind-css-migration.md) for stylesheet matching,
theme variables, and diagnostics.

## 1. Start with the className route

Keep the visual hierarchy from the web version, then express it with the
bounded terminal utility vocabulary. `className` controls layout, semantic
paint, and state cues; it does not create a DOM or run Tailwind's browser
runtime.

These TSX examples require project-level `jsxImportSource: "@sytui/react"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { Button, Chart, Panel, Stack, Text } from "@sytui/react";
import { compileKeymap, cx } from "sytui";

const keymapResult = compileKeymap([
  {
    id: "showcase.open",
    title: "open activity",
    source: "application",
    keys: "Control+O",
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  },
]);
if (!keymapResult.ok) throw new Error(keymapResult.error.code);

export function ActivityShowcase() {
  return (
    <Panel
      label="activity showcase"
      className={cx("col gap-1 p-2 bg-surface border-border", "focus-within:border-focus")}
      style={{ paint: { border: "accent" } }}
    >
      <Text className="fg-accent bold" text="Activity" />
      <Text className="fg-muted truncate" text="A terminal-native migration" />
      <Chart
        label="build activity"
        points={[
          { id: "queued", label: "Queued", value: 12 },
          { id: "running", label: "Running", value: 7 },
          { id: "complete", label: "Complete", value: 31 },
        ]}
        className="w-full bg-raised"
        profile="auto"
      />
      <Stack className="row gap-1">
        <Button
          className="w-full focus:border-focus active:underline"
          commandId="showcase.open"
          label="open activity"
        >
          Open activity
        </Button>
      </Stack>
    </Panel>
  );
}
```

`keymapResult.value` belongs in the app options when the source is mounted.
The important boundary is the command ID: the application keymap owns
`Control+O` and primary-pointer activation, while the `Button` owns its
focusable target and default Enter/Space activation. Do not add a component
local click callback for the same action. See [keyboard, pointer, and
responsive styling](keyboard-pointer-responsive.md) for a complete app
source and renderer check.

## 2. Add a normal override when a utility is not enough

Do not turn a browser stylesheet into a hidden terminal DOM. A bounded CSS
declaration string is an explicit override, and it follows the same typed
value and cascade rules as utilities:

```ts
import { compileStyle } from "@sytui/core";

const override = compileStyle({
  className: "p-2 bg-surface",
  inlineCss: "border-color: #22d3ee; padding: 1c !important;",
});
if (!override.ok) throw new Error(override.error.code);
```

Use a typed `style` object for a known terminal value, as the showcase does
for its border. Use `inlineCss` for bounded declarations or a serialized style
snapshot. A stylesheet still needs an owning adapter to match selectors and
pass the matched rule, selector arm, source order, and condition evidence to
the compiler; SyTUI never guesses which selector matches a node. Unsupported
properties produce a diagnostic with a remedy instead of silently disappearing.

## 3. Opt into the vector route only at the visual boundary

Utility classes should remain the default. A chart draws as anti-aliased
vector paths when you ask for the `paint` or `auto` profile; the authored
cell rows travel with it as the same component's `cellFallback`, and Rust
selects the route from live terminal proof. There is no host-issued paint node
to create and no backend branch in your code:

```tsx
import { Chart, Text } from "@sytui/react";

export function ActivityPlot() {
  return (
    <Chart
      label="activity plot"
      points={[{ id: "builds", label: "Builds", value: 42 }]}
      profile="paint"
      cellFallback={<Text>Builds: 42</Text>}
    />
  );
}
```

The component keeps its semantic chart data on every route. Tick labels and
legend entries are text, so they appear on the cell route and in the semantic
summary; the vector route draws the plot, axes, ticks and series. To pin the
deterministic cell renderer for ANSI, monochrome, pipes, or remote sessions,
use `profile="cell"`:

```tsx
import { Chart } from "@sytui/react";

export function CellActivityPlot() {
  return (
    <Chart
      label="activity plot"
      points={[{ id: "builds", label: "Builds", value: 42 }]}
      profile="cell"
    />
  );
}
```

This is a routing choice, not a claim that a raster became cells. The cell
route is the portable truth for ANSI, monochrome, pipes, and remote sessions.
See the [chart reference](../reference/components/chart.md) for `profile`,
interaction, and semantic props.

## 4. Verify the migration at terminal sizes

Run the same showcase at 20, 40, and 80 columns. At narrow widths, shorten
labels or let the chart's documented fallback take over; do not rely on CSS
pixels. Check keyboard and primary-pointer activation through the shared
command ID, then repeat the cell route with `profile="cell"` and a no-color host.

The useful migration checklist is:

- [ ] Every retained class has a row in the [compatibility reference](../reference/tailwind-compatibility.md).
- [ ] Typed overrides use terminal geometry and semantic tokens.
- [ ] CSS declarations are bounded and matched stylesheet rules carry evidence.
- [ ] Rich paint is optional, validated, labelled, and paired with a cell fallback.
- [ ] Keyboard, pointer, focus, and disabled states remain meaningful without colour.
- [ ] The 20-column cell render remains readable before enabling rich paint.

Next: keep the showcase as a small visual contract, then migrate the next
screen only after its classes and fallbacks have an explicit route.
