# Build

Use the guide that matches the task in front of you:

- **Follow a common workflow:** start with the [common workflows landing page](common-workflows.md).
- **Make a screen:** start with the [responsive layout recipe](responsive-layout.md).
- **Share input and styles:** use the [keyboard, pointer, and responsive styling recipe](keyboard-pointer-responsive.md).
- **Animate a component:** use the [animation and motion recipe](animation-and-motion.md).
- **Build a chat screen:** use the [website-style chat layout](website-chat.md).
- **Integrate a coding agent:** use the [generic agent integration recipe](agent-integration.md).
- **Compose web-style interactions:** use the [interactive composition recipes](web-interactive-composition.md).
- **Collect input:** use the [forms and editor recipe](forms-editor.md).
- **Move through a product:** use [navigation and overlays](navigation-overlays.md).
- **Show data:** use [tables and virtualization](tables-virtualization.md).
- **Render output:** use [Markdown, code, and transcripts](markdown-code-transcript.md).
- **Keep a visual system:** use [themes and utilities](themes-utilities.md).
- **Choose text and graphics fallbacks:** use [typography, graphics, and cell fallbacks](typography-graphics.md).
- **Budget a frame:** use [performance and frame budget](performance.md).
- **Migrate from OpenTUI:** use the [Core and React migration matrix](opentui-migration.md).
- **Migrate Tailwind or CSS:** use [the bounded migration guide](tailwind-css-migration.md).
- **Walk through a rich showcase:** use [the Tailwind showcase migration](tailwind-showcase.md).
- **Run the component catalogue example:** use the [showcase run guide](showcase.md).
- **Prove behavior:** use the [testing recipe](testing.md).

Start a React application with the facade and catalogue bindings. Use the
[React JSX configuration](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { createReactApp } from "sytui";
import { Text } from "@sytui/react";

const app = createReactApp({ element: <Text text="hello" /> });
try {
  await app.run();
} finally {
  await app.close();
}
```

The package-owned detailed guides remain in the checkout. This index keeps the
site entry point task-first without copying those long references.

Some detailed recipes retain native `sytui/ui` trees and `NativeScreenSource` stores for
existing integrations and headless tests. Those snippets require
`jsxImportSource: "sytui"`, not the React JSX runtime. To reuse such a source in
a React app, embed it with `NativeSource` and dispose the external source after
closing the app; see the [React SDK guide](https://github.com/Synthryn/sytui/blob/dev/packages/sytui-react/README.md).

## Why CSS-like customization matters

Website-grade styling brings a useful design-system habit to terminal apps:
shared spacing, semantic color, and state rules keep hierarchy readable across
screens. SyTUI applies that habit to terminal cells with a bounded utility
vocabulary. It does not create a DOM or promise browser CSS, but its bounded
Tailwind/CSS compatibility route can preserve selected values with explicit
cell, rich, semantic, and diagnostic outcomes.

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
