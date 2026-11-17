import { describe, expect, it } from "vitest";

import { SelectionController, type ControllerResult } from "../../src/controllers/index.ts";

function value<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const items = [
  { id: "a", label: "A" },
  { id: "b", label: "B" },
  { id: "disabled", label: "Disabled", disabled: true },
  { id: "d", label: "D" },
] as const;

describe("SelectionController", () => {
  it("uses stable IDs for bounded multiple and range selection", () => {
    const controller = new SelectionController({
      items,
      selectionMode: "multiple",
      selectedIds: ["a"],
    });

    const range = value(
      controller.dispatch({
        kind: "pointer",
        gesture: "activate",
        itemId: "d",
        modifiers: ["shift"],
      }),
    );
    expect(range).toMatchObject({
      commandId: "selection.select",
      changed: true,
      event: { kind: "range", itemId: "d", anchorId: "a", selectedIds: ["a", "b", "d"] },
      snapshot: {
        activeId: "d",
        activeIndex: 3,
        selectedId: "a",
        selectedIds: ["a", "b", "d"],
        selectedIndices: [0, 1, 3],
        selectionAnchorId: "a",
      },
    });

    const toggled = value(
      controller.dispatch({ kind: "command", commandId: "selection.toggle", itemId: "b" }),
    );
    expect(toggled).toMatchObject({
      event: { kind: "toggle", itemId: "b", anchorId: "b", selectedIds: ["a", "d"] },
      snapshot: { selectedIds: ["a", "d"], selectionAnchorId: "b" },
    });
    expect(
      controller.dispatch({ kind: "command", commandId: "selection.toggle", itemId: "disabled" }),
    ).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("retains active, selected, and range anchor IDs through reorder and removal", () => {
    const controller = new SelectionController({
      items,
      selectionMode: "multiple",
      selectedIds: ["a", "d"],
      activeId: "d",
      selectionAnchorId: "d",
    });

    const reordered = value(
      controller.setItems([
        { id: "d", label: "D" },
        { id: "a", label: "A" },
        { id: "disabled", label: "Disabled", disabled: true },
        { id: "b", label: "B" },
      ]),
    );
    expect(reordered).toMatchObject({
      activeId: "d",
      activeIndex: 0,
      selectedIds: ["a", "d"],
      selectedIndices: [0, 1],
      selectionAnchorId: "d",
    });

    const stableTarget = value(
      controller.dispatch({
        kind: "command",
        commandId: "selection.select",
        index: 0,
        itemId: "a",
      }),
    );
    expect(stableTarget.snapshot).toMatchObject({ activeId: "a", selectedIds: ["a"] });

    const removed = value(
      controller.setItems([
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ]),
    );
    expect(removed).toMatchObject({
      activeId: "a",
      selectedIds: ["a"],
      selectedIndices: [0],
      selectionAnchorId: "a",
    });
  });

  it("keeps navigation separate and reconciles controlled state", () => {
    const controller = new SelectionController({
      items,
      selectionMode: "multiple",
      selectedIds: ["a"],
      controlled: true,
    });

    const moved = value(controller.dispatch({ kind: "keyboard", key: "ArrowDown" }));
    expect(moved).toMatchObject({
      event: { kind: "focus", itemId: "b", selectedIds: ["a"] },
      snapshot: { activeId: "b", selectedIds: ["a"], selectionAnchorId: "a" },
    });
    const extended = value(
      controller.dispatch({ kind: "keyboard", key: "ArrowDown", modifiers: ["shift"] }),
    );
    expect(extended).toMatchObject({
      event: { kind: "range", itemId: "d", selectedIds: ["a", "b", "d"] },
      snapshot: { activeId: "d", selectedIds: ["a", "b", "d"], selectionAnchorId: "a" },
    });

    const reconciled = value(
      controller.setState({ activeId: "b", selectedIds: ["b"], selectionAnchorId: "b" }),
    );
    expect(reconciled).toMatchObject({
      activeId: "b",
      selectedIds: ["b"],
      selectedIndices: [1],
      selectionAnchorId: "b",
    });
    const unchanged = value(controller.dispatch({ kind: "command", commandId: "selection.next" }));
    expect(unchanged.snapshot.revision).toBe(reconciled.revision + 1n);
  });

  it("selects an uncontrolled replacement when the active item is filtered out", () => {
    const uncontrolled = new SelectionController({
      items: [
        { id: "hidden", label: "Hidden" },
        { id: "visible", label: "Visible" },
      ],
      selectedId: "hidden",
    });
    const filtered = value(uncontrolled.setItems([{ id: "visible", label: "Visible" }]));
    expect(filtered).toMatchObject({
      activeId: "visible",
      selectedId: "visible",
      selectedIds: ["visible"],
      selectedIndices: [0],
    });

    const controlled = new SelectionController({
      items: [
        { id: "hidden", label: "Hidden" },
        { id: "visible", label: "Visible" },
      ],
      selectedIds: ["hidden"],
      controlled: true,
    });
    const controlledFiltered = value(controlled.setItems([{ id: "visible", label: "Visible" }]));
    expect(controlledFiltered).toMatchObject({
      activeId: "visible",
      selectedIds: [],
      selectedIndices: [],
    });
  });

  it("bounds empty and disabled collections without inventing an index identity", () => {
    const controller = new SelectionController({
      items: [
        { id: "disabled-a", label: "A", disabled: true },
        { id: "disabled-b", label: "B", disabled: true },
      ],
      selectionMode: "multiple",
    });
    expect(controller.snapshot).toMatchObject({
      activeId: null,
      activeIndex: -1,
      selectedIds: [],
      selectedIndices: [],
      selectionAnchorId: null,
    });
    expect(
      controller.dispatch({ kind: "command", commandId: "selection.select-all" }),
    ).toMatchObject({
      ok: true,
      value: { changed: false, snapshot: { selectedIds: [] } },
    });
    expect(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });
});
