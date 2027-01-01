# Testing

`render()` from `@synthryn/sytui/testing` runs the real engine without a terminal. Name the file `*.test.tsx` and run `npx sytui test`, or `npx sytui test src/app.test.tsx -- --test-name-pattern=saves` for one test. It needs `esbuild` in the project.

```tsx
import assert from "node:assert/strict";
import test from "node:test";
import { expectUsable, render } from "@synthryn/sytui/testing";
import { App } from "./app.js";

test("saves the name", async () => {
  const view = await render(<App />, { columns: 80, rows: 24, strictUtilities: true });
  try {
    await view.user.type("Ada");
    await view.user.press(view.getByRole("button", { name: "Save" }));
    await view.findByText("Saved Ada");
    await expectUsable(view);
    await view.user.resize(40, 20);
    assert.match(view.frame(), /Save/u);
  } finally {
    await view.unmount();
  }
});
```

## Find and read

- `getByRole`, `getByText` and `getByTestId` throw at once, `queryBy...` gives `null`, and `findBy...` waits for what a timer or a request brings. Each has a form for several, such as `getAllByRole`. Prefer the role and the name.
- `view.frame()` is the text on the screen. `view.ansi()` and `view.html()` add the colours, and `cellAt` gives one cell.
- `view.focused()` is the element with keyboard focus.
- `expectUsable()` goes through the screen with Tab and fails for a control without a name, without a visible focus or out of reach. Call it once per screen.

## Act

- `user.type("text")` types into the focused field. Keys go through `user.keyboard("{Enter}")`, chords as `{Shift+Tab}` or `{Ctrl+K}`.
- `user.press` clicks an element; `hover`, `scroll`, `paste` and `pointer` do the rest. `pointer` also drags and right-clicks.
- The first Tab shows focus on the first control and moves nothing. Count it: two Tabs reach the second control.
- Everything that moves waits for `user.advanceTime(ms)`: transitions, the delay of a tooltip, a toast that leaves. Do not sleep.
- A handler that throws does not fail the test by itself. Pass `onError` to `render()` and assert on it.

## Cover

- Wide and narrow: 80 and 40 columns. Check that text is cut with an ellipsis and not lost, and that the buttons are still there.
- The loading, empty and failed state, not only the good one.
- The keyboard and the mouse for the main action.
- A keymap is an option: `render(<App />, { keymap })`.
- A split footer: `render(<App />, { screenMode: "split-footer", footerHeight: 4 })`, then `view.scrollback()` for the lines above it.
- Few whole-screen comparisons. They change with every restyle.

## Look at it

A frame is text and cannot show whether a screen looks good. Run the app with `npx sytui dev src/main.tsx` in a real terminal. Without one, `capture()` from `@synthryn/sytui/testing/pixels` gives a picture of the app as Kitty graphics draws it. It needs `node-pty` and a module that exports a component named App:

```ts
import { writeFile } from "node:fs/promises";
import { capture } from "@synthryn/sytui/testing/pixels";

const session = await capture(new URL("./app.tsx", import.meta.url), {
  columns: 80,
  rows: 24,
  nodeArguments: ["--import", "tsx"],
});
try {
  await session.input("\t");
  await writeFile("app.svg", session.renderToSvg());
} finally {
  await session.close();
}
```

In the picture, check that labels stand in the middle, that controls in one row have one height, that focus shows after Tab, and that nothing is cut off. `docs/guides/testing-ci.md` has more, also for CI.
