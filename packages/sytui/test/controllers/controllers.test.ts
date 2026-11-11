import { describe, expect, it } from "vitest";

import {
  DialogController,
  SelectionController,
  TabsController,
  TranscriptController,
  TextInputController,
  VirtualizationController,
  type ControllerResult,
  type VirtualizationMeasuredCommit,
  type VirtualizationMeasuredTarget,
  type VirtualizationVisibleChildAnchor,
} from "../../src/controllers/index.ts";

function requireSuccess<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
  return result.value;
}

describe("SyTUI headless controllers", () => {
  it("keeps keyboard, pointer, and command selection on one semantic path", () => {
    const controller = new SelectionController({
      items: [
        { id: "one", label: "one" },
        { id: "two", label: "two" },
        { id: "three", label: "three" },
      ],
    });
    const revisions: bigint[] = [];
    const unsubscribe = controller.subscribe((snapshot) => revisions.push(snapshot.revision));

    const keyboard = requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowDown" }));
    const pointer = requireSuccess(
      controller.dispatch({ kind: "pointer", gesture: "activate", index: 2 }),
    );
    const command = requireSuccess(
      controller.dispatch({ kind: "command", commandId: "selection.select", index: 1 }),
    );

    expect(keyboard.commandId).toBe("selection.next");
    expect(pointer.commandId).toBe("selection.select");
    expect(command.commandId).toBe(pointer.commandId);
    expect(command.snapshot.activeIndex).toBe(1);
    expect(command.snapshot.selectedIndices).toEqual([1]);
    expect(revisions).toEqual([1n, 2n, 3n]);
    unsubscribe();
    expect(controller.dispose()).toEqual({ ok: true, value: null });
    expect(controller.dispatch({ kind: "command", commandId: "selection.next" })).toMatchObject({
      ok: false,
      error: { code: "controller-disposed" },
    });
  });

  it("skips disabled items for every selection route", () => {
    const controller = new SelectionController({
      items: [
        { id: "one", label: "one" },
        { id: "disabled", label: "disabled", disabled: true },
        { id: "three", label: "three" },
      ],
      selectedIndex: 1,
      loop: true,
    });

    expect(controller.snapshot).toMatchObject({ activeIndex: 0, selectedIndices: [0] });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })),
    ).toMatchObject({
      snapshot: { activeIndex: 2 },
    });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })),
    ).toMatchObject({
      snapshot: { activeIndex: 0 },
    });
    expect(controller.dispatch({ kind: "pointer", gesture: "activate", index: 1 })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });

    const empty = new SelectionController({
      items: [
        { id: "disabled-one", label: "one", disabled: true },
        { id: "disabled-two", label: "two", disabled: true },
      ],
    });
    expect(empty.snapshot).toMatchObject({ activeIndex: -1, selectedIndices: [] });
    expect(empty.dispatch({ kind: "keyboard", key: "ArrowDown" })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("navigates tabs horizontally without removing vertical selection keys", () => {
    const controller = new TabsController({
      items: [
        { id: "one", label: "one" },
        { id: "disabled", label: "disabled", disabled: true },
        { id: "three", label: "three" },
      ],
      loop: true,
    });

    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" })),
    ).toMatchObject({
      commandId: "selection.next",
      snapshot: { activeIndex: 2 },
    });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowLeft" })),
    ).toMatchObject({
      commandId: "selection.previous",
      snapshot: { activeIndex: 0 },
    });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })),
    ).toMatchObject({
      commandId: "selection.next",
      snapshot: { activeIndex: 2 },
    });
    expect(controller.dispatch({ kind: "pointer", gesture: "activate", index: 1 })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("traps dialog dismissal and preserves text editing state", () => {
    const dialog = new DialogController({ focusableIds: ["confirm", "cancel"] });
    expect(requireSuccess(dialog.open("open-button")).open).toBe(true);
    const closed = requireSuccess(dialog.dispatch({ kind: "keyboard", key: "Escape" }));
    expect(closed.commandId).toBe("dialog.close");
    expect(closed.snapshot.open).toBe(false);

    const input = new TextInputController({ value: "ok" });
    requireSuccess(input.dispatch({ kind: "pointer", gesture: "activate" }));
    requireSuccess(input.dispatch({ kind: "keyboard", key: "ArrowLeft" }));
    requireSuccess(input.dispatch({ kind: "keyboard", key: "Backspace" }));
    expect(input.snapshot).toMatchObject({ value: "k", cursor: 0, focused: true });
    requireSuccess(input.dispatch({ kind: "command", commandId: "input.insert", text: "O" }));
    expect(input.snapshot.value).toBe("Ok");
  });

  it("bounds virtualization and cleans subscriptions without retaining listeners", () => {
    const virtualization = new VirtualizationController({
      itemCount: 100,
      viewportSize: 5,
      overscan: 2,
    });
    const updates: bigint[] = [];
    const unsubscribe = virtualization.subscribe((snapshot) => updates.push(snapshot.revision));
    requireSuccess(virtualization.dispatch({ kind: "pointer", gesture: "scroll", delta: 20 }));
    expect(virtualization.snapshot).toMatchObject({ offset: 20, start: 18, end: 27 });
    requireSuccess(virtualization.resize(10));
    expect(virtualization.snapshot).toMatchObject({ offset: 20, start: 18, end: 32 });
    unsubscribe();
    requireSuccess(virtualization.scrollTo(99));
    expect(updates).toEqual([1n, 2n]);
    expect(virtualization.snapshot.offset).toBe(90);
  });

  it("keeps scroll navigation bounded and reports unconsumed edge deltas", () => {
    const inner = new VirtualizationController({ itemCount: 12, viewportSize: 4 });
    const outer = new VirtualizationController({ itemCount: 20, viewportSize: 4 });

    expect(inner.dispatch({ kind: "keyboard", key: "ArrowUp" })).toMatchObject({
      ok: true,
      value: {
        changed: false,
        consumedDelta: 0,
        remainingDelta: -1,
        snapshot: { revision: 0n, offset: 0, canScrollUp: false },
      },
    });
    expect(inner.dispatch({ kind: "keyboard", key: "PageDown" })).toMatchObject({
      ok: true,
      value: { changed: true, consumedDelta: 4, remainingDelta: 0, snapshot: { offset: 4 } },
    });
    expect(inner.dispatch({ kind: "keyboard", key: "End" })).toMatchObject({
      ok: true,
      value: { changed: true, snapshot: { offset: 8, maxOffset: 8 } },
    });
    expect(inner.dispatch({ kind: "keyboard", key: "ArrowDown" })).toMatchObject({
      ok: true,
      value: { changed: false, consumedDelta: 0, remainingDelta: 1 },
    });

    const edge = requireSuccess(inner.dispatch({ kind: "pointer", gesture: "scroll", delta: 3 }));
    expect(edge).toMatchObject({ changed: false, consumedDelta: 0, remainingDelta: 3 });
    expect(
      inner.dispatch({
        kind: "pointer",
        gesture: "scroll",
        deltaColumn: 1,
        deltaRow: 1,
      }),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(
      outer.dispatch({
        kind: "command",
        commandId: "virtualization.scroll",
        amount: edge.remainingDelta,
      }),
    ).toMatchObject({
      ok: true,
      value: { changed: true, snapshot: { offset: 3 } },
    });
  });

  it("reveals an item with the smallest bounded offset and makes resize idempotent", () => {
    const controller = new VirtualizationController({
      itemCount: 100,
      viewportSize: 5,
      offset: 10,
    });
    expect(controller.reveal(12)).toMatchObject({ ok: true, value: { offset: 10 } });
    expect(controller.reveal(15)).toMatchObject({ ok: true, value: { offset: 11 } });
    expect(controller.reveal(2)).toMatchObject({ ok: true, value: { offset: 2 } });

    const revision = controller.snapshot.revision;
    expect(controller.resize(5)).toMatchObject({ ok: true, value: { revision } });
    expect(controller.reveal(100)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("carries only witness-matched visible child anchors through measured geometry", () => {
    const target: VirtualizationMeasuredTarget = {
      node: "101",
      generation: "2",
      nativeNode: "11",
    };
    const anchor: VirtualizationVisibleChildAnchor = {
      child: { node: "202", generation: "3", nativeNode: "22" },
      intraChildRow: 4,
      viewportRow: 7,
    };
    const owner = {
      node: "101",
      generation: "2",
      nativeNode: "11",
      owner: null,
      nativeOwner: null,
      visible: true,
      isOverlay: false,
      rect: { row: 0, height: 20 },
      contentRect: { row: 0, height: 20 },
      scrollExtent: { height: 120 },
      scrollOffset: { rows: 80 },
    };
    const child = {
      node: "202",
      generation: "3",
      nativeNode: "22",
      owner: "101",
      nativeOwner: "11",
      visible: true,
      isOverlay: false,
      rect: { row: 3, height: 10 },
      contentRect: { row: 3, height: 10 },
      scrollExtent: { height: 10 },
      scrollOffset: { rows: 0 },
    };
    const baseWitness = {
      sessionGeneration: "4",
      sceneRevision: "80",
      rootEpoch: "2",
      columns: 80,
      rows: 20,
    };
    const commit = (
      transaction: string,
      visibleChildAnchor: VirtualizationVisibleChildAnchor | null = anchor,
      witnessPatch: Partial<typeof baseWitness> = {},
      childRow = 3,
      childOverlay = false,
      ownerOverlay = false,
    ): VirtualizationMeasuredCommit => {
      const witness = { transaction, ...baseWitness, ...witnessPatch };
      return {
        transaction,
        sessionGeneration: baseWitness.sessionGeneration,
        sceneRevision: baseWitness.sceneRevision,
        rootEpoch: baseWitness.rootEpoch,
        columns: baseWitness.columns,
        rows: baseWitness.rows,
        geometry: {
          witness,
          placements: [
            { ...owner, isOverlay: ownerOverlay, visibleChildAnchor },
            {
              ...child,
              isOverlay: childOverlay,
              rect: { ...child.rect, row: childRow },
              contentRect: { ...child.contentRect, row: childRow },
            },
          ],
        },
      };
    };
    const controller = new VirtualizationController({ itemCount: 0, viewportSize: 1 });
    const projectedController = new VirtualizationController({ itemCount: 0, viewportSize: 1 });
    expect(
      requireSuccess(
        projectedController.syncMeasuredCommit(
          commit("10", anchor, {}, 3, true, true),
          target,
          "101",
        ),
      ),
    ).toMatchObject({ itemCount: 120, viewportSize: 20, offset: 80, visibleChildAnchor: anchor });
    const firstCommit = commit("10");
    const measured = requireSuccess(controller.syncMeasuredCommit(firstCommit, target, "101"));

    expect(measured).toMatchObject({
      itemCount: 120,
      viewportSize: 20,
      offset: 80,
      visibleChildAnchor: anchor,
    });
    expect(requireSuccess(controller.syncMeasuredCommit(firstCommit, target, "101"))).toBe(
      measured,
    );
    expect(controller.syncMeasuredCommit(commit("9"), target, "101")).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(
      controller.syncMeasuredCommit(
        commit("10", { ...anchor, intraChildRow: 5 }, {}, 2),
        target,
        "101",
      ),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(
      controller.syncMeasuredCommit(firstCommit, { ...target, nativeNode: "12" }, "101"),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(
      controller.syncMeasuredCommit(commit("11", { ...anchor, viewportRow: 6 }), target, "101"),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(
      controller.syncMeasuredCommit(commit("11", anchor, {}, 3, true), target, "101"),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(
      controller.syncMeasuredCommit(commit("11", anchor, {}, 3, false, true), target, "101"),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    for (const foreignAnchor of [
      { ...anchor, child: { ...anchor.child, generation: "4" } },
      { ...anchor, child: { ...anchor.child, nativeNode: "23" } },
    ]) {
      expect(
        controller.syncMeasuredCommit(commit("11", foreignAnchor), target, "101"),
      ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    }
    for (const witnessPatch of [
      { sceneRevision: "81" },
      { rootEpoch: "3" },
      { columns: 81 },
      { rows: 19 },
    ]) {
      expect(
        controller.syncMeasuredCommit(commit("11", anchor, witnessPatch), target, "101"),
      ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
      expect(controller.snapshot).toBe(measured);
    }
    expect(controller.snapshot).toBe(measured);

    expect(
      requireSuccess(controller.syncMeasuredCommit(commit("11", null), target, "101")),
    ).toMatchObject({ visibleChildAnchor: null });
  });

  it("rejects an invalid viewport without leaving a partial controller", () => {
    expect(() => new VirtualizationController({ itemCount: 2, viewportSize: 0 })).toThrow(
      "viewportSize must be a bounded positive integer",
    );
    expect(() => new VirtualizationController({ itemCount: 2, viewportSize: Number.NaN })).toThrow(
      "viewportSize must be a bounded positive integer",
    );
  });

  it("keeps committed mutations successful when a subscriber throws", () => {
    const selection = new SelectionController({
      items: [
        { id: "one", label: "one" },
        { id: "two", label: "two" },
      ],
    });
    let failedSelectionNotifications = 0;
    let selectionNotifications = 0;
    selection.subscribe(() => {
      failedSelectionNotifications += 1;
      throw new Error("broken selection subscriber");
    });
    selection.subscribe(() => {
      selectionNotifications += 1;
    });

    expect(selection.dispatch({ kind: "keyboard", key: "ArrowDown" })).toMatchObject({
      ok: true,
      value: { snapshot: { revision: 1n, activeIndex: 1 } },
    });
    expect(selection.listenerFailure).toMatchObject({
      code: "controller-listener-failed",
      operation: "controller.notify",
      received: ["Error:27"],
    });
    expect(selection.dispatch({ kind: "keyboard", key: "ArrowUp" })).toMatchObject({
      ok: true,
      value: { snapshot: { revision: 2n, activeIndex: 0 } },
    });
    expect(selection.listenerFailure).toMatchObject({
      code: "controller-listener-failed",
      received: ["Error:27"],
    });
    expect(failedSelectionNotifications).toBe(1);
    expect(selectionNotifications).toBe(2);

    const transcript = new TranscriptController();
    transcript.subscribe(() => {
      throw new Error("broken transcript subscriber");
    });
    expect(
      transcript.append({ id: "one", content: "one", kind: "plain", role: "assistant" }),
    ).toMatchObject({
      ok: true,
      value: { revision: 1n, entries: [{ id: "one" }] },
    });
    expect(transcript.snapshot.revision).toBe(1n);
  });
});
