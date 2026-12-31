import { createElement as h, useState, type ReactElement } from "react";
import { useListState, type Key, type Selection } from "react-stately";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Collection,
  Header,
  ListKeyboardDelegate,
  assertUniqueKeys,
  asCollectionItem,
  resolveCollectionChildren,
  selectItem,
  useCollectionSource,
  useFilter,
  type Filter,
  type ItemLayout,
} from "../../src/components/shared/collections/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { HarnessItem, HarnessListBox, HarnessSection } from "./collections-harness.ts";
import { mount, unmountAll } from "./support.ts";

const Pure = (props: { id: string; children?: string }): ReactElement =>
  h(HarnessItem, { ...props });
const Hooked = (): ReactElement => {
  useState(0);
  return h(HarnessItem, { id: "h" }, "H");
};
const keysOf = (selection: Selection | undefined): Key[] =>
  selection === undefined || selection === "all" ? [] : Array.from(selection);
const GRID: Record<string, { x: number; y: number }> = {
  a: { x: 0, y: 0 },
  b: { x: 1, y: 0 },
  c: { x: 0, y: 1 },
  d: { x: 1, y: 1 },
};

function gridCell(key: Key): { x: number; y: number } {
  const cell = GRID[String(key)];
  if (cell === undefined) throw new Error(`no grid cell for ${String(key)}`);
  return cell;
}
const fruit = ["Apple", "Banana", "Cherry", "Éclair"];
const staticItems = (): ReactElement[] =>
  fruit.map((name) => h(HarnessItem, { id: name.toLowerCase(), key: name }, name));
const focusAfter = async (
  view: Awaited<ReturnType<typeof mount>>,
  keys: string,
): Promise<string | null | undefined> => {
  await view.user.keyboard(keys);
  return getFocused()?.id;
};

