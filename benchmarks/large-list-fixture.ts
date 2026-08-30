export const LARGE_LIST_FIXTURE_REVISION = "0.1" as const;
export const LARGE_LIST_CONTROL_INTERFACE_REVISION = "0.2" as const;

export const LARGE_LIST_LOGICAL_ROWS = 10_000;
export const LARGE_LIST_STREAM_UPDATES = 40;
export const LARGE_LIST_SELECTION_MOVES = 180;
export const LARGE_LIST_POINTER_JUMP = 9_876;

export interface LargeListViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface LargeListFixture {
  readonly fixtureRevision: typeof LARGE_LIST_FIXTURE_REVISION;
  readonly controlInterfaceRevision: typeof LARGE_LIST_CONTROL_INTERFACE_REVISION;
  readonly logicalRows: typeof LARGE_LIST_LOGICAL_ROWS;
  readonly streamUpdates: typeof LARGE_LIST_STREAM_UPDATES;
  readonly selectionMoves: typeof LARGE_LIST_SELECTION_MOVES;
  readonly pointerJump: typeof LARGE_LIST_POINTER_JUMP;
  readonly overscan: number;
  readonly rowHeight: number;
  readonly initialViewport: LargeListViewport;
  readonly resizeStorm: readonly LargeListViewport[];
}

export type LargeListControlOperation =
  | Readonly<{ readonly kind: "stream"; readonly revision: number }>
  | Readonly<{ readonly kind: "move"; readonly delta: 1 }>
  | Readonly<{ readonly kind: "pointer-jump"; readonly index: typeof LARGE_LIST_POINTER_JUMP }>
  | Readonly<{ readonly kind: "resize"; readonly viewport: LargeListViewport }>;

/** One frame witness returned by a control implementing the fixture contract. */
export interface LargeListControlFrame {
  readonly operation: string;
  readonly viewport: LargeListViewport;
  readonly streamRevision: number;
  readonly visibleStart: number;
  readonly visibleEnd: number;
  readonly materializedRows: number;
  readonly activeIndex: number;
  readonly rows: readonly LargeListControlRow[];
  readonly semanticHash: string;
  readonly frameHash: string;
  readonly nativeFrameHash: string;
  readonly text: string;
}

export interface LargeListControlRow {
  readonly index: number;
  readonly key: string;
  readonly text: string;
}

/**
 * Stable boundary for an external comparison control.
 *
 * A control must consume the fixture operations in order, keep one persistent
 * host session for a run, and return native-frame plus semantic witnesses. A
 * model-only or test-renderer-only result is not comparable to the SyTUI host.
 */
export interface LargeListControlAdapter {
  readonly name: string;
  readonly boundary: "native-frame";
  readonly fixtureRevision: typeof LARGE_LIST_FIXTURE_REVISION;
  readonly controlInterfaceRevision: typeof LARGE_LIST_CONTROL_INTERFACE_REVISION;
  readonly run: (
    fixture: LargeListFixture,
    operations: readonly LargeListControlOperation[],
  ) => Promise<LargeListControlFrame[]> | LargeListControlFrame[];
}

export function createLargeListFixture(): LargeListFixture {
  return Object.freeze({
    controlInterfaceRevision: LARGE_LIST_CONTROL_INTERFACE_REVISION,
    fixtureRevision: LARGE_LIST_FIXTURE_REVISION,
    initialViewport: Object.freeze({ columns: 80, rows: 24 }),
    logicalRows: LARGE_LIST_LOGICAL_ROWS,
    overscan: 2,
    pointerJump: LARGE_LIST_POINTER_JUMP,
    resizeStorm: Object.freeze([
      Object.freeze({ columns: 64, rows: 20 }),
      Object.freeze({ columns: 48, rows: 16 }),
      Object.freeze({ columns: 32, rows: 12 }),
      Object.freeze({ columns: 20, rows: 8 }),
      Object.freeze({ columns: 20, rows: 12 }),
      Object.freeze({ columns: 80, rows: 24 }),
    ]),
    rowHeight: 1,
    selectionMoves: LARGE_LIST_SELECTION_MOVES,
    streamUpdates: LARGE_LIST_STREAM_UPDATES,
  });
}

export const LARGE_LIST_FIXTURE = createLargeListFixture();

export function largeListControlOperations(
  fixture: LargeListFixture = LARGE_LIST_FIXTURE,
): readonly LargeListControlOperation[] {
  validateLargeListFixture(fixture);
  const operations: LargeListControlOperation[] = [];
  for (let revision = 1; revision <= fixture.streamUpdates; revision += 1) {
    operations.push(Object.freeze({ kind: "stream", revision }));
  }
  for (let move = 0; move < fixture.selectionMoves; move += 1) {
    operations.push(Object.freeze({ delta: 1 as const, kind: "move" }));
  }
  operations.push(Object.freeze({ index: fixture.pointerJump, kind: "pointer-jump" }));
  for (const viewport of fixture.resizeStorm) {
    operations.push(Object.freeze({ kind: "resize", viewport }));
  }
  return Object.freeze(operations);
}

export function validateLargeListFixture(fixture: LargeListFixture): void {
  if (fixture.fixtureRevision !== LARGE_LIST_FIXTURE_REVISION) {
    throw new Error("large-list fixture revision is unsupported");
  }
  if (fixture.controlInterfaceRevision !== LARGE_LIST_CONTROL_INTERFACE_REVISION) {
    throw new Error("large-list control interface revision is unsupported");
  }
  if (fixture.logicalRows < LARGE_LIST_LOGICAL_ROWS) {
    throw new Error("large-list fixture must contain at least 10,000 logical rows");
  }
  if (fixture.streamUpdates < LARGE_LIST_STREAM_UPDATES) {
    throw new Error("large-list fixture must include 40 streaming updates");
  }
  if (fixture.selectionMoves < LARGE_LIST_SELECTION_MOVES) {
    throw new Error("large-list fixture must include 180 selection moves");
  }
  if (fixture.pointerJump !== LARGE_LIST_POINTER_JUMP) {
    throw new Error("large-list fixture pointer jump must target row 9,876");
  }
  if (
    fixture.initialViewport.columns < 1 ||
    fixture.initialViewport.rows < 1 ||
    fixture.resizeStorm.length < 6 ||
    !fixture.resizeStorm.some((viewport) => viewport.columns === 20)
  ) {
    throw new Error("large-list fixture must include six resizes and a 20-column viewport");
  }
}
