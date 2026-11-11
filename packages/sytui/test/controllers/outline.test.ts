import { describe, expect, it } from "vitest";

import { OutlineController, type ControllerResult } from "../../src/controllers/index.ts";

function value<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.operation}`);
  return result.value;
}

describe("OutlineController", () => {
  it("projects lazy states, reads bounded rows, and keeps semantic selection", () => {
    const controller = new OutlineController({
      selectionMode: "multiple",
      items: [
        { id: "src", label: "src", hasChildren: true, loadState: "loading" },
        { id: "readme", label: "README.md" },
      ],
    });
    expect(controller.snapshot.visibleItems).toMatchObject([
      { id: "src", state: "loading", hasChildren: true },
      { id: "readme", state: "ready" },
    ]);
    expect(value(controller.readRows(0, 1))).toMatchObject({
      start: 0,
      end: 1,
      total: 2,
      rows: [{ id: "src" }],
      complete: false,
    });
    expect(controller.readRows(0, 257)).toMatchObject({ ok: false });

    value(controller.dispatch({ kind: "pointer", gesture: "activate", itemId: "readme" }));
    value(
      controller.dispatch({
        kind: "keyboard",
        key: "ArrowUp",
        modifiers: ["shift"],
      }),
    );
    expect(controller.snapshot.selectedIds).toEqual(["src", "readme"]);
    const loaded = value(controller.setChildren("src", [{ id: "main", label: "main.ts" }]));
    expect(loaded.visibleItems[0]).toMatchObject({ id: "src", state: "ready", hasChildren: true });
  });

  it("renames with explicit cancellation and rolls back stale edits", () => {
    const controller = new OutlineController({ items: [{ id: "one", label: "One" }] });
    value(controller.beginRename("one"));
    expect(controller.snapshot.editing).toMatchObject({ itemId: "one", draft: "One" });
    const revision = controller.snapshot.editing?.revision;
    expect(revision).toBe(1n);
    value(controller.setItems([{ id: "one", label: "Fresh" }]));
    const conflict = value(controller.commitRename("Stale", revision));
    expect(conflict).toMatchObject({
      kind: "revision-conflict",
      status: "rolled-back",
      operation: "rename",
      expectedRevision: 1n,
      actualRevision: 2n,
    });
    expect(controller.snapshot.editing).toBeNull();
    expect(controller.snapshot.items[0]?.label).toBe("Fresh");

    value(controller.beginRename("one"));
    const cancel = value(controller.cancelRename());
    expect(cancel).toMatchObject({ kind: "cancel", status: "cancelled", itemId: "one" });
    expect(controller.snapshot.editing).toBeNull();
  });

  it("supports reorder, reparent, indent/outdent, undo ownership, and redo", () => {
    const controller = new OutlineController({
      historyOwner: "editor",
      items: [
        {
          id: "a",
          label: "A",
          expanded: true,
          children: [{ id: "a1", label: "A1" }],
        },
        { id: "b", label: "B" },
        { id: "c", label: "C" },
      ],
    });
    const reorder = value(controller.reorder("c", "a", "before"));
    expect(reorder).toMatchObject({ kind: "reorder", status: "committed" });
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["c", "a", "b"]);
    value(controller.reparent("b", "a"));
    expect(controller.snapshot.items[1]?.children?.map((item) => item.id)).toEqual(["a1", "b"]);
    value(controller.outdent("b"));
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["c", "a", "b"]);
    value(controller.indent("b"));
    expect(controller.snapshot.items[1]?.children?.at(-1)?.id).toBe("b");

    expect(value(controller.undo("other"))).toMatchObject({
      kind: "undo",
      status: "owner-mismatch",
      historyOwner: "editor",
    });
    expect(value(controller.undo("editor"))).toMatchObject({ kind: "undo", status: "applied" });
    expect(value(controller.redo("editor"))).toMatchObject({ kind: "redo", status: "applied" });
  });

  it("reports an in-place reorder as a no-op without advancing the revision", () => {
    const controller = new OutlineController({
      items: [
        { id: "one", label: "One" },
        { id: "two", label: "Two" },
        { id: "three", label: "Three" },
      ],
    });
    value(controller.reorder("three", "two", "after"));
    const revision = controller.snapshot.revision;

    expect(value(controller.reorder("three", "two", "after"))).toMatchObject({
      kind: "reorder",
      status: "noop",
      revision,
    });
    expect(controller.snapshot.revision).toBe(revision);
  });

  it("captures pointer identity and delivers the same reorder receipt as keyboard commands", () => {
    const controller = new OutlineController({
      items: [
        { id: "one", label: "One" },
        { id: "two", label: "Two" },
      ],
    });
    const capture = value(
      controller.dispatch({
        kind: "pointer",
        gesture: "drag",
        phase: "press",
        pointerId: 7,
        itemId: "two",
      }),
    );
    expect(capture.receipt).toMatchObject({ kind: "capture", status: "captured", pointerId: 7 });
    expect(controller.snapshot.capturedPointerId).toBe(7);
    value(
      controller.dispatch({
        kind: "pointer",
        gesture: "drag",
        phase: "move",
        pointerId: 7,
        itemId: "two",
        dropTargetId: "one",
        dropPosition: "before",
      }),
    );
    const release = value(
      controller.dispatch({
        kind: "pointer",
        gesture: "drag",
        phase: "release",
        pointerId: 7,
        dropTargetId: "one",
        dropPosition: "before",
      }),
    );
    expect(release.receipt).toMatchObject({
      kind: "reorder",
      status: "committed",
      sourceId: "two",
    });
    expect(controller.snapshot.capturedPointerId).toBeNull();
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["two", "one"]);

    const unknown = controller.dispatch({
      kind: "pointer",
      gesture: "drag",
      phase: "press",
      pointerId: 8,
      itemId: "missing",
    });
    expect(unknown).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
  });

  it("accepts semantic source IDs for drag capture and adopts declared replacement selection", () => {
    const controller = new OutlineController({
      selectionMode: "multiple",
      items: [
        { id: "one", label: "One", selected: true },
        { id: "two", label: "Two" },
      ],
    });
    expect(controller.snapshot.selectedIds).toEqual(["one"]);
    value(
      controller.dispatch({
        kind: "pointer",
        gesture: "drag",
        phase: "press",
        pointerId: 9,
        sourceId: "two",
      }),
    );
    expect(controller.snapshot.capturedPointerId).toBe(9);
    value(
      controller.dispatch({
        kind: "pointer",
        gesture: "drag",
        phase: "cancel",
        pointerId: 9,
      }),
    );
    value(controller.setSelectedIds([]));
    const replaced = value(
      controller.setItems([
        { id: "one", label: "One" },
        { id: "two", label: "Two", selected: true },
      ]),
    );
    expect(replaced.selectedIds).toEqual(["two"]);
  });

  it("marks capture publication as changed and rejects a second source press", () => {
    const controller = new OutlineController({
      items: [
        { id: "one", label: "One" },
        { id: "two", label: "Two" },
      ],
    });
    const captured = value(
      controller.dispatch({
        kind: "pointer",
        gesture: "drag",
        phase: "press",
        pointerId: 3,
        itemId: "one",
      }),
    );
    expect(captured.changed).toBe(true);
    expect(
      controller.dispatch({
        kind: "pointer",
        gesture: "drag",
        phase: "press",
        pointerId: 3,
        itemId: "two",
      }),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
  });

  it("rejects invalid outline owners through command dispatch", () => {
    const controller = new OutlineController({ items: [{ id: "one", label: "One" }] });
    expect(
      controller.dispatch({
        kind: "command",
        commandId: "outline.rename",
        itemId: "one",
        text: "Updated",
        owner: "",
      }),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(controller.snapshot.items[0]?.label).toBe("One");
  });

  it("rejects visible-row reads after disposal", () => {
    const controller = new OutlineController({ items: [{ id: "one", label: "One" }] });
    expect(controller.dispose()).toMatchObject({ ok: true });
    expect(controller.readVisibleRows(0, 1)).toMatchObject({
      ok: false,
      error: { code: "controller-disposed", operation: "outline.read-rows" },
    });
  });

  it("rejects cyclic and oversized input without changing committed state", () => {
    const controller = new OutlineController({ items: [{ id: "one", label: "One" }] });
    const before = controller.snapshot.revision;
    type MutableTreeItem = { id: string; label: string; children?: MutableTreeItem[] };
    const cyclic: MutableTreeItem = { id: "cycle", label: "cycle" };
    cyclic.children = [cyclic];
    const rejected = controller.setItems([cyclic]);
    expect(rejected).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(controller.snapshot.revision).toBe(before);
  });
});
