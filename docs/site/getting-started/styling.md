# Style the screen with utilities

```tsx
/** @jsxImportSource sytui */

import { cx } from "sytui";
import { Button, Panel, Stack, Text } from "sytui/ui";

export function StatusPanel({ refreshDisabled = false }: { refreshDisabled?: boolean } = {}) {
  return (
    <Panel className={cx("col gap-1 p-1 bg-surface border-border")} label="status">
      <Text className="fg-accent bold" text="ready" />
      <Stack className="row gap-1" direction="row">
        <Text className="fg-muted" text="connected" />
        <Button
          className="mouse:hover:inverse focus:underline active:inverse active:underline disabled:dim disabled:fg-muted"
          disabled={refreshDisabled}
          label="refresh status"
        >
          Refresh
        </Button>
      </Stack>
    </Panel>
  );
}
```

`className` is a bounded terminal utility vocabulary. SyTUI lowers it to cell
layout, paint, and state; it does not create a DOM or promise browser CSS. The
Tailwind/CSS compatibility route accepts selected v4 values, theme variables,
and matched declarations, with an explicit route or diagnostic for every
mapped value. Use semantic tokens such as `surface`, `accent`, and `muted` so
the renderer can adapt to the terminal's color depth. See the [Tailwind/CSS
migration guide](../guides/tailwind-css-migration.md) when bringing an existing
stylesheet across.

For theme token and alias authoring, use the [themes and utilities
guide](../guides/themes-utilities.md); this page covers utility behavior and
terminal fallbacks.

`className` does not bypass terminal capability negotiation. In a no-color
environment, layout, spacing, state, and emphasis utilities still apply, while
semantic `fg-*`, `bg-*`, and `border-*` paint lowers to the terminal default.
Before the first frame, a non-headless native observation is authoritative;
`app.styleEnvironment` is the public resolved snapshot. An explicit style
request can only narrow that observed capability, and a matching route witness
is required before it contributes a color depth. `NO_COLOR` is absolute, so do
not try to force color with `TERM` or `COLORTERM`. A headless observation leaves
color evidence `Unknown` until the host observes a route.
The recipe keeps pointer and keyboard cues separate: `mouse:hover:inverse` is
pointer-only hover, `focus:underline` is focus from any input modality,
`active:inverse active:underline` is the pressed state, and
`disabled:dim disabled:fg-muted` marks an unavailable control. `focus:` means
hover never implies focus. In a no-color environment, only the emphasis cues
`inverse`, `underline`, and `dim` survive; semantic `fg-muted` lowers to the
terminal default rather than adding a color cue. Read the resolved decision
from
[`app.styleEnvironment`](../concepts/lifecycle.md)
and see the [terminal no-color rules](../concepts/terminal-model.md#style-environment-and-no-color-negotiation)
before adding a fallback class.

Common utilities include `row`, `col`, `grow`, `gap-N`, directional padding such
as `p-N`, `px-N`, `py-N`, `pt-N`, `pr-N`, `pb-N`, `pl-N`, `pbs-N`, and `pbe-N`,
`w-N`, `h-N`, `w-full`, `h-full`, `overflow-clip`, `overflow-hidden`,
`overflow-scroll`, and `overflow-visible`; alignment utilities include
`justify-start`, `justify-center`, `justify-end`, `justify-between`,
`justify-around`, `justify-evenly`, `items-start`, `items-center`, `items-end`,
and `items-stretch`. Paint utilities include `opacity-N`, `rounded`, `rounded-N`,
and the named `rounded-sm` through `rounded-full` forms, plus `fg-TOKEN`,
`bg-TOKEN`, and `border-TOKEN`; emphasis and behavior include `bold`, `dim`,
`inverse`, `italic`, `underline`, and `font-bold`; text alignment includes
`text-left`, `text-center`, `text-right`, `text-start`, and `text-end`.
Behavior utilities include `truncate` and `disabled`.
Use `cx` when a component combines multiple or conditional utility strings.
Unknown utilities are input errors, not silently ignored styles.

State and capability variants are available when the component needs them:
`focus:`, `focus-within:`, `hover:`, `selected:`, `active:`,
`disabled:`, `mono:`, `ansi256:`, `truecolor:`, `mouse:`, `reduced-motion:`,
and named conditions such as `@compact:`. Next: exercise the resulting screen
in [Test behavior before the terminal](testing.md).
