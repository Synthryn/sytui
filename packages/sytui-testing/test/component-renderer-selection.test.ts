import { ScrollArea, Text } from "@sytui/ui";
import type { AppSource, RenderContext, UIElement } from "@sytui/jsx";
import { createComponentTestPerformanceObserver } from "../src/index.ts";
import { testRender } from "../src/component-renderer.ts";
import { describe, expect, it } from "vitest";

import type { NativeFrameSnapshot, NativeAppliedCommit } from "@sytui/host-node";
import { TextSelectionController } from "@sytui/controllers";

import { updateSelectionFrame } from "../src/component-renderer-selection.ts";

describe("component renderer selection frame admission", () => {
  it("checks profile agreement before changing the controller", () => {
    const controller = new TextSelectionController();
    let notifications = 0;
    controller.subscribe(() => {
      notifications += 1;
    });
    const frame = nativeFrame();
    const commit = { applied: { nativeFrame: frame } };
    const semantic = { unicodeProfile: "sytui-unicode-17-narrow-v1" as const };

    expect(() =>
      updateSelectionFrame(
        controller,
        { applied: { nativeFrame: { ...frame, unicodeProfile: "sytui-unicode-17-cjk-wide-v1" } } },
        semantic,
      ),
    ).toThrow(/does not match/);
    expect(controller.frame).toBeNull();
    expect(notifications).toBe(0);

    updateSelectionFrame(controller, commit, semantic);
    expect(controller.frame?.unicodeProfile).toBe("sytui-unicode-17-narrow-v1");
    expect(notifications).toBe(1);
  });

  it("keeps an active pointer drag through a selection repaint", () => {
    const controller = new TextSelectionController();
    const frame = nativeFrame();
    const commit = { applied: { nativeFrame: frame } };
    const semantic = { unicodeProfile: "sytui-unicode-17-narrow-v1" as const };

    updateSelectionFrame(controller, commit, semantic);
    expect(
      controller.dispatchPointer({ action: "press", button: "primary", column: 0, row: 0 }),
    ).toMatchObject({ handled: true, snapshot: { dragging: true } });

    updateSelectionFrame(controller, commit, semantic, frame);

    expect(controller.snapshot.dragging).toBe(true);
    expect(
      controller.dispatchPointer({ action: "release", button: "primary", column: 0, row: 0 }),
    ).toMatchObject({ handled: true, snapshot: { dragging: false } });
  });
  it("resets a drag on a real same-looking publication", () => {
    const controller = new TextSelectionController();
    const frame = nativeFrame();
    const semantic = { unicodeProfile: frame.unicodeProfile };
    updateSelectionFrame(controller, { applied: { nativeFrame: frame } }, semantic);
    controller.dispatchPointer({ action: "press", button: "primary", column: 0, row: 0 });
    expect(controller.snapshot.dragging).toBe(true);
    updateSelectionFrame(controller, { applied: { nativeFrame: { ...frame } } }, semantic);
    expect(controller.snapshot.dragging).toBe(false);
  });
});

function nativeFrame(): NativeFrameSnapshot {
  return {
    frameHash: "1",
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns: 1,
    rows: 1,
    spans: [
      {
        id: "1",
        row: 0,
        column: 0,
        width: 1,
        text: "a",
        styleId: "0",
        sourceStart: null,
        sourceEnd: null,
        sourceNode: null,
      },
    ],
    cells: [
      {
        kind: "head",
        spanId: "1",
        headOffset: null,
        styleId: "0",
        selectable: true,
      },
    ],
    cursor: null,
  };
}

