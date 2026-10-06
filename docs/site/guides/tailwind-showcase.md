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

These TSX examples require project-level `jsxImportSource: "sytui"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { compileKeymap, cx } from "sytui";
import type { UIElement } from "sytui";
import { Button, Chart, Panel, Stack, Text } from "sytui/ui";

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

export function ActivityShowcase({ customPaint }: { customPaint?: UIElement }) {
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
        {...(customPaint === undefined ? {} : { customPaint })}
        forceCell={customPaint === undefined}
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

## 3. Opt into granular paint only at the visual boundary

Utility classes should remain the default. A component may accept an already
validated `PaintIR`/custom-paint element when a graphics-capable host owns the
geometry. Keep semantic text, labels, and a cell alternative beside it:

```tsx
import type { UIElement } from "sytui";
import { Chart } from "sytui/ui";

export function ActivityPlot({ paint }: { paint: UIElement }) {
  return (
    <Chart
      label="activity plot"
      points={[{ id: "builds", label: "Builds", value: 42 }]}
      customPaint={paint}
      forceCell={false}
    />
  );
}
```

`customPaint` is not an escape hatch for arbitrary browser CSS: pass a
host-issued, validated node with bounds, semantics, and a declared fallback.
The component keeps its semantic chart data even when rich paint is selected.
If the host is remote, monochrome, too narrow, or otherwise not graphics
capable, set `forceCell` to `true` (or omit `customPaint`) to select the
deterministic cell renderer:

```tsx
import { Chart } from "sytui/ui";

export function CellActivityPlot() {
  return (
    <Chart
      label="activity plot"
      points={[{ id: "builds", label: "Builds", value: 42 }]}
      forceCell
    />
  );
}
```

This is a fallback choice, not a claim that a pixel surface became cells. A
rich route may add detail; the cell route is the portable truth for ANSI,
monochrome, pipes, and remote sessions. See the [chart
reference](../reference/components/chart.md) for `customPaint`, `forceCell`,
interaction, and semantic props.

## 4. Verify the migration at terminal sizes

Run the same showcase at 20, 40, and 80 columns. At narrow widths, shorten
labels or let the chart's documented fallback take over; do not rely on CSS
pixels. Check keyboard and primary-pointer activation through the shared
command ID, then repeat the cell route with `forceCell` and a no-color host.

The useful migration checklist is:

- [ ] Every retained class has a row in the [compatibility reference](../reference/tailwind-compatibility.md).
- [ ] Typed overrides use terminal geometry and semantic tokens.
- [ ] CSS declarations are bounded and matched stylesheet rules carry evidence.
- [ ] Rich paint is optional, validated, labelled, and paired with a cell fallback.
- [ ] Keyboard, pointer, focus, and disabled states remain meaningful without colour.
- [ ] The 20-column cell render remains readable before enabling rich paint.

Next: keep the showcase as a small visual contract, then migrate the next
screen only after its classes and fallbacks have an explicit route.
