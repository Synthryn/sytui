# Build

Use the guide that matches the task in front of you:

- **Make a screen:** start with the [responsive layout recipe](responsive-layout.md).
- **Collect input:** use the [forms and editor recipe](forms-editor.md).
- **Move through a product:** use [navigation and overlays](navigation-overlays.md).
- **Show data:** use [tables and virtualization](tables-virtualization.md).
- **Render output:** use [Markdown, code, and transcripts](markdown-code-transcript.md).
- **Keep a visual system:** use [themes and utilities](themes-utilities.md).
- **Prove behavior:** use the [testing recipe](testing.md).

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

These cookbook pages are short task recipes, not a second API reference. They
use only shipped public entrypoints and point to the package guides when a
workflow needs limits or advanced lifecycle details.
