# Testing in CI

`render` from `@synthryn/sytui/testing` needs no terminal: it runs the native engine behind scripted
streams, so tests run in an ordinary CI job on a [supported platform](../platforms.md). The
[testing section](api.md#testing) lists the queries and user events.

## Three recipes

**Behaviour.** Find controls by role and name, act, and read the result.

```tsx
import assert from "node:assert/strict";
import test from "node:test";
import { expectUsable, render } from "@synthryn/sytui/testing";
import { App } from "./app.js";

test("counts presses", async () => {
  const view = await render(<App />, { columns: 40, rows: 10 });
  try {
    await view.user.press(view.getByRole("button", { name: "Add one" }));
    assert.match(view.frame(), /count: 1/u);
    await expectUsable(view);
  } finally {
    await view.unmount();
  }
});
```

**Narrow and wide.** Render, then `await view.user.resize(20, 10)` and assert what must still be
there.

**Golden screens.** Compare `view.frame()` with a checked-in text file, and keep `view.html()` as a
build artifact so a reviewer can see the colours.

```sh
npx sytui test                                  # every *.test.* file
npx sytui test src/app.test.tsx -- --test-reporter=spec
```

Without file names it runs every `*.test.*` file below the folder you start it in, except those in
`node_modules` and in the `dist`, `build`, `target` and `coverage` folders of that folder or of a
package in it (one with a `package.json`). `import.meta.url`, `dirname` and `filename` are those of
your source file, so a test can open a fixture beside it.

## Hovered, pressed and focused

No prop forces a state: a test or a picture brings the control into it as a person would.

```tsx
import { render } from "@synthryn/sytui/testing";
import { App } from "./app.js";

const view = await render(<App />);
const button = view.getByRole("button", { name: "Add one" });
await view.user.hover(button); // hovered
await view.user.pointer({ target: button, action: "down" }); // pressed
await view.user.pointer({ target: button, action: "up" });
await view.user.keyboard("{Shift+Tab}"); // focus moved by keyboard: the ring shows
await view.unmount();
```

A control then carries `data-hovered`, `data-pressed`, `data-focused` and `data-focus-visible`,
which the classes `data-[hovered]:`, `data-[pressed]:` and so on read, and its render props say
`isHovered`, `isPressed`, `isFocused` and `isFocusVisible`. For pixels, send the same keys and mouse
reports to a [`capture`](api.md#pictures-and-pixels) session with `input`.

## Five rules

1. Do not sleep. Use `findByRole`, `waitFor`, or `user.advanceTime` for motion.
2. Give `columns` and `rows`; do not depend on the default.
3. Unset `NO_COLOR`, `COLORTERM` and `SYTUI_*` in the job, so that a runner's variables cannot change
   a frame.
4. Assert what a person can read or operate. A golden screen changes with every restyle, so keep few.
5. Always `unmount()` in a `finally` block.

The testing route is cells. `render(<App />, { renderer: "kitty" })` answers as on the pixel
route instead, with the frames still text: `pixel:` classes apply, `useEnvironment()` says `kitty`
and components draw as they do there. It draws no pictures; to test what Kitty graphics draws, use
[`capture`](api.md#pictures-and-pixels) from `@synthryn/sytui/testing/pixels`.
