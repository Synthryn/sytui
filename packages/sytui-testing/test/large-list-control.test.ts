import { describe, expect, it } from "vitest";

import { serializeCanonicalJson, sha256Text } from "@sytui/spec";

import {
  LARGE_LIST_CONTROL_INTERFACE_REVISION,
  LARGE_LIST_FIXTURE,
  LARGE_LIST_FIXTURE_REVISION,
  largeListFrameHash,
  largeListControlOperations,
  largeListNativeFrameHash,
  largeListTextHash,
  runLargeListControlAdapter,
  validateLargeListFixture,
  type LargeListControlAdapter,
  type LargeListControlFrameData,
  type LargeListControlFrame,
  type LargeListControlOperation,
  type LargeListControlRow,
  type LargeListFixture,
  type LargeListNativeFrameCell,
  type LargeListNativeFrameWitness,
  type LargeListViewport,
  validateLargeListControlAdapter,
  validateLargeListControlFrames,
} from "../../../benchmarks/large-list-fixture.ts";
import { runLargeListControlProcess } from "../../../benchmarks/large-list-control.ts";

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

function nativeFrameFor(
  state: CheckpointState,
  rows: readonly LargeListControlRow[],
): LargeListNativeFrameWitness {
  const columns = state.viewport.columns;
  const frameRows = state.viewport.rows;
  const cells: LargeListNativeFrameCell[] = Array.from(
    { length: columns * frameRows },
    () => ({ headOffset: null, kind: "empty", spanId: null }) as const,
  );
  const visibleRows = rows.filter(
    (row) => row.index >= state.activeIndex && row.index < state.activeIndex + frameRows,
  );
  const spans = visibleRows.map((row, rowPosition) => {
    const id = String(rowPosition + 1);
    const text = `${row.index === state.activeIndex ? ">" : " "} ${row.text}`;
    for (let offset = 0; offset < text.length; offset += 1) {
      const cellIndex = rowPosition * columns + offset;
      cells[cellIndex] =
        offset === 0
          ? { headOffset: null, kind: "head", spanId: id }
          : { headOffset: offset, kind: "continuation", spanId: id };
    }
    return {
      column: 0,
      id,
      row: rowPosition,
      sourceEnd: null,
      sourceNode: null,
      sourceStart: null,
      styleId: "0",
      text,
      width: text.length,
    };
  });
  return {
    cells,
    columns,
    cursor: null,
    frameId: "1",
    rows: frameRows,
    spans,
  };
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
    const text = rows
      .filter((row) => row.index >= state.activeIndex && row.index < visibleEnd)
      .map((row) => `${row.index === state.activeIndex ? ">" : " "} ${row.text}`)
      .join("\n");
    const nativeFrame = nativeFrameFor(state, rows);
    const frameData: LargeListControlFrameData = {
      activeIndex: state.activeIndex,
      materializedRows: rows.length,
      nativeFrame,
      operation: state.operation,
      rows,
      streamRevision: state.streamRevision,
      text,
      viewport: state.viewport,
      visibleEnd,
      visibleStart: state.activeIndex,
    };
    return {
      ...frameData,
      frameHash: largeListFrameHash(frameData),
      nativeFrameHash: largeListNativeFrameHash(nativeFrame),
      semanticHash: sha256Text(serializeCanonicalJson(semantic)),
      textHash: largeListTextHash(text),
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

function withOnlyActiveText(
  frames: readonly LargeListControlFrame[],
): readonly LargeListControlFrame[] {
  const first = frames[0];
  if (first === undefined) throw new Error("test frame is missing");
  const activeRow = first.rows.find((row) => row.index === first.activeIndex);
  if (activeRow === undefined) throw new Error("test active row is missing");
  const text = `> ${activeRow.text}`;
  const frameData: LargeListControlFrameData = { ...first, text };
  return [
    { ...first, frameHash: largeListFrameHash(frameData), text, textHash: largeListTextHash(text) },
    ...frames.slice(1),
  ];
}

function withForgedText(
  frames: readonly LargeListControlFrame[],
): readonly LargeListControlFrame[] {
  const first = frames[0];
  if (first === undefined) throw new Error("test frame is missing");
  const text = `${first.text} forged`;
  return [{ ...first, text }, ...frames.slice(1)];
}

function withForgedFrameHash(
  frames: readonly LargeListControlFrame[],
): readonly LargeListControlFrame[] {
  const first = frames[0];
  if (first === undefined) throw new Error("test frame is missing");
  return [{ ...first, frameHash: "0".repeat(64) }, ...frames.slice(1)];
}

function withForgedNativeFrameHash(
  frames: readonly LargeListControlFrame[],
): readonly LargeListControlFrame[] {
  const first = frames[0];
  if (first === undefined) throw new Error("test frame is missing");
  return [{ ...first, nativeFrameHash: "f".repeat(64) }, ...frames.slice(1)];
}

function withMismatchedNativeFrameDimensions(
  frames: readonly LargeListControlFrame[],
): readonly LargeListControlFrame[] {
  const first = frames[0];
  if (first === undefined) throw new Error("test frame is missing");
  const nativeFrame: LargeListNativeFrameWitness = {
    ...first.nativeFrame,
    columns: first.nativeFrame.columns + 1,
  };
  return [{ ...first, nativeFrame }, ...frames.slice(1)];
}

function withForgedNativeFrameData(
  frames: readonly LargeListControlFrame[],
): readonly LargeListControlFrame[] {
  const first = frames[0];
  if (first === undefined) throw new Error("test frame is missing");
  const nativeFrame: LargeListNativeFrameWitness = {
    ...first.nativeFrame,
    spans: first.nativeFrame.spans.map((span) => ({ ...span, text: "forged" })),
  };
  const frameData: LargeListControlFrameData = { ...first, nativeFrame };
  return [
    {
      ...first,
      frameHash: largeListFrameHash(frameData),
      nativeFrame,
      nativeFrameHash: largeListNativeFrameHash(nativeFrame),
    },
    ...frames.slice(1),
  ];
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
  it.each([
    ["null fixture", null],
    ["missing logical row count", { fixtureRevision: LARGE_LIST_FIXTURE_REVISION }],
    ["malformed initial viewport", { ...LARGE_LIST_FIXTURE, initialViewport: "invalid" }],
  ] as const)("rejects a %s during runtime fixture narrowing", (_label, fixture) => {
    expect(() => validateLargeListFixture(fixture)).toThrow("large-list");
  });

  it("invokes a configured executable and rejects a stale result identity", async () => {
    const script =
      "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(JSON.stringify({kind:'large-list-control-result', protocolRevision:'0.1', requestId:'stale'})));";

    await expect(
      runLargeListControlProcess({
        controlArguments: ["-e", script],
        controlExecutable: process.execPath,
        fixture: LARGE_LIST_FIXTURE,
        operations: largeListControlOperations(),
        sampleResources: false,
        samples: 1,
        warmup: 0,
      }),
    ).rejects.toThrow("request identity does not match its invocation");
  });

  it("rejects a malformed fixture returned by an external control", async () => {
    const script =
      "let input=''; process.stdin.on('data', chunk => input += chunk); process.stdin.on('end', () => { const request = JSON.parse(input); process.stdout.write(JSON.stringify({ ...request, adapterName: 'malformed-fixture', fixture: { ...request.fixture, logicalRows: 'invalid' }, kind: 'large-list-control-result' })); });";

    await expect(
      runLargeListControlProcess({
        controlArguments: ["-e", script],
        controlExecutable: process.execPath,
        fixture: LARGE_LIST_FIXTURE,
        operations: largeListControlOperations(),
        sampleResources: false,
        samples: 1,
        warmup: 0,
      }),
    ).rejects.toThrow("large-list fixture.logicalRows must be a safe integer");
  });

  it("fails closed when the configured control executable is absent", async () => {
    await expect(
      runLargeListControlProcess({
        controlExecutable: "/definitely/missing/sytui-large-list-control",
        fixture: LARGE_LIST_FIXTURE,
        operations: largeListControlOperations(),
        sampleResources: false,
        samples: 1,
        warmup: 0,
      }),
    ).rejects.toThrow("executable is unavailable");
  });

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
      operation: "pointer-jump-9876",
    });
    expect(validated[3]?.nativeFrameHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(validated[3]?.textHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(validated[3]?.nativeFrame.columns).toBe(80);
    expect(validated[3]?.nativeFrame.rows).toBe(24);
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
      "nativeFrameHash must be a lowercase SHA-256 hash",
    );
  });

  it("rejects text that contains only the active row", () => {
    expect(() => validateLargeListControlFrames(withOnlyActiveText(validFrames()))).toThrow(
      "text does not contain enough visible rows",
    );
  });

  it("rejects a text witness whose canonical hash is stale", () => {
    expect(() => validateLargeListControlFrames(withForgedText(validFrames()))).toThrow(
      "textHash does not match its text witness",
    );
  });

  it("rejects a forged frame hash", () => {
    expect(() => validateLargeListControlFrames(withForgedFrameHash(validFrames()))).toThrow(
      "frameHash does not match its frame witness",
    );
  });

  it("rejects a forged native-frame hash", () => {
    expect(() => validateLargeListControlFrames(withForgedNativeFrameHash(validFrames()))).toThrow(
      "nativeFrameHash does not match its native frame witness",
    );
  });

  it("rejects native frame dimensions that do not match the viewport", () => {
    expect(() =>
      validateLargeListControlFrames(withMismatchedNativeFrameDimensions(validFrames())),
    ).toThrow("nativeFrame dimensions do not match the fixture viewport");
  });

  it("rejects native frame data that omits visible rows", () => {
    expect(() => validateLargeListControlFrames(withForgedNativeFrameData(validFrames()))).toThrow(
      "nativeFrame does not contain enough visible rows",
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
