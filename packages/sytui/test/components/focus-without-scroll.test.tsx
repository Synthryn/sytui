import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

type Kind = "field" | "button";

/** A box of eight rows with the target at its top and a button at its end, scrolled to the end. */
async function scrolledToEnd(kind: Kind, onPress: (target: DirectHandle) => void) {
  const refs: Record<"box" | "target" | "go", DirectHandle | null> = {
    box: null,
    target: null,
    go: null,
  };
  const at = (name: keyof typeof refs) => (handle: DirectHandle | null) => {
    refs[name] = handle;
  };
  const target: ReactElement =
    kind === "field"
      ? h(TextField, { "aria-label": "f", className: "shrink-0" }, h(Input, { ref: at("target") }))
      : h(Button, { ref: at("target"), className: "shrink-0" }, "top");
  const view = await mount(
    h(
      "div",
      { ref: at("box"), className: "flex flex-col h-[8rem] w-full overflow-y-auto" },
      target,
      ...Array.from({ length: 12 }, (_, row) =>
        h("div", { key: row, className: "shrink-0" }, `line ${String(row)}`),
      ),
      h(
        Button,
        {
          ref: at("go"),
          className: "shrink-0",
          onPress: () => {
            if (refs.target !== null) onPress(refs.target);
          },
        },
        "go",
      ),
    ),
  );
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 20; step += 1) await view.user.advanceTime(16);
  };
  const offset = (): number | undefined => refs.box?.getScroll()?.offset.row;
  refs.go?.focus();
  await settle();
  refs.box?.scrollTo(99);
  await settle();
  const end = offset();
  expect(end).toBeGreaterThan(0);
  return { view, refs, settle, offset, end };
}

describe.each(["field", "button"] as const)(
  "focus moved to a %s above the scrolled part",
  (kind) => {
    afterEach(unmountAll);

    it("stays where it is scrolled with preventScroll", async () => {
      const { refs, settle, offset, end } = await scrolledToEnd(kind, () => undefined);
      refs.target?.focus({ preventScroll: true });
      await settle();
      expect(offset()).toBe(end);
    });

    it("stays with preventScroll while the focus is still on the pressed button", async () => {
      const { view, refs, settle, offset, end } = await scrolledToEnd(kind, () => undefined);
      await view.user.press(view.getByRole("button", { name: "go" }));
      await settle();
      refs.target?.focus({ preventScroll: true });
      await settle();
      expect(offset()).toBe(end);
    });

    it("shows its whole box when a press handler moves the focus, as in a browser", async () => {
      const { view, settle, offset } = await scrolledToEnd(kind, (target) => target.focus());
      await view.user.press(view.getByRole("button", { name: "go" }));
      await settle();
      expect(offset()).toBe(0);
    });

    it("stays when a press handler moves the focus with preventScroll", async () => {
      const { view, settle, offset, end } = await scrolledToEnd(kind, (target) =>
        target.focus({ preventScroll: true }),
      );
      await view.user.press(view.getByRole("button", { name: "go" }));
      await settle();
      expect(offset()).toBe(end);
    });

    it("shows its whole box when the program moves the focus", async () => {
      const { refs, settle, offset } = await scrolledToEnd(kind, () => undefined);
      refs.target?.focus();
      await settle();
      expect(offset()).toBe(0);
    });
  },
);
