# SyTUI

## TypeScript/TSX authoring for terminal interfaces

SyTUI is a terminal UI framework for TypeScript and TSX. Application code
describes a component tree through the public `sytui` facade and `sytui/ui`
catalogue. A native Rust runtime retains that scene and turns it into terminal
frames.

The useful distinction is simple: TypeScript owns application state, components,
and actions; the native runtime owns terminal rendering, Unicode-safe text,
cells, and lifecycle. SyTUI does not require a browser, DOM, or external UI
framework.

## Start with a task

- [Start here](getting-started/index.md) - check the private checkout and run a
  first app.
- [Build](guides/index.md) - choose a styling, component, or interaction task.
- [Understand](architecture.md) - see where authoring ends and terminal output
  begins.
- [Reference](reference/index.md) - check the public boundary and support
  status before integrating.

## Why CSS-like customization belongs in a terminal UI

Website-grade customization is useful when it carries over the _discipline_ of
web design systems without pretending a terminal is a browser. SyTUI's private
facade documents a bounded `className` utility vocabulary for layout, spacing,
semantic foreground/background/border tokens, emphasis, focus, and capability
conditions. That gives a team a shared visual language instead of scattered
ANSI choices, so hierarchy and responsive intent remain visible in application
code.

This is deliberately not browser CSS: utilities lower to typed terminal layout,
paint, and interaction values. There is no DOM, CSS parser, stylesheet cascade,
or Tailwind runtime. Arbitrary selectors, plugins, and browser pixel behavior
are outside this site's current claim.

## Terminal truth, with rich surfaces where they fit

The renderer remains cell-first. Text and Unicode-safe terminal cells are the
portable truth; retained layout, composition, frame diffing, and terminal
encoding stay on the native side. Rich content and media are additive admitted
surfaces, not a second TypeScript renderer. Unsupported media can use a bounded
text or alt-text fallback instead of making a terminal pretend to be a browser.

Read the [architecture guide](architecture.md) for the ownership boundary and
the separate rich-surface seam.

## Who this is for

SyTUI is for TypeScript teams building focused terminal applications-developer
tools, dashboards, agent consoles, and other interfaces where keyboard,
pointer, resize, readable text, and deterministic tests matter. It is also for
controlled private consumers evaluating a native cell runtime without taking a
browser or a second renderer into their product.

It is not yet a public-registry dependency or a promise of stable production
support. Do not choose it expecting arbitrary CSS, a DOM, or a finished browser
graphics stack.

## Minimal public app

The smallest public surface is a `Text` component rendered by `runApp`:

```tsx
/** @jsxImportSource sytui */

import { runApp, staticSource } from "sytui";
import { Text } from "sytui/ui";

await runApp({ source: staticSource(<Text>hello</Text>) });
```

The example uses only public imports. The [Start here](getting-started/index.md)
page covers the private local workflow; the [Reference](reference/index.md)
page records the current support boundary.

## Exact current status

**Private incubation alpha.** The package set is on the `incubation-alpha`
channel, version `0.0.0`, with `private: true`; its publication policy is
`private-only` and release authorization is `not-authorized`. SyTUI is not
published to a public registry, and no package is a stable release. APIs may
change with notice while controlled consumers are evaluated.