describe("collections: builder", () => {
  afterEach(unmountAll);

  it("renders static items as options with names", async () => {
    const view = await mount(h(HarnessListBox, { "aria-label": "Fruit" }, ...staticItems()));
    expect(view.getByRole("listbox", { name: "Fruit" })).toMatchObject({
      role: "listbox",
      name: "Fruit",
    });
    expect(view.getByRole("option", { name: "Banana" })).toMatchObject({
      role: "option",
      name: "Banana",
    });
  });

  it("builds dynamic items from objects and keeps cached nodes for the same objects", async () => {
    const items = fruit.map((name) => ({ id: name.toLowerCase(), name }));
    let calls = 0;
    const render = (item: { id: string; name: string }): ReactElement => {
      calls += 1;
      return h(HarnessItem, { id: item.id }, item.name);
    };
    const view = await mount(h(HarnessListBox, { items, children: render }));
    const first = calls;
    expect(first).toBe(4);
    await view.rerender(h(HarnessListBox, { items: [...items], children: render }));
    expect(calls).toBe(first);
    view.getByRole("option", { name: "Cherry" });
  });

  it("dependencies invalidate the cached nodes", async () => {
    const items = [{ id: "a", name: "A" }];
    let calls = 0;
    const make =
      (suffix: string) =>
      (item: { id: string; name: string }): ReactElement => {
        calls += 1;
        return h(HarnessItem, { id: item.id }, `${item.name}${suffix}`);
      };
    const view = await mount(
      h(HarnessListBox, { items, dependencies: ["x"], children: make("x") }),
    );
    await view.rerender(h(HarnessListBox, { items, dependencies: ["x"], children: make("x") }));
    expect(calls).toBe(1);
    await view.rerender(h(HarnessListBox, { items, dependencies: ["y"], children: make("y") }));
    expect(calls).toBe(2);
    view.getByText("Ay");
  });

  it("sections: Header becomes the section's rendered content and navigation crosses sections", async () => {
    const view = await mount(
      h(
        HarnessListBox,
        { "aria-label": "Grouped" },
        h(
          HarnessSection,
          { id: "s1", "aria-label": "First" },
          h(Header, null, "First"),
          h(HarnessItem, { id: "a" }, "A"),
        ),
        h(
          HarnessSection,
          { id: "s2", "aria-label": "Second" },
          h(Header, null, "Second"),
          h(Collection<{ id: string }>, {
            items: [{ id: "b" }, { id: "c" }],
            children: (item: { id: string }) => h(HarnessItem, { id: item.id }, item.id),
          }),
        ),
      ),
    );
    view.getByRole("group", { name: "Second" });
    expect(await focusAfter(view, "{Tab}")).toBe("opt-a");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("opt-b");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("opt-c");
    expect(await focusAfter(view, "{ArrowUp}{ArrowUp}")).toBe("opt-a");
  });

  it("expands pure wrapper item types and reports hook wrappers actionably", async () => {
    const view = await mount(h(HarnessListBox, null, h(Pure, { id: "p", key: "p" }, "Pure")));
    view.getByRole("option", { name: "Pure" });

    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let message = "";
    function Probe(): ReactElement {
      const [count] = useState(7);
      try {
        void resolveCollectionChildren(h(Hooked));
      } catch (error) {
        message = String(error);
      }
      return h("text", null, `count ${String(count)}`);
    }
    const probe = await mount(h(Probe));
    spy.mockRestore();
    expect(message).toMatch(/<Hooked> cannot be resolved as a collection item type/u);
    expect(message).toMatch(/cannot use hooks/u);
    probe.getByText("count 7");
  });

  it("asCollectionItem lets a hook wrapper be an item type", async () => {
    const Wrapped = asCollectionItem(function Wrapped(props: { id: string; children?: string }) {
      useState(0);
      return h(HarnessItem, props);
    }, HarnessItem);
    const view = await mount(h(HarnessListBox, null, h(Wrapped, { id: "w", key: "w" }, "Wrapped")));
    expect(view.getByRole("option", { name: "Wrapped" })).toMatchObject({
      role: "option",
      name: "Wrapped",
    });
  });

  it("rejects duplicate keys", async () => {
    let keys: Key[] = [];
    function Probe(): ReactElement {
      const source = useCollectionSource<unknown>({
        children: [
          h(HarnessItem, { id: "d", key: "1" }, "One"),
          h(HarnessItem, { id: "d", key: "2" }, "Two"),
        ],
      });
      const state = useListState<unknown>(source);
      keys = [...state.collection.getKeys()];
      expect(() => assertUniqueKeys(state.collection)).toThrow(/Duplicate key "d"/u);
      return h("text", null, "ok");
    }
    await mount(h(Probe));
    expect(keys).toEqual(["d"]);
  });
});

