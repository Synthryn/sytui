# Build

Use the guide that matches the task in front of you:

- **Make a screen:** start with `sytui` and `sytui/ui`, then keep state and
  actions in ordinary TypeScript.
- **Give it a visual system:** use the documented `className` utilities and
  semantic theme tokens for layout, spacing, colors, emphasis, focus, and
  terminal capabilities. This is terminal styling, not browser CSS.
- **Handle narrow terminals:** prefer semantic layout and responsive catalogue
  components; the renderer still measures in terminal cells.
- **Add rich content:** treat media and other rich content as optional terminal
  features; use a documented text fallback where the contract provides one.
- **Test behavior:** use deterministic headless tests for component and user
  interaction behavior, then add a real PTY check when terminal lifecycle or
  physical output is the risk.

The smallest public screen uses only the facade and catalogue:

```tsx
/** @jsxImportSource sytui */

import { runApp, staticSource } from "sytui";
import { Text } from "sytui/ui";

await runApp({ source: staticSource(<Text>hello</Text>) });
```

The package-owned `packages/sytui/docs/quickstart.md`, `product-guide.md`, and
`api.md` remain the detailed guides in the checkout. This index keeps the site
entry point task-first without copying those long references.

## Why CSS-like customization matters

Website-grade styling brings a useful design-system habit to terminal apps:
shared spacing, semantic color, and state rules keep hierarchy readable across
screens. SyTUI applies that habit to terminal cells with a bounded utility
vocabulary. It does not create a DOM, parse browser CSS, load Tailwind, or
support arbitrary selectors and plugins.

## Terminal truth

The output remains cell-first. Text and Unicode-safe cells are the portable
truth, while the native runtime handles layout, composition, frame differences,
and terminal encoding. Rich content is not a second TypeScript renderer, and
unsupported media can use a bounded text or alt-text fallback where documented.

## Who this fits

Choose SyTUI when a TypeScript team needs a readable terminal application with
keyboard and pointer interaction, resize behavior, and deterministic tests. It
fits developer tools, dashboards, and agent consoles; it is not a browser UI
runtime or a promise of arbitrary CSS behavior.
