import { createElement as h, Profiler, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { FRUIT } from "./list-support.ts";
import { mount, unmountAll } from "./support.ts";

let commits = 0;

function select(): ReactElement {
  return h(
    Profiler,
    {
      id: "select",
      onRender: () => {
        commits += 1;
      },
    },
    h(
      Select,
      { "aria-label": "Fruit" },
      h(Button, null, h(SelectValue)),
      h(
        Popover,
        null,
        h(
          ListBox,
          null,
          ...FRUIT.map((name) => h(ListBoxItem, { id: name.toLowerCase(), key: name }, name)),
        ),
      ),
    ),
  );
}

describe("Select selection latency", () => {
  afterEach(unmountAll);

  it("commits twice per arrow key (the focused key, then the focus move), blur and focus together", async () => {
    const view = await mount(select(), { columns: 40, rows: 16 });
    await view.user.press(view.getByText("Select an item"));
    const steps = [
      "{ArrowDown}",
      "{ArrowDown}",
      "{ArrowUp}",
      "{ArrowDown}",
      "{ArrowUp}",
      "{ArrowUp}",
    ];
    const per: number[] = [];
    for (const step of steps) {
      const before = commits;
      await view.user.keyboard(step);
      per.push(commits - before);
    }
    expect(per).toEqual([2, 2, 2, 2, 2, 2]);
  });
});
