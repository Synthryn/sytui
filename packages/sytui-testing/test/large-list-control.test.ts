import { describe, expect, it } from "vitest";

import { serializeCanonicalJson, sha256Text } from "@sytui/spec";

import {
  LARGE_LIST_CONTROL_INTERFACE_REVISION,
  LARGE_LIST_FIXTURE,
  LARGE_LIST_FIXTURE_REVISION,
  largeListControlOperations,
  runLargeListControlAdapter,
  type LargeListControlAdapter,
  type LargeListControlFrame,
  type LargeListControlOperation,
  type LargeListControlRow,
  type LargeListFixture,
  type LargeListViewport,
  validateLargeListControlAdapter,
  validateLargeListControlFrames,
} from "../../../benchmarks/large-list-fixture.ts";

interface CheckpointState {
  readonly operation: string;
  readonly viewport: LargeListViewport;
  readonly streamRevision: number;
  readonly activeIndex: number;
}

function checkpointStates(fixture: LargeListFixture): readonly CheckpointState[] {
  const operations = largeListControlOperations(fixture);
  const states: CheckpointState[] = [
    {
      activeIndex: 0,
      operation: "initial",
      streamRevision: 0,
      viewport: fixture.initialViewport,
    },
  ];
  let activeIndex = 0;
  let streamRevision = 0;
  let moveCount = 0;
  let viewport = fixture.initialViewport;
  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index];
    if (operation === undefined) throw new Error("test operation is missing");
    switch (operation.kind) {
      case "stream":
        streamRevision = operation.revision;
        break;
      case "move":
        moveCount += 1;
        activeIndex += operation.delta;
        break;
      case "pointer-jump":
        activeIndex = operation.index;
        break;
      case "resize":
        viewport = operation.viewport;
        break;
    }
    const checkpoint =
      (operation.kind === "stream" && operation.revision === fixture.streamUpdates) ||
      (operation.kind === "move" && moveCount === fixture.selectionMoves) ||
      operation.kind === "pointer-jump" ||
      operation.kind === "resize";
    if (checkpoint) {
      states.push({
        activeIndex,
        operation: operationName(operation, index),
        streamRevision,
        viewport,
      });
    }
  }
  return states;
}

function operationName(operation: LargeListControlOperation, index: number): string {
  switch (operation.kind) {
    case "stream":
      return `stream-${String(operation.revision)}`;
    case "move":
      return `move-${String(index)}`;
    case "pointer-jump":
      return `pointer-jump-${String(operation.index)}`;
    case "resize":
      return `resize-${String(index)}-${String(operation.viewport.columns)}x${String(operation.viewport.rows)}`;
  }
}

function rowsFor(
  state: CheckpointState,
  fixture: LargeListFixture,
): readonly LargeListControlRow[] {
  const visibleCount = Math.max(1, Math.ceil(state.viewport.rows / fixture.rowHeight));
  const visibleEnd = Math.min(fixture.logicalRows, state.activeIndex + visibleCount);
  const start = Math.max(0, state.activeIndex - fixture.overscan);
  const end = Math.min(fixture.logicalRows, visibleEnd + fixture.overscan);
  const rows: LargeListControlRow[] = [];
  for (let index = start; index < end; index += 1) {
    rows.push({
      index,
      key: `row-${String(index)}`,
      text: `row ${String(index)} update ${String(state.streamRevision)}`,
    });
  }
  return rows;
}

