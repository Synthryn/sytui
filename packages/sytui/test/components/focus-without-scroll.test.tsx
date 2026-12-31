import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

type Kind = "field" | "button";
/** Where the `focus()` call comes from: a press handler, a timer it starts, or the program. */
type Way = "press" | "later" | "code";

/** A box of eight rows with the target at its top and a button at its end, scrolled to the end. */
async function scrolledToEnd(kind: Kind, way: Way, onPress: (target: DirectHandle) => void) {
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
  if (way === "code") {
    refs.go?.focus();
    await settle();
  }
  refs.box?.scrollTo(99);
  await settle();
  const end = offset();
  expect(end).toBeGreaterThan(0);
  return { view, refs, settle, offset, end };
}

/** Scrolls to the end, then moves the focus to the target at the top by `way`. */
async function moveUp(kind: Kind, way: Way, options?: { preventScroll: boolean }) {
  const move = (target: DirectHandle): void => target.focus(options);
  const moved = Promise.withResolvers<void>();
  const box = await scrolledToEnd(kind, way, (target) => {
    if (way === "press") move(target);
    else if (way === "later") {
      setTimeout(() => {
        move(target);
        moved.resolve();
      }, 50);
    }
  });
  if (way !== "code") await box.view.user.press(box.view.getByRole("button", { name: "go" }));
  else if (box.refs.target !== null) move(box.refs.target);
  if (way === "later") await moved.promise;
  await box.settle();
  return box;
}

const WAYS = (["field", "button"] as const).flatMap((kind) =>
  (["press", "later", "code"] as const).map((way) => [kind, way] as const),
);

describe.each(WAYS)("focus moved to a %s above the scrolled part (%s)", (kind, way) => {
  afterEach(unmountAll);

  it("shows its whole box, as in a browser", async () => {
    const { offset } = await moveUp(kind, way);
    expect(offset()).toBe(0);
  });

  it("stays where it is scrolled with preventScroll", async () => {
    const { offset, end } = await moveUp(kind, way, { preventScroll: true });
    expect(offset()).toBe(end);
  });
});

describe("a press that only takes the focus", () => {
  afterEach(unmountAll);

  it("leaves the box where it is scrolled", async () => {
    const { view, settle, offset, end } = await scrolledToEnd("button", "press", () => undefined);
    await view.user.press(view.getByRole("button", { name: "go" }));
    await settle();
    expect(offset()).toBe(end);
  });
});
