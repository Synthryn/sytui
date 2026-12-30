import { createElement as h } from "react";
import type { Selection } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import * as C from "../../src/components/index.ts";
import type { TestHandle } from "../../src/testing.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll } from "./support.ts";

function cellOf({ bounds }: TestHandle): { column: number; row: number } {
  if (bounds === null) throw new Error("not painted");
  return { column: bounds.column, row: bounds.row };
}

/** The keys of a selection; "all" stays one entry. */
function listed(keys: Selection): unknown[] {
  return keys === "all" ? [keys] : Array.from(keys);
}

describe("collections and the Tab key", () => {
  afterEach(unmountAll);

  const empty = { "aria-label": "Results", renderEmptyState: () => "Nothing" };

  it.each([
    ["ListBox", h(C.ListBox, empty)],
    ["GridList", h(C.GridList, empty)],
  ])("an empty %s driven by an Autocomplete is no Tab stop", async (_name, list) => {
    const view = await mount(
      h(
        "div",
        null,
        h(
          C.Autocomplete,
          null,
          h(
            C.SearchField,
            { "aria-label": "Search", autoFocus: true },
            h(C.Input, { id: "query" }),
          ),
          list,
        ),
        h(C.Button, { id: "after" }, "After"),
      ),
    );
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("after");
  });

  it("does not select again after the person removed the selection with Ctrl+click", async () => {
    const calls: unknown[][] = [];
    const view = await mount(
      h(
        "div",
        null,
        h(
          C.ListBox,
          {
            "aria-label": "L",
            selectionMode: "multiple",
            selectionBehavior: "replace",
            onSelectionChange: (keys) => calls.push(listed(keys)),
          },
          h(C.ListBoxItem, { id: "a" }, "Apple"),
          h(C.ListBoxItem, { id: "b" }, "Berry"),
        ),
        h(C.Button, null, "Last"),
      ),
    );
    const cell = cellOf(view.getByText("Berry"));
    await view.user.pointer(cell);
    await view.user.pointer({ ...cell, modifiers: ["ctrl"] });
    await view.user.keyboard("{Tab}");
    expect(calls).toEqual([["b"], []]);
  });
});
