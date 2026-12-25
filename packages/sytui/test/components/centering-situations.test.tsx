import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Button,
  Disclosure,
  DisclosurePanel,
  ToggleButton,
} from "../../src/components/index.ts";
import { Tab, TabList, Tabs } from "../../src/components/tabs/index.ts";
import { find, must, offCentre } from "./centering-support.ts";
import { boxes } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

/** Each control, and how to give it a class of its own. */
const CONTROLS: readonly (readonly [string, string, (className: string) => ReactElement])[] = [
  ["Button", "button", (className) => h(Button, { className }, "Save")],
  ["ToggleButton", "button", (className) => h(ToggleButton, { className }, "Save")],
  [
    "Tab",
    "tab",
    (className) =>
      h(
        Tabs,
        null,
        h(
          TabList,
          { "aria-label": "t", className: "flex flex-col" },
          h(Tab, { id: "a", className }, "Save"),
        ),
      ),
  ],
];

const SITUATIONS = [
  ["full width", "w-full"],
  ["five rows tall", "h-[5rem]"],
  ["two rows tall", "h-[2rem]"],
] as const;

describe("a label stays in the middle when its control grows", () => {
  afterEach(unmountAll);

  for (const [name, role, control] of CONTROLS) {
    it.each(SITUATIONS)(`${name}, %s`, async (_situation, classes) => {
      const view = await mount(h("div", { className: "flex flex-col w-[24ch]" }, control(classes)));
      const box = must(boxes(role)[0], role);
      const at = find(view, "Save"); // throws when the label is not drawn at all
      expect(offCentre(at.row, box)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(at.column - box.column - (box.width - "Save".length) / 2)).toBeLessThanOrEqual(
        0.5,
      );
    });
  }

  it("a disclosure title stays at the left of a wide parent", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col w-[24ch]" },
        h(
          Disclosure,
          null,
          h(Button, { slot: "trigger" }, "Details"),
          h(DisclosurePanel, null, "Panel"),
        ),
      ),
    );
    const box = must(boxes("button")[0], "button");
    expect(box.width).toBe(24);
    expect(find(view, "Details").column - box.column).toBeLessThanOrEqual(2);
  });
});