function validFrames(
  fixture: LargeListFixture = LARGE_LIST_FIXTURE,
): readonly LargeListControlFrame[] {
  return checkpointStates(fixture).map((state) => {
    const rows = rowsFor(state, fixture);
    const visibleCount = Math.max(1, Math.ceil(state.viewport.rows / fixture.rowHeight));
    const visibleEnd = Math.min(fixture.logicalRows, state.activeIndex + visibleCount);
    const semantic = {
      activeIndex: state.activeIndex,
      listValue: `${String(state.activeIndex + 1)}-${String(visibleEnd)} of ${String(fixture.logicalRows)}`,
      rows: rows.map((row) => ({ index: row.index, key: row.key, text: row.text })),
      statusValue: String(state.activeIndex),
      streamRevision: state.streamRevision,
      viewport: {
        columns: state.viewport.columns,
        rows: state.viewport.rows,
      },
    };
    const activeRow = rows.find((row) => row.index === state.activeIndex);
    if (activeRow === undefined) throw new Error("test active row is missing");
    return {
      activeIndex: state.activeIndex,
      frameHash: "1".repeat(64),
      materializedRows: rows.length,
      nativeFrameHash: `native-${String(state.activeIndex)}`,
      operation: state.operation,
      rows,
      semanticHash: sha256Text(serializeCanonicalJson(semantic)),
      streamRevision: state.streamRevision,
      text: `> ${activeRow.text}`,
      viewport: state.viewport,
      visibleEnd,
      visibleStart: state.activeIndex,
    };
  });
}

function adapter(frames: readonly LargeListControlFrame[]): LargeListControlAdapter {
  return {
    boundary: "native-frame",
    controlInterfaceRevision: LARGE_LIST_CONTROL_INTERFACE_REVISION,
    fixtureRevision: LARGE_LIST_FIXTURE_REVISION,
    name: "independent-control",
    run: () => frames,
  };
}

function withoutNativeFrameHash(
  frames: readonly LargeListControlFrame[],
): readonly LargeListControlFrame[] {
  const first = frames[0];
  if (first === undefined) throw new Error("test frame is missing");
  return [{ ...first, nativeFrameHash: "" }, ...frames.slice(1)];
}

function withForgedRowKey(
  frames: readonly LargeListControlFrame[],
): readonly LargeListControlFrame[] {
  const target = frames[1];
  if (target === undefined) throw new Error("test frame is missing");
  const firstRow = target.rows[0];
  if (firstRow === undefined) throw new Error("test row is missing");
  return [
    frames[0],
    {
      ...target,
      rows: [{ ...firstRow, key: "forged" }, ...target.rows.slice(1)],
    },
    ...frames.slice(2),
  ];
}

describe("large-list external control contract", () => {
  it("validates a complete native-frame witness set and freezes its result", async () => {
    const frames = validFrames();
    const control = adapter(frames);

    validateLargeListControlAdapter(control);
    const validated = await runLargeListControlAdapter(control);

    expect(validated).toHaveLength(10);
    expect(validated).not.toBe(frames);
    expect(Object.isFrozen(validated)).toBe(true);
    expect(validated[3]).toMatchObject({
      activeIndex: 9_876,
      nativeFrameHash: "native-9876",
      operation: "pointer-jump-9876",
    });
  });

  it("rejects controls that do not identify a native-frame boundary", () => {
    expect(() =>
      validateLargeListControlAdapter({
        ...adapter(validFrames()),
        boundary: "model-only",
      }),
    ).toThrow("boundary must be native-frame");
  });

  it("rejects a missing native witness", () => {
    const frames = validFrames();
    expect(() => validateLargeListControlFrames(withoutNativeFrameHash(frames))).toThrow(
      "nativeFrameHash must be a bounded non-empty hash",
    );
  });

  it("rejects forged row identity", () => {
    expect(() => validateLargeListControlFrames(withForgedRowKey(validFrames()))).toThrow(
      "identity or content does not match the fixture",
    );
  });

  it("rejects incomplete checkpoints", () => {
    const frames = validFrames();
    expect(() => validateLargeListControlFrames(frames.slice(0, -1))).toThrow(
      "exactly 10 checkpoints",
    );
  });

  it("turns adapter failures into a typed validation error", async () => {
    const control = {
      ...adapter(validFrames()),
      run: () => {
        throw new Error("native process failed");
      },
    };

    await expect(runLargeListControlAdapter(control)).rejects.toMatchObject({
      code: "SYTUI_LARGE_LIST_CONTROL_INVALID",
      message: "large-list control run failed: native process failed",
    });
  });
});
