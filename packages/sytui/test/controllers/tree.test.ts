import { describe, expect, it } from "vitest";

import {
  TreeController,
  type ControllerResult,
  type TreeSnapshot,
} from "../../src/controllers/index.ts";

function requireSuccess<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
  return result.value;
}

const items = [
  {
    id: "root",
    label: "Root",
    children: [
      { id: "child", label: "Child", children: [{ id: "leaf", label: "Leaf" }] },
      { id: "disabled", label: "Disabled", disabled: true },
    ],
  },
  { id: "sibling", label: "Sibling" },
] as const;

describe("TreeController", () => {
  it("uses roving focus across bounded visible traversal and parent/child routes", () => {
    const controller = new TreeController({ items });
    expect(controller.snapshot).toMatchObject({
      activeIndex: 0,
      activeId: "root",
      visibleItems: [
        { id: "root", expanded: false },
        { id: "sibling", expanded: false },
      ],
    });

    const expanded = requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" }));
    expect(expanded).toMatchObject({
      commandId: "tree.child",
      changed: true,
      snapshot: {
        activeId: "root",
        visibleItems: [
          { id: "root", expanded: true },
          { id: "child", depth: 1 },
          { id: "disabled", disabled: true },
          { id: "sibling", depth: 0 },
        ],
      },
    });

    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" })),
    ).toMatchObject({ commandId: "tree.child", snapshot: { activeId: "child" } });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })),
    ).toMatchObject({ commandId: "tree.next", snapshot: { activeId: "sibling" } });
    expect(requireSuccess(controller.dispatch({ kind: "keyboard", key: "Home" }))).toMatchObject({
      commandId: "tree.first",
      snapshot: { activeId: "root" },
    });
    expect(requireSuccess(controller.dispatch({ kind: "keyboard", key: "End" }))).toMatchObject({
      commandId: "tree.last",
      snapshot: { activeId: "sibling" },
    });

    requireSuccess(controller.dispatch({ kind: "keyboard", key: "Home" }));
    requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" }));
    requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" }));
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowLeft" })),
    ).toMatchObject({ snapshot: { activeId: "child" } });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowLeft" })),
    ).toMatchObject({ snapshot: { activeId: "root" } });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowLeft" })),
    ).toMatchObject({
      snapshot: {
        activeId: "root",
        visibleItems: [
          { id: "root", expanded: false },
          { id: "sibling", expanded: false },
        ],
      },
    });
  });

  it("selects pointer targets and rejects disabled or hidden indices", () => {
    const controller = new TreeController({ items, selectedId: "child" });
    expect(controller.snapshot).toMatchObject({ activeId: "root", selectedId: "child" });

    requireSuccess(controller.dispatch({ kind: "command", commandId: "tree.expand" }));
    const selected = requireSuccess(
      controller.dispatch({ kind: "pointer", gesture: "activate", index: 1 }),
    );
    expect(selected).toMatchObject({
      commandId: "tree.select",
      snapshot: { activeId: "child", selectedId: "child" },
    });
    expect(controller.dispatch({ kind: "pointer", gesture: "activate", index: 2 })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(
      controller.dispatch({ kind: "command", commandId: "tree.select", index: 99 }),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
  });

  it("recovers focus when a targeted structural command is already a no-op", () => {
    const controller = new TreeController({
      items: [
        { id: "first", label: "First" },
        { id: "second", label: "Second" },
      ],
    });

    const targeted = requireSuccess(
      controller.dispatch({
        kind: "command",
        commandId: "tree.child",
        index: 1,
      }),
    );
    expect(targeted).toMatchObject({ changed: true, snapshot: { activeId: "second" } });

    const repeated = requireSuccess(
      controller.dispatch({
        kind: "command",
        commandId: "tree.child",
        index: 1,
      }),
    );
    expect(repeated).toMatchObject({ changed: false, snapshot: { activeId: "second" } });

    const recovered = requireSuccess(
      controller.dispatch({
        kind: "command",
        commandId: "tree.child",
        index: 0,
      }),
    );
    expect(recovered).toMatchObject({ changed: true, snapshot: { activeId: "first" } });
  });

  it("keeps left and right structural routes distinct at every tree level", () => {
    const controller = new TreeController({
      items: [
        {
          id: "root",
          label: "Root",
          expanded: true,
          children: [{ id: "child", label: "Child", children: [{ id: "leaf", label: "Leaf" }] }],
        },
      ],
    });

    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowLeft" })),
    ).toMatchObject({
      commandId: "tree.parent",
      snapshot: { activeId: "root", visibleItems: [{ id: "root", expanded: false }] },
    });
    const expanded = requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" }));
    expect(expanded).toMatchObject({ commandId: "tree.child", snapshot: { activeId: "root" } });
    expect(expanded.snapshot.visibleItems[0]).toMatchObject({ id: "root", expanded: true });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" })),
    ).toMatchObject({ commandId: "tree.child", snapshot: { activeId: "child" } });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" })),
    ).toMatchObject({ commandId: "tree.child", snapshot: { activeId: "child" } });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowLeft" })),
    ).toMatchObject({ commandId: "tree.parent", snapshot: { activeId: "child" } });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowLeft" })),
    ).toMatchObject({ commandId: "tree.parent", snapshot: { activeId: "root" } });
  });

  it("moves to the next enabled label for keyboard and explicit typeahead", () => {
    const controller = new TreeController({
      items: [
        { id: "alpha", label: "Alpha" },
        { id: "branch", label: "Branch" },
        { id: "disabled", label: "Branch copy", disabled: true },
        { id: "beta", label: "Beta" },
      ],
    });

    expect(requireSuccess(controller.dispatch({ kind: "keyboard", key: "b" }))).toMatchObject({
      commandId: "tree.typeahead",
      snapshot: { activeId: "branch" },
    });
    expect(
      requireSuccess(
        controller.dispatch({ kind: "command", commandId: "tree.typeahead", text: "be" }),
      ),
    ).toMatchObject({ commandId: "tree.typeahead", snapshot: { activeId: "beta" } });
    expect(requireSuccess(controller.dispatch({ kind: "keyboard", key: "b" }))).toMatchObject({
      commandId: "tree.typeahead",
      snapshot: { activeId: "branch" },
    });
    expect(controller.dispatch({ kind: "command", commandId: "tree.typeahead" })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("keeps lazy state visible while loading and hides stale children on error", () => {
    const controller = new TreeController({
      items: [{ id: "root", label: "Root", hasChildren: true, expanded: true }],
    });
    expect(controller.snapshot.visibleItems).toEqual([
      expect.objectContaining({ id: "root", state: "unloaded", expanded: true }),
    ]);
    expect(requireSuccess(controller.setLoading("root"))).toMatchObject({
      visibleItems: [expect.objectContaining({ id: "root", state: "loading", error: null })],
    });
    expect(
      requireSuccess(controller.setChildren("root", [{ id: "child", label: "Child" }])),
    ).toMatchObject({
      visibleItems: [
        expect.objectContaining({ id: "root", state: "ready", expanded: true }),
        expect.objectContaining({ id: "child", parentId: "root" }),
      ],
    });
    expect(requireSuccess(controller.setError("root", "offline"))).toMatchObject({
      visibleItems: [expect.objectContaining({ id: "root", state: "error", error: "offline" })],
    });
  });

  it("commits disabled and label changes during a bounded resize replacement", () => {
    const controller = new TreeController({
      items: [
        { id: "one", label: "One" },
        { id: "two", label: "Two" },
      ],
    });
    const changed = requireSuccess(
      controller.setItems([
        { id: "one", label: "Renamed", disabled: true },
        { id: "two", label: "Two" },
      ]),
    );
    expect(changed).toMatchObject({
      revision: 1n,
      activeId: "two",
      visibleItems: [
        { id: "one", label: "Renamed", disabled: true },
        { id: "two", label: "Two", disabled: false },
      ],
    });
  });

  it("skips disabled immediate children while preserving an all-disabled no-op", () => {
    const controller = new TreeController({
      items: [
        {
          id: "root",
          label: "Root",
          children: [
            { id: "disabled", label: "Disabled", disabled: true },
            { id: "enabled", label: "Enabled" },
          ],
        },
      ],
    });
    requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" }));
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" })),
    ).toMatchObject({ changed: true, snapshot: { activeId: "enabled" } });

    const allDisabled = new TreeController({
      items: [
        {
          id: "root",
          label: "Root",
          children: [
            { id: "disabled-one", label: "Disabled one", disabled: true },
            { id: "disabled-two", label: "Disabled two", disabled: true },
          ],
        },
      ],
    });
    requireSuccess(allDisabled.dispatch({ kind: "keyboard", key: "ArrowRight" }));
    expect(
      requireSuccess(allDisabled.dispatch({ kind: "keyboard", key: "ArrowRight" })),
    ).toMatchObject({ changed: false, snapshot: { activeId: "root" } });
  });

  it("preserves bounded identity while replacing tree data", () => {
    const controller = new TreeController({ items: [{ id: "one", label: "One" }] });
    requireSuccess(controller.dispatch({ kind: "command", commandId: "tree.select" }));
    const same = requireSuccess(controller.setItems([{ id: "one", label: "One" }]));
    expect(same.revision).toBe(1n);

    const replaced = requireSuccess(
      controller.setItems([
        { id: "one", label: "One" },
        { id: "two", label: "Two" },
      ]),
    );
    expect(replaced).toMatchObject({ activeId: "one", selectedId: "one" });
    expect(replaced).toSatisfy((snapshot: TreeSnapshot) => Object.isFrozen(snapshot.items));
  });

  it("reconciles a selection that becomes disabled or disappears", () => {
    const controller = new TreeController({
      items: [
        { id: "root", label: "Root" },
        { id: "selected", label: "Selected" },
      ],
      selectedId: "selected",
    });

    const disabled = requireSuccess(
      controller.setItems([
        { id: "root", label: "Root" },
        { id: "selected", label: "Selected", disabled: true },
        { id: "replacement", label: "Replacement", selected: true },
      ]),
    );
    expect(disabled).toMatchObject({
      activeId: "replacement",
      selectedId: "replacement",
      visibleItems: [
        { id: "root", selected: false },
        { id: "selected", disabled: true, selected: false },
        { id: "replacement", selected: true },
      ],
    });

    const removed = requireSuccess(controller.setItems([{ id: "root", label: "Root" }]));
    expect(removed).toMatchObject({ activeId: "root", selectedId: null });
  });

  it("adopts a replacement's declared selection after an unselected update", () => {
    const controller = new TreeController({ items: [{ id: "one", label: "One" }] });
    const replaced = requireSuccess(
      controller.setItems([
        { id: "one", label: "One" },
        { id: "selected", label: "Selected", selected: true },
      ]),
    );

    expect(replaced).toMatchObject({ selectedId: "selected", selectedIds: ["selected"] });
    expect(replaced.visibleItems).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "selected", selected: true })]),
    );
  });

  it("fails closed for duplicate IDs and excessive depth", () => {
    expect(
      () =>
        new TreeController({
          items: [
            { id: "x", label: "x" },
            { id: "x", label: "y" },
          ],
        }),
    ).toThrow("duplicate tree item");
    let nested: { id: string; label: string; children?: (typeof nested)[] } = {
      id: "0",
      label: "0",
    };
    for (let index = 1; index <= 65; index += 1) {
      nested = { id: String(index), label: String(index), children: [nested] };
    }
    expect(() => new TreeController({ items: [nested] })).toThrow("tree depth exceeds");

    type MutableTreeItem = { id: string; label: string; children?: MutableTreeItem[] };
    const cyclic: MutableTreeItem = { id: "cycle", label: "Cycle" };
    cyclic.children = [cyclic];
    expect(() => new TreeController({ items: [cyclic] })).toThrow("tree contains a cycle");
  });
});
