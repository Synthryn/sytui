import { createElement as h } from "react";
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { mount, unmountAll } from "./support.ts";

const CORNER_ID: object = { "data-testid": "corner" };

/** A button pinned to the bottom-right corner, so a resize moves it under the pointer. */
const page = (onPress: () => void) =>
  h(
    "view",
    { className: "flex flex-col h-full w-full justify-end" },
    h("view", { className: "self-end" }, h(Button, { ...CORNER_ID, size: "sm", onPress }, "Go")),
  );

describe("pointer input around startup relayout", () => {
  afterEach(unmountAll);

  it.each([0, 1, 3, 8, 21, 60])(
    "a click lands on the button at its new place after a resize %i turns into startup",
    async (turns) => {
      let presses = 0;
      const view = await mount(
        page(() => (presses += 1)),
        {
          columns: 60,
          rows: 20,
          tailwind: { theme: componentThemeCss() },
          onOutput: (output) => {
            void (async () => {
              for (let turn = 0; turn < turns; turn += 1) await setImmediate();
              output.columns = 40;
              output.rows = 10;
              output.emit("resize");
            })();
          },
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      await view.user.pointer({ column: 37, row: 9, action: "click" });
      expect(presses).toBe(1);
    },
  );

  it("a click sent in the same turn as a resize lands where the resize put the button", async () => {
    let presses = 0;
    const view = await mount(
      page(() => (presses += 1)),
      { columns: 60, rows: 20, tailwind: { theme: componentThemeCss() } },
    );
    const resized = view.user.resize(40, 10);
    const clicked = view.user.pointer({ column: 37, row: 9, action: "click" });
    await Promise.all([resized, clicked]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(presses).toBe(1);
  });
});