describe("collections: keyboard, typeahead and selection", () => {
  afterEach(() => {
    vi.useRealTimers();
    return unmountAll();
  });

  it("Tab reaches one stop; arrows, Home, End, wrap and paging move focus; disabled keys are skipped", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h("view", { id: "lead", focusable: true }, h("text", null, "lead")),
        h(
          HarnessListBox,
          { disabledKeys: ["banana"], pageSize: 2, shouldFocusWrap: true },
          ...staticItems(),
        ),
        h("view", { id: "after", focusable: true }, h("text", null, "after")),
      ),
    );
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("opt-apple");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("opt-cherry");
    expect(await focusAfter(view, "{End}")).toBe("opt-éclair");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("opt-apple");
    expect(await focusAfter(view, "{ArrowUp}")).toBe("opt-éclair");
    expect(await focusAfter(view, "{Home}")).toBe("opt-apple");
    expect(await focusAfter(view, "{PageDown}")).toBe("opt-éclair");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
  });

  it("disabledBehavior selection keeps disabled items focusable but unselectable", async () => {
    const picks: Selection[] = [];
    const view = await mount(
      h(
        HarnessListBox,
        {
          disabledKeys: ["banana"],
          disabledBehavior: "selection",
          selectionMode: "multiple",
          onSelectionChange: (keys) => picks.push(keys),
        },
        ...staticItems(),
      ),
    );
    await view.user.keyboard("{Tab}{ArrowDown}");
    expect(getFocused()?.id).toBe("opt-banana");
    await view.user.keyboard("{Space}");
    expect(picks).toEqual([]);
  });

  it("typeahead matches prefixes, ignores case and accents, and resets after a pause", async () => {
    const view = await mount(h(HarnessListBox, null, ...staticItems()));
    await view.user.keyboard("{Tab}");
    // Frozen clock: the typed prefix expires only when the test advances time.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    expect(await focusAfter(view, "c")).toBe("opt-cherry");
    expect(await focusAfter(view, "e")).toBe("opt-cherry");
    await vi.advanceTimersByTimeAsync(1100);
    expect(await focusAfter(view, "e")).toBe("opt-éclair");
    await vi.advanceTimersByTimeAsync(1100);
    expect(await focusAfter(view, "b")).toBe("opt-banana");
  });

  it("typeahead starts over exactly a second after the last character, and leaves no timer behind", async () => {
    const view = await mount(h(HarnessListBox, null, ...staticItems()));
    await view.user.keyboard("{Tab}");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const idle = vi.getTimerCount();
    expect(await focusAfter(view, "c")).toBe("opt-cherry");
    await vi.advanceTimersByTimeAsync(999);
    expect(await focusAfter(view, "h")).toBe("opt-cherry");
    await vi.advanceTimersByTimeAsync(999);
    // "che", not a search for "e": the pause counts from the last character, not from the first.
    expect(await focusAfter(view, "e")).toBe("opt-cherry");
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.getTimerCount()).toBe(idle);
    expect(await focusAfter(view, "e")).toBe("opt-éclair");
    expect(vi.getTimerCount()).toBe(idle + 1);
    await view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("typeahead does the same work for each character of a long run, and still finds a long name", async () => {
    const longName = `Date ${"palm ".repeat(80)}`.trim();
    const items = [...staticItems(), h(HarnessItem, { id: "date", key: "date" }, longName)];
    const view = await mount(h(HarnessListBox, null, ...items));
    await view.user.keyboard("{Tab}");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const search = vi.spyOn(ListKeyboardDelegate.prototype, "getKeyForSearch");
    const charactersCompared = async (keys: string): Promise<number> => {
      search.mockClear();
      await view.user.keyboard(keys);
      const compared = search.mock.calls.reduce((sum, [text]) => sum + text.length, 0);
      await vi.advanceTimersByTimeAsync(1100);
      return compared;
    };
    try {
      const short = await charactersCompared("x".repeat(500));
      const long = await charactersCompared("x".repeat(1000));
      expect(short).toBeGreaterThan(0);
      expect(long).toBeLessThanOrEqual(2 * short);
    } finally {
      search.mockRestore();
    }
    expect(await focusAfter(view, longName)).toBe("opt-date");
  });

  it("selection: single replaces, toggle multiple toggles, replace behaviour follows focus, Shift extends, Ctrl+A and Escape", async () => {
    const view = await mount(h(HarnessListBox, null, ...staticItems()));
    await view.user.press(view.getByRole("option", { name: "Cherry" }));
    view.getByRole("option", { name: "Cherry", selected: true });
    await view.unmount();

    const multi: Selection[] = [];
    const toggled = await mount(
      h(
        HarnessListBox,
        { selectionMode: "multiple", onSelectionChange: (keys) => multi.push(keys) },
        ...staticItems(),
      ),
    );
    await toggled.user.keyboard("{Tab}{Space}{ArrowDown}{Space}");
    toggled.getByRole("option", { selected: true, name: "Apple" });
    toggled.getByRole("option", { selected: true, name: "Banana" });
    await toggled.user.keyboard("{Escape}");
    expect(keysOf(multi.at(-1))).toEqual([]);
    await toggled.user.keyboard("{Ctrl+a}");
    expect(multi.at(-1)).toEqual("all");
    await toggled.unmount();

    const replace = await mount(
      h(
        HarnessListBox,
        { selectionMode: "multiple", selectionBehavior: "replace" },
        ...staticItems(),
      ),
    );
    await replace.user.keyboard("{Tab}{ArrowDown}");
    replace.getByRole("option", { selected: true, name: "Banana" });
    await replace.user.keyboard("{Shift+ArrowDown}");
    replace.getByRole("option", { selected: true, name: "Cherry" });
    replace.getByRole("option", { selected: true, name: "Banana" });
  });

  it("disallowEmptySelection keeps the last selection; selectionMode none selects nothing; Enter runs onAction", async () => {
    const actions: Key[] = [];
    const view = await mount(
      h(
        HarnessListBox,
        { selectionMode: "none", onAction: (key) => actions.push(key) },
        ...staticItems(),
      ),
    );
    await view.user.keyboard("{Tab}{ArrowDown}{Enter}");
    expect(actions).toEqual(["banana"]);
    await view.unmount();

    const kept = await mount(
      h(
        HarnessListBox,
        { defaultSelectedKeys: new Set(["apple"]), disallowEmptySelection: true },
        ...staticItems(),
      ),
    );
    await kept.user.keyboard("{Tab}{Space}");
    kept.getByRole("option", { name: "Apple", selected: true });
  });

  it("moves focus on when the focused item disappears", async () => {
    const view = await mount(h(HarnessListBox, null, ...staticItems()));
    await view.user.keyboard("{Tab}{ArrowDown}");
    expect(getFocused()?.id).toBe("opt-banana");
    await view.rerender(h(HarnessListBox, null, ...staticItems().filter((_, i) => i !== 1)));
    await view.user.keyboard("{ArrowDown}");
    expect(getFocused()?.id).toBe("opt-éclair");
  });
});

