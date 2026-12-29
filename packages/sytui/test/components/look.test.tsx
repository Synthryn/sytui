import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { ErrorBoundary } from "../../src/components/error-boundary/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { Sheet } from "../../src/components/sheet/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

const handles = new Map<string, DirectHandle>();
const keep = (id: string) => (handle: DirectHandle | null) => {
  if (handle !== null) handles.set(id, handle);
};
const rect = (id: string) => {
  const found = handles.get(id)?.getRect();
  if (!found) throw new Error(`${id} is not on the screen`);
  return found;
};

const Broken = (): ReactElement => {
  // oxlint-disable-next-line typescript/only-throw-error -- the case under test
  throw Object.create(null);
};

describe("the shared look", () => {
  afterEach(unmountAll);

  it("draws a control with an unknown size name at the default size", async () => {
    const props = { ref: keep("old") };
    // Only untyped code can pass a name the type does not list.
    Reflect.set(props, "size", "lg");
    await mount(
      h(
        "div",
        { className: "flex flex-row items-start" },
        h(Button, props, "old"),
        h(Button, { ref: keep("new") }, "new"),
      ),
      { columns: 30, rows: 6 },
    );
    expect(rect("old").height).toBe(rect("new").height);
  });

  it("insets the empty state of a list like its items", async () => {
    const view = await mount(
      h(ListBox, {
        "aria-label": "files",
        renderEmptyState: () => "Nothing here",
        children: [],
      }),
      { columns: 30, rows: 4 },
    );
    expect(view.frame().split("\n")[0]?.indexOf("Nothing"), view.frame()).toBe(1);
  });

  it("shows a thrown value that has no text form instead of failing again", async () => {
    const view = await mount(h(ErrorBoundary, null, h(Broken)), { columns: 50, rows: 6 });
    expect(view.frame()).toContain("[unprintable error]");
  });

  it("lets a string class restyle a sheet", async () => {
    await mount(
      h(
        Sheet,
        { defaultOpen: true, side: "right", className: "w-[20ch]", ref: keep("sheet") },
        "body",
      ),
      { columns: 80, rows: 10 },
    );
    expect(rect("sheet").width).toBe(20);
  });

  it("fills a wide select popup with its list", async () => {
    await mount(
      h(
        Select,
        { "aria-label": "size", defaultOpen: true, className: "flex flex-col w-[50ch]" },
        h(Button, { className: "w-full" }, h(SelectValue)),
        h(
          Popover,
          { ref: keep("popup") },
          h(ListBox, { ref: keep("list") }, h(ListBoxItem, { id: "a" }, "Small")),
        ),
      ),
      { columns: 60, rows: 14 },
    );
    expect(rect("list").width).toBeGreaterThanOrEqual(rect("popup").width - 2);
  });
});
