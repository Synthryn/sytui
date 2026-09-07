# Testing a terminal screen

## Start with a deterministic headless test

Use `@sytui/testing` for semantic interaction and resize checks. It does not
open a terminal or depend on a PTY.

```tsx
/** @jsxImportSource sytui */

import { expect } from "vitest";
import { testRender } from "@sytui/testing";
import { Input } from "sytui/ui";

const renderer = testRender(() => Input({ label: "query", value: "" }), {
  viewport: { columns: 80, rows: 24 },
});

try {
  await renderer.user.text("ready");
  await renderer.user.resize(20, 8);
  expect(renderer.screen.captureText()).toContain("ready");
} finally {
  renderer.dispose();
}
```

Run the focused example checks first, then the repository gate:

```sh
npm --prefix examples/sytui-agent-console run test
npm run check
```

Assert observable behavior: accessible names, command outcomes, focus,
keyboard and pointer parity, empty/loading/failure states, Unicode and ASCII
fallbacks, and 20-column layout. Keep clocks, routes, capabilities, and
observations injected and deterministic.

When physical terminal ownership, resize delivery, escape parsing, or terminal
restoration is the risk, add the POSIX PTY smoke separately:

```sh
npm run build
npm --prefix examples/sytui-pty-smoke run test:node
```

Terminal caveats:

- A headless capture is not proof of pixels in a terminal emulator. Do not use
  an unproven screenshot as evidence; record its source and route when visual
  evidence is required.
- The native test harness is deterministic and useful for canonical captures,
  but it is not a replacement for a physical PTY test.
- Dispose renderers, controllers, and harnesses in `finally`; do not add sleeps
  or retry loops to hide lifecycle races.

See [Start here](../getting-started/index.md) for the packed workflow. The
testing package README is `packages/sytui-testing/README.md` in the checkout.
