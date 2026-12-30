import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Dialog } from "../../src/components/dialog/index.ts";
import { DialogTrigger, Popover } from "../../src/components/popover/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Menu, MenuItem, MenuTrigger } from "../../src/components/menu/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { Text } from "../../src/components/text/index.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { Toolbar } from "../../src/components/toolbar/index.ts";
import { waitFor } from "../../src/testing.ts";
import { mount, unmountAll } from "./support.ts";

function focusedName(view: Awaited<ReturnType<typeof mount>>): string | undefined {
  const { nodes, focusedNodeId } = view.accessibility();
  return nodes.find((node) => node.id === focusedNodeId)?.name;
}

describe("keys inside a Toolbar", () => {
  afterEach(unmountAll);

  it("stay inside a popover opened from it", async () => {
    const view = await mount(
      h(
        Toolbar,
        { "aria-label": "Tools" },
        h(
          DialogTrigger,
          { defaultOpen: true },
          h(Button, null, "Open"),
          h(
            Popover,
            null,
            h(
              Dialog,
              { "aria-label": "Form" },
              h(Button, { autoFocus: true }, "one"),
              h(Button, null, "two"),
            ),
          ),
        ),
        h(Button, null, "behind"),
      ),
      { columns: 40, rows: 12 },
    );
    expect(focusedName(view)).toBe("one");
    // The first Tab only shows the focus ring that autoFocus left hidden.
    await view.user.keyboard("{Tab}{Tab}");
    expect(focusedName(view)).toBe("two");
    await view.user.keyboard("{ArrowRight}");
    expect(focusedName(view)).not.toBe("behind");
  });

  it("stay in a popover that holds only text, which Escape then closes", async () => {
    const view = await mount(
      h(
        Toolbar,
        { "aria-label": "Tools" },
        h(
          DialogTrigger,
          null,
          h(Button, null, "Open"),
          h(Popover, null, h(Text, null, "only words")),
        ),
        h(Button, null, "behind"),
      ),
      { columns: 40, rows: 12 },
    );
    // The first Tab only shows the focus ring.
    await view.user.keyboard("{Tab}{Enter}");
    await view.findByText("only words");
    await view.user.keyboard("{ArrowRight}{Escape}");
    await waitFor(() => expect(view.queryByText("only words")).toBeNull());
    expect(focusedName(view)).toBe("Open");
  });

  it.each([
    [
      "Menu",
      h(
        MenuTrigger,
        null,
        h(Button, null, "Open"),
        h(
          Popover,
          null,
          h(Menu, null, h(MenuItem, { id: "one" }, "one"), h(MenuItem, { id: "two" }, "two")),
        ),
      ),
    ],
    [
      "Select",
      h(
        Select,
        { "aria-label": "Open" },
        h(Button, null, h(SelectValue)),
        h(
          Popover,
          null,
          h(
            ListBox,
            null,
            h(ListBoxItem, { id: "one" }, "one"),
            h(ListBoxItem, { id: "two" }, "two"),
          ),
        ),
      ),
    ],
  ])(
    "stay in the list of a %s, and work in the toolbar again once it closes",
    async (_, control) => {
      const view = await mount(
        h(Toolbar, { "aria-label": "Tools" }, control, h(Button, null, "behind")),
        { columns: 40, rows: 12 },
      );
      // The first Tab only shows the focus ring.
      await view.user.keyboard("{Tab}{ArrowDown}");
      await view.findByText("two");
      expect(focusedName(view)).toBe("one");
      await view.user.keyboard("{ArrowRight}");
      expect(focusedName(view)).toBe("one");
      await view.user.keyboard("{ArrowDown}");
      expect(focusedName(view)).toBe("two");
      await view.user.keyboard("{Escape}");
      await waitFor(() => expect(view.queryByText("two")).toBeNull());
      await view.user.keyboard("{ArrowRight}");
      expect(focusedName(view)).toBe("behind");
    },
  );

  it("chooses a radio with an arrow without also moving past it", async () => {
    const view = await mount(
      h(
        Toolbar,
        { "aria-label": "Tools" },
        h(
          RadioGroup,
          { "aria-label": "Size", defaultValue: "1", orientation: "horizontal" },
          h(Radio, { value: "1" }, "1"),
          h(Radio, { value: "2" }, "2"),
          h(Radio, { value: "3" }, "3"),
        ),
      ),
      { columns: 40, rows: 6 },
    );
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("{ArrowRight}");
    expect(focusedName(view)).toBe("2");
  });
});
