# Style the screen with utilities

```tsx
/** @jsxImportSource sytui */

import { cx } from "sytui";
import { Panel, Stack, Text } from "sytui/ui";

export function StatusPanel() {
  return (
    <Panel className={cx("col gap-1 p-1 bg-surface border-border")} label="status">
      <Text className="fg-accent bold" text="ready" />
      <Stack className="row gap-1" direction="row">
        <Text className="fg-muted" text="connected" />
      </Stack>
    </Panel>
  );
}
```

`className` is a bounded terminal utility vocabulary. SyTUI lowers it to cell
layout and paint; it does not create a DOM, load Tailwind, parse arbitrary CSS,
or apply a browser selector cascade. Use semantic tokens such as `surface`,
`accent`, and `muted` so the renderer can adapt to the terminal's color depth.

Common utilities include `row`, `col`, `grow`, `gap-N`, `p-N`, `w-N`, `h-N`,
`overflow-scroll`, `fg-TOKEN`, `bg-TOKEN`, `border-TOKEN`, `bold`, `dim`,
`inverse`, `italic`, `underline`, `truncate`, and `disabled`. Use `cx` when a
component combines multiple or conditional utility strings. Unknown utilities
are input errors, not silently ignored styles.

State and capability variants are available when the component needs them:
`focus:`, `focus-within:`, `selected:`, `active:`, `mono:`, `ansi256:`,
`truecolor:`, `mouse:`, `reduced-motion:`, and named conditions such as
`@compact:`. Check the [Reference](../reference/index.md) page before relying
on a terminal capability.