describe("component native selection presentation", () => {
  it("paints accepted native spans and cells without changing the semantic scene", async () => {
    const renderer = testRender(Text({ text: "CopyProbe", selectable: true }), {
      viewport: { columns: 20, rows: 4 },
    });
    try {
      const revision = renderer.output.scene.revision;
      await renderer.dispatchPointer({ action: "press", button: "primary", column: 0, row: 0 });
      await renderer.idle();
      expect(renderer.textSelection.snapshot.dragging).toBe(true);
      await renderer.dispatchPointer({ action: "move", button: "primary", column: 8, row: 0 });
      await renderer.idle();
      expect(renderer.textSelection.copy()).toBe("CopyProbe");
      expect(renderer.output.scene.revision).toBe(revision);
      const frame = renderer.native.applied.nativeFrame;
      expect(
        frame?.spans
          .filter((span) => span.rendererSelected)
          .map((span) => span.text)
          .join(""),
      ).toBe("CopyProbe");
      expect(frame?.cells.filter((cell) => cell.rendererSelected)).toHaveLength(9);
      await renderer.dispatchPointer({ action: "move", button: "primary", column: 8, row: 0 });
      await renderer.idle();
      expect(renderer.textSelection.snapshot.dragging).toBe(true);
      expect(renderer.output.scene.revision).toBe(revision);
      await renderer.dispatchPointer({ action: "release", button: "primary", column: 8, row: 0 });
      await renderer.idle();
      expect(renderer.textSelection.snapshot.dragging).toBe(false);
      expect(renderer.textSelection.frame?.spans.some((span) => span.rendererSelected)).toBe(true);
    } finally {
      renderer.dispose();
    }
  });

  it("resets the gesture for an explicit same-looking root, not just changed text", async () => {
    const element = Text({ text: "CopyProbe", selectable: true });
    const renderer = testRender(element, { viewport: { columns: 20, rows: 4 } });
    try {
      await renderer.dispatchPointer({ action: "press", button: "primary", column: 0, row: 0 });
      await renderer.idle();
      expect(renderer.textSelection.snapshot.dragging).toBe(true);
      expect(renderer.rerender(element).ok).toBe(true);
      expect(renderer.textSelection.snapshot.dragging).toBe(false);
    } finally {
      renderer.dispose();
    }
  });
});

type MeasuredSelectionContext = RenderContext &
  Readonly<{
    readonly measuredScrollFor?: (
      node: string,
    ) => Readonly<{ readonly commit: NativeAppliedCommit }> | null;
  }>;

function observedSelectionSource(): Readonly<{
  source: AppSource<null>;
  refresh: () => void;
  measured: () => NativeAppliedCommit | null;
}> {
  const listeners = new Set<() => void>();
  let measured: NativeAppliedCommit | null = null;
  const render = (_state: null, context?: MeasuredSelectionContext): UIElement => {
    measured = context?.measuredScrollFor?.("211")?.commit ?? null;
    return ScrollArea({
      id: 211n,
      label: "selection scroll",
      offsetRow: 0,
      style: { layout: { height: { kind: "cells", value: 4 } } },
      children: Text({ text: "CopyProbe", selectable: true }),
    });
  };
  return {
    source: {
      getSnapshot: () => null,
      render,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      dispose: () => listeners.clear(),
    },
    refresh: () => {
      for (const listener of listeners) listener();
    },
    measured: () => measured,
  };
}

function selectionOrigin(
  frame: NativeFrameSnapshot | undefined,
): Readonly<{ row: number; column: number }> {
  const span = frame?.spans.find(
    (candidate) => candidate.text === "C" && candidate.selectable !== false,
  );
  if (span === undefined) throw new Error("native selected text origin is unavailable");
  return { row: span.row, column: span.column };
}
function performanceFrameId(commit: NativeAppliedCommit): string | undefined {
  return commit.frame ?? commit.nativeFrame?.frameHash;
}

describe("selection paint commit observers", () => {
  it("publishes current measured-scroll evidence and correlates paint performance with native frames", async () => {
    const source = observedSelectionSource();
    const observer = createComponentTestPerformanceObserver({ nowMicros: () => 0 });
    const renderer = testRender(source.source, {
      focusedNodeId: 211n,
      performanceObserver: observer,
      viewport: { columns: 20, rows: 4 },
    });
    try {
      const origin = selectionOrigin(renderer.native.applied.nativeFrame);
      await renderer.dispatchPointer({ ...origin, action: "press", button: "primary" });
      await renderer.idle();
      await renderer.dispatchPointer({
        row: origin.row,
        column: origin.column + 8,
        action: "move",
        button: "primary",
      });
      await renderer.idle();
      const paint = renderer.native.applied;
      expect(renderer.textSelection.copy()).toBe("CopyProbe");
      expect(observer.snapshot().inputToFrame.at(-1)).toMatchObject({
        kind: "pointer",
        frame: performanceFrameId(paint),
      });
      const changedCells = observer.snapshot().changedCells;
      source.refresh();
      await renderer.idle();
      expect(source.measured()?.transaction).toBe(paint.transaction);
      expect(observer.snapshot().changedCells).toBe(changedCells);
    } finally {
      renderer.dispose();
    }
  });
});