describe("collections: delegate, selectItem and useFilter", () => {
  afterEach(unmountAll);

  it("grid layout keeps Up/Down in the column; rtl swaps Left/Right; rect paging", async () => {
    let probe: ListKeyboardDelegate | undefined;
    const itemLayout: ItemLayout = {
      getItemRect: (key) => {
        const cell = gridCell(key);
        return { ...cell, width: 1, height: 1 };
      },
      getVisibleRect: () => ({ x: 0, y: 0, width: 2, height: 2 }),
    };
    function Probe(): ReactElement {
      const source = useCollectionSource<unknown>({
        children: [
          ["a", "b", "c", "d"].map((id) => h(HarnessItem, { id, key: id, textValue: id }, id)),
        ],
      });
      const state = useListState<unknown>(source);
      probe = new ListKeyboardDelegate({
        collection: state.collection,
        layout: "grid",
        itemLayout,
        direction: "rtl",
      });
      return h("text", null, "x");
    }
    await mount(h(Probe));
    expect(probe?.getKeyBelow("a")).toBe("c");
    expect(probe?.getKeyAbove("d")).toBe("b");
    expect(probe?.getKeyRightOf("b")).toBe("a");
    expect(probe?.getKeyLeftOf("a")).toBe("b");
    expect(probe?.getKeyPageBelow("a")).toBe("c");
  });

  it("selectItem honours modifiers", () => {
    const calls: string[] = [];
    const manager: Parameters<typeof selectItem>[0] = {
      selectionMode: "multiple",
      selectionBehavior: "replace",
      toggleSelection: () => calls.push("toggle"),
      extendSelection: () => calls.push("extend"),
      replaceSelection: () => calls.push("replace"),
      select: () => calls.push("select"),
    };
    selectItem(manager, "k", { pointerType: "mouse" });
    selectItem(manager, "k", { pointerType: "mouse", modifiers: ["shift"] });
    selectItem(manager, "k", { pointerType: "mouse", modifiers: ["ctrl"] });
    selectItem(manager, "k", { pointerType: "keyboard", modifiers: ["ctrl"] });
    expect(calls).toEqual(["replace", "extend", "toggle", "toggle"]);
  });

  it("useFilter matches case- and accent-insensitively", async () => {
    let filter: Filter | undefined;
    function Probe(): ReactElement {
      filter = useFilter();
      return h("text", null, "f");
    }
    await mount(h(Probe));
    expect(filter?.contains("Crème brûlée", "BRULEE")).toBe(true);
    expect(filter?.startsWith("Apple", "app")).toBe(true);
    expect(filter?.endsWith("Apple", "PLE")).toBe(true);
    expect(filter?.contains("Apple", "z")).toBe(false);
  });
});
