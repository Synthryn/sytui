import { performance } from "node:perf_hooks";

import type { InputKeyEvent, InputResizeEvent, NativeFrameSnapshot } from "@sytui/host-node";
import type { AppSource, UIActionBinding, UIElement } from "@sytui/jsx";
import {
  createComponentTestRenderer,
  createBenchmarkEnvironment,
  type BenchmarkEnvironmentOptions,
  type ComponentTestRenderer,
} from "@sytui/testing";
import {
  Button,
  createVirtualizedList,
  Text,
  type VirtualListDataSource,
  type VirtualizedListModel,
} from "@sytui/ui";
import {
  serializeCanonicalJson,
  sha256Text,
  type BenchmarkEnvironment,
  type JsonValue,
  type SceneNode,
} from "@sytui/spec";

import {
  LARGE_LIST_FIXTURE,
  LARGE_LIST_POINTER_JUMP,
  LARGE_LIST_SELECTION_MOVES,
  LARGE_LIST_STREAM_UPDATES,
  LARGE_LIST_FIXTURE_REVISION,
  LARGE_LIST_CONTROL_INTERFACE_REVISION,
  largeListFrameHash,
  largeListNativeFrameHash,
  largeListTextHash,
  type LargeListControlFrame,
  type LargeListControlRow,
  type LargeListControlFrameData,
  type LargeListControlOperation,
  type LargeListFixture,
  type LargeListNativeFrameWitness,
  type LargeListViewport,
  largeListControlOperations,
  validateLargeListFixture,
} from "./large-list-fixture.ts";
import {
  runLargeListControlProcess,
  type LargeListControlProcessOptions,
  type LargeListControlRunReport,
} from "./large-list-control.ts";

export const LARGE_LIST_BENCHMARK_REVISION = "0.2" as const;
export const LARGE_LIST_HOST_BOUNDARY_REVISION = "0.2" as const;

export type LargeListHostPhase = "streaming" | "moves" | "pointer-jump" | "resize-storm";

export interface LargeListHostPhaseEvidence {
  readonly operationCount: number;
  readonly samplesMicros: readonly number[];
  readonly p50Micros: number;
  readonly p95Micros: number;
  readonly maxMicros: number;
}

export interface LargeListHostFrameEvidence {
  readonly operation: string;
  readonly phase: "initial" | LargeListHostPhase;
  readonly streamRevision: number;
  readonly viewport: LargeListViewport;
  readonly visibleStart: number;
  readonly visibleEnd: number;
  readonly materializedRows: number;
  readonly renderedRows: number;
  readonly activeIndex: number;
  readonly keyReads: number;
  readonly itemReads: number;
  readonly semanticHash: string;
  readonly textHash: string;
  readonly frameHash: string;
  readonly nativeFrameHash: string;
  readonly nativeFrame: LargeListNativeFrameWitness;
  readonly rows: readonly LargeListHostRowEvidence[];
  readonly text: string;
}

export type LargeListHostRowEvidence = LargeListControlRow;

export interface LargeListHostBounds {
  readonly logicalRows: number;
  readonly maxMaterializedRows: number;
  readonly maxRenderedRows: number;
  readonly maxKeyReadsPerOperation: number;
  readonly maxItemReadsPerOperation: number;
  readonly keyReads: number;
  readonly itemReads: number;
}

export interface LargeListHostMemoryEvidence {
  readonly available: boolean;
  readonly source: "process-rss-includes-js-and-native";
  readonly peakBytes: number | null;
  readonly samplesBytes: readonly (number | null)[];
}

export interface LargeListHostRepresentativeFrames {
  readonly wide: LargeListHostFrameEvidence;
  readonly narrow: LargeListHostFrameEvidence;
}

export interface LargeListHostBenchmarkReport {
  readonly benchmarkRevision: typeof LARGE_LIST_BENCHMARK_REVISION;
  readonly hostBoundaryRevision: typeof LARGE_LIST_HOST_BOUNDARY_REVISION;
  readonly fixture: LargeListFixture;
  readonly operations: number;
  readonly samples: number;
  readonly warmup: number;
  readonly environment: BenchmarkEnvironment;
  readonly boundary: Readonly<{
    readonly framework: "sytui";
    readonly renderer: "native-component-test-host";
    readonly fixtureRevision: typeof LARGE_LIST_FIXTURE_REVISION;
    readonly controlInterfaceRevision: typeof LARGE_LIST_CONTROL_INTERFACE_REVISION;
    readonly comparison: "verified";
  }>;
  readonly phases: Readonly<Record<LargeListHostPhase, LargeListHostPhaseEvidence>>;
  readonly bounds: LargeListHostBounds;
  readonly memory: LargeListHostMemoryEvidence;
  readonly frames: readonly LargeListHostFrameEvidence[];
  readonly representativeFrames: LargeListHostRepresentativeFrames;
  readonly controlRepresentativeFrames: Readonly<{
    readonly wide: LargeListControlFrame;
    readonly narrow: LargeListControlFrame;
  }>;
  readonly control: LargeListControlRunReport;
  readonly semanticParity: "verified";
}

export interface LargeListHostBenchmarkOptions {
  readonly fixture?: LargeListFixture;
  readonly samples?: number;
  readonly warmup?: number;
  readonly environment?: BenchmarkEnvironmentOptions;
  readonly nowMicros?: () => number;
  readonly sampleResources?: boolean;
  readonly controlExecutable?: LargeListControlProcessOptions["controlExecutable"];
  readonly controlArguments?: LargeListControlProcessOptions["controlArguments"];
  readonly controlCwd?: LargeListControlProcessOptions["controlCwd"];
  readonly controlTimeoutMs?: LargeListControlProcessOptions["controlTimeoutMs"];
}

interface LargeListRow {
  readonly key: string;
  readonly text: string;
}

interface MutableReadCounters {
  keyReads: number;
  itemReads: number;
  renderedRows: number;
}

interface HostState {
  readonly streamRevision: number;
  readonly activeIndex: number;
  readonly viewport: LargeListViewport;
}

interface MutableBounds {
  maxMaterializedRows: number;
  maxRenderedRows: number;
  maxKeyReadsPerOperation: number;
  maxItemReadsPerOperation: number;
}

interface RenderedLargeListRow {
  readonly index: number;
  readonly key: string;
  readonly renderedText: string;
}

interface SampleRun {
  readonly timings: Readonly<Record<LargeListHostPhase, readonly number[]>>;
  readonly frames: readonly LargeListHostFrameEvidence[];
}

const POINTER_JUMP_COMMAND = "large-list.pointer-jump";
const POINTER_JUMP_BINDINGS: readonly UIActionBinding[] = Object.freeze([
  Object.freeze({
    commandId: POINTER_JUMP_COMMAND,
    keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Enter"]) })]),
    pointerRoutes: Object.freeze([
      Object.freeze({ button: "primary" as const, gesture: "activate" as const }),
    ]),
    title: "jump to target row",
  }),
]);

const PHASES: readonly LargeListHostPhase[] = Object.freeze([
  "streaming",
  "moves",
  "pointer-jump",
  "resize-storm",
]);

function wallClockMicros(): number {
  return Math.max(0, Math.round(performance.now() * 1000));
}

function boundedRunCount(value: number, label: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`large-list ${label} must be an integer from 1 through ${maximum}`);
  }
  return value;
}

function boundedWarmup(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 10) {
    throw new Error("large-list warmup must be an integer from 0 through 10");
  }
  return value;
}

function emptyTimings(): Record<LargeListHostPhase, number[]> {
  return {
    "pointer-jump": [],
    "resize-storm": [],
    moves: [],
    streaming: [],
  };
}

function emptyCounters(): MutableReadCounters {
  return { itemReads: 0, keyReads: 0, renderedRows: 0 };
}

function sourceFor(
  fixture: LargeListFixture,
  streamRevision: number,
  counters: MutableReadCounters,
): VirtualListDataSource<LargeListRow> {
  return {
    count: fixture.logicalRows,
    getItem: (index) => {
      counters.itemReads += 1;
      const key = `row-${String(index)}`;
      return Object.freeze({
        key,
        text: `row ${String(index)} update ${String(streamRevision)}`,
      });
    },
    getKey: (index) => {
      counters.keyReads += 1;
      return `row-${String(index)}`;
    },
  };
}

function semanticHash(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const ordered = [...values].toSorted((left, right) => left - right);
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * ratio) - 1));
  return ordered[index] ?? 0;
}

function phaseEvidence(values: readonly number[]): LargeListHostPhaseEvidence {
  return Object.freeze({
    maxMicros: percentile(values, 1),
    operationCount: values.length,
    p50Micros: percentile(values, 0.5),
    p95Micros: percentile(values, 0.95),
    samplesMicros: Object.freeze([...values]),
  });
}

function resultValue<Value>(result: {
  readonly ok: boolean;
  readonly value?: Value;
  readonly error?: Readonly<{ readonly code?: string }>;
}): Value {
  if (result.ok && result.value !== undefined) return result.value;
  throw new Error(`large-list host operation failed: ${result.error?.code ?? "unknown"}`);
}

function sameViewport(left: LargeListViewport, right: LargeListViewport): boolean {
  return left.columns === right.columns && left.rows === right.rows;
}

function renderedRowEvidence(
  rowNodes: readonly SceneNode[],
  nodesById: ReadonlyMap<string, SceneNode>,
): readonly RenderedLargeListRow[] {
  return Object.freeze(
    rowNodes.map((node) => {
      const semantics = node.semantics;
      const index = Number(semantics?.value);
      const name = semantics?.name;
      const key = name?.startsWith("row ") === true ? name.slice(4) : null;
      const child = node.children.length === 1 ? nodesById.get(node.children[0] ?? "") : undefined;
      const renderedText = child?.props.kind === "text" ? child.props.text : null;
      if (
        semantics === null ||
        semantics === undefined ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        key === null ||
        key.length === 0 ||
        renderedText === null
      ) {
        throw new Error("large-list semantic row is missing its identity or content");
      }
      return Object.freeze({ index, key, renderedText });
    }),
  );
}

function requiredNativeFrame(
  output: ComponentTestRenderer<HostState>["output"],
  viewport: LargeListViewport,
  operation: string,
): NonNullable<typeof output.native.applied.nativeFrame> {
  const nativeFrame = output.native.applied.nativeFrame;
  if (nativeFrame === undefined) {
    throw new Error(`large-list native frame evidence is missing at ${operation}`);
  }
  if (
    nativeFrame.columns !== viewport.columns ||
    nativeFrame.rows !== viewport.rows ||
    nativeFrame.cells.length !== viewport.columns * viewport.rows ||
    nativeFrame.frameHash.length === 0 ||
    output.native.geometry === undefined ||
    output.native.output.byteLength === 0
  ) {
    throw new Error(`large-list native frame evidence is incomplete at ${operation}`);
  }
  return nativeFrame;
}

function nativeFrameWitness(frame: NativeFrameSnapshot): LargeListNativeFrameWitness {
  return Object.freeze({
    cells: Object.freeze(
      frame.cells.map((cell) => {
        switch (cell.kind) {
          case "empty":
            return Object.freeze({ headOffset: null, kind: "empty" as const, spanId: null });
          case "head":
            if (cell.spanId === null) throw new Error("large-list native head has no span ID");
            return Object.freeze({ headOffset: null, kind: "head" as const, spanId: cell.spanId });
          case "continuation":
            if (cell.spanId === null || cell.headOffset === null) {
              throw new Error("large-list native continuation has incomplete span metadata");
            }
            return Object.freeze({
              headOffset: cell.headOffset,
              kind: "continuation" as const,
              spanId: cell.spanId,
            });
        }
      }),
    ),
    columns: frame.columns,
    cursor: frame.cursor === null ? null : Object.freeze({ ...frame.cursor }),
    frameId: frame.frameHash,
    rows: frame.rows,
    spans: Object.freeze(
      frame.spans.map((span) =>
        Object.freeze({
          column: span.column,
          id: span.id,
          row: span.row,
          sourceEnd: span.sourceEnd,
          sourceNode: span.sourceNode,
          sourceStart: span.sourceStart,
          styleId: span.styleId,
          text: span.text,
          width: span.width,
        }),
      ),
    ),
  });
}

class LargeListHostSession {
  readonly #fixture: LargeListFixture;
  readonly #counters: MutableReadCounters = emptyCounters();
  readonly #listeners: Array<() => void> = [];
  readonly #model: VirtualizedListModel<LargeListRow>;
  readonly #source: AppSource<HostState>;
  readonly #renderer: ComponentTestRenderer<HostState>;
  #state: HostState;
  #disposed = false;

  constructor(fixture: LargeListFixture) {
    this.#fixture = fixture;
    this.#state = {
      activeIndex: 0,
      streamRevision: 0,
      viewport: fixture.initialViewport,
    };
    this.#model = createVirtualizedList({
      id: "large-list",
      label: "large list",
      overscan: fixture.overscan,
      renderItem: (item, context) => {
        this.#counters.renderedRows += 1;
        return Text({
          text: `${context.row.index === this.#state.activeIndex ? ">" : " "} ${item.text}`,
        });
      },
      rowHeight: fixture.rowHeight,
      source: sourceFor(fixture, 0, this.#counters),
      viewport: fixture.initialViewport,
    });
    this.#source = {
      dispose: (): void => {
        this.#listeners.length = 0;
      },
      getSnapshot: (): HostState => this.#state,
      render: (): UIElement => this.#renderRoot(),
      subscribe: (listener: () => void): (() => void) => {
        this.#listeners.push(listener);
        let subscribed = true;
        return () => {
          if (!subscribed) return;
          subscribed = false;
          const index = this.#listeners.indexOf(listener);
          if (index >= 0) this.#listeners.splice(index, 1);
        };
      },
    };
    this.#renderer = createComponentTestRenderer(this.#source, {
      actionPolicy: "strict",
      actions: {
        [POINTER_JUMP_COMMAND]: () => {
          this.#pointerJumpFromAction();
        },
      },
      onKey: (event) => this.#handleKey(event),
      onResize: (event) => this.#handleResize(event),
      viewport: fixture.initialViewport,
    });
  }

  get counters(): Readonly<MutableReadCounters> {
    return this.#counters;
  }

  get state(): HostState {
    return this.#state;
  }

  capture(operation: string, phase: "initial" | LargeListHostPhase): LargeListHostFrameEvidence {
    this.#assertActive();
    const output = this.#renderer.output;
    const nativeFrame = requiredNativeFrame(output, this.#state.viewport, operation);
    const materialized = resultValue(this.#model.materialize());
    const listNode = output.scene.nodes.find((node) => node.semantics?.role === "list");
    const statusNode = output.scene.nodes.find(
      (node) => node.semantics?.role === "status" && node.semantics.name === "active row",
    );
    const rowNodes = output.scene.nodes.filter((node) => node.semantics?.role === "listitem");
    const nodesById = new Map(output.scene.nodes.map((node) => [node.id, node] as const));
    const renderedRows = renderedRowEvidence(rowNodes, nodesById);
    const expectedRows = materialized.rows.map((row) => ({
      index: row.index,
      key: row.key,
      text: `${row.index === this.#state.activeIndex ? ">" : " "} ${row.item.text}`,
    }));
    if (
      listNode === undefined ||
      statusNode === undefined ||
      statusNode.semantics?.value !== String(this.#state.activeIndex) ||
      this.#state.activeIndex < materialized.visibleStart ||
      this.#state.activeIndex >= materialized.visibleEnd ||
      listNode.semantics?.value !==
        `${String(materialized.visibleStart + 1)}-${String(materialized.visibleEnd)} of ${String(materialized.totalCount)}` ||
      renderedRows.length !== expectedRows.length ||
      renderedRows.some(
        (row, position) =>
          row.index !== expectedRows[position]?.index ||
          row.key !== expectedRows[position]?.key ||
          row.renderedText !== expectedRows[position]?.text,
      )
    ) {
      throw new Error(`large-list semantic parity failed at ${operation}`);
    }
    if (
      output.frame.columns !== this.#state.viewport.columns ||
      output.frame.rows !== this.#state.viewport.rows ||
      output.frame.cells.length !== this.#state.viewport.columns * this.#state.viewport.rows
    ) {
      throw new Error(`large-list frame dimensions failed at ${operation}`);
    }
    const semantic: JsonValue = {
      activeIndex: this.#state.activeIndex,
      listValue: listNode.semantics?.value ?? null,
      rows: renderedRows.map(({ index, key, renderedText }) => ({
        index,
        key,
        text: renderedText.slice(2),
      })),
      statusValue: statusNode.semantics?.value ?? null,
      streamRevision: this.#state.streamRevision,
      viewport: {
        columns: this.#state.viewport.columns,
        rows: this.#state.viewport.rows,
      },
    };
    const text = this.#renderer.screen.captureText();
    const nativeFrameData = nativeFrameWitness(nativeFrame);
    const rows = Object.freeze(
      renderedRows.map(({ index, key, renderedText }) =>
        Object.freeze({ index, key, text: renderedText.slice(2) }),
      ),
    );
    const frameData: LargeListControlFrameData = Object.freeze({
      activeIndex: this.#state.activeIndex,
      materializedRows: materialized.rows.length,
      nativeFrame: nativeFrameData,
      operation,
      rows,
      streamRevision: this.#state.streamRevision,
      text,
      viewport: this.#state.viewport,
      visibleEnd: materialized.visibleEnd,
      visibleStart: materialized.visibleStart,
    });
    return Object.freeze({
      ...frameData,
      frameHash: largeListFrameHash(frameData),
      itemReads: this.#counters.itemReads,
      keyReads: this.#counters.keyReads,
      nativeFrameHash: largeListNativeFrameHash(nativeFrameData),
      phase,
      renderedRows: rowNodes.length,
      semanticHash: semanticHash(semantic),
      textHash: largeListTextHash(text),
    });
  }

  async stream(revision: number): Promise<void> {
    this.#assertActive();
    if (revision !== this.#state.streamRevision + 1) {
      throw new Error(`large-list stream revision ${revision} is out of order`);
    }
    const updated = this.#model.update(sourceFor(this.#fixture, revision, this.#counters));
    resultValue(updated);
    this.#state = Object.freeze({ ...this.#state, streamRevision: revision });
    this.#notify();
    await this.#flush();
  }

  async move(delta: 1): Promise<void> {
    this.#assertActive();
    const next = Math.min(this.#fixture.logicalRows - 1, this.#state.activeIndex + delta);
    const moved = this.#model.scrollTo(next);
    resultValue(moved);
    this.#state = Object.freeze({ ...this.#state, activeIndex: next });
    this.#notify();
    await this.#flush();
  }

  async pointerJump(): Promise<void> {
    this.#assertActive();
    const target = this.#renderer.screen.getByRole("button", {
      name: `jump to row ${String(this.#fixture.pointerJump)}`,
    });
    const receipt = await this.#renderer.user.clickTarget(target);
    resultValue(receipt);
    if (this.#state.activeIndex !== this.#fixture.pointerJump) {
      throw new Error("large-list pointer jump did not update the active row");
    }
  }

  async resize(viewport: LargeListViewport): Promise<void> {
    this.#assertActive();
    const receipt = await this.#renderer.user.resize(viewport);
    resultValue(receipt);
    if (!sameViewport(this.#state.viewport, viewport)) {
      throw new Error("large-list resize did not update the active viewport");
    }
  }

  async reset(): Promise<void> {
    this.#assertActive();
    if (!sameViewport(this.#state.viewport, this.#fixture.initialViewport)) {
      await this.resize(this.#fixture.initialViewport);
    }
    const moved = this.#model.scrollTo(0);
    resultValue(moved);
    const updated = this.#model.update(sourceFor(this.#fixture, 0, this.#counters));
    resultValue(updated);
    this.#state = Object.freeze({
      activeIndex: 0,
      streamRevision: 0,
      viewport: this.#fixture.initialViewport,
    });
    this.#notify();
    await this.#flush();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const disposed = this.#renderer.dispose();
    resultValue(disposed);
  }

  #renderRoot(): UIElement {
    this.#counters.renderedRows = 0;
    const jump = Button({
      bindings: POINTER_JUMP_BINDINGS,
      commandId: POINTER_JUMP_COMMAND,
      id: "large-list-pointer-jump",
      label: `jump to row ${String(this.#fixture.pointerJump)}`,
    });
    const status = Text({
      id: "large-list-active",
      semantics: {
        live: "polite",
        name: "active row",
        role: "status",
        value: String(this.#state.activeIndex),
      },
      text: `active row ${String(this.#state.activeIndex)}`,
    });
    return Object.freeze({
      children: Object.freeze([jump, status, this.#model.render()]),
      kind: "view" as const,
      key: null,
      props: Object.freeze({
        id: "large-list-host-benchmark",
        label: "large list host benchmark",
        style: { layout: { direction: "column" as const, overflow: "clip" as const } },
      }),
    });
  }

  #pointerJumpFromAction(): void {
    const moved = this.#model.scrollTo(this.#fixture.pointerJump);
    resultValue(moved);
    this.#state = Object.freeze({ ...this.#state, activeIndex: this.#fixture.pointerJump });
    this.#notify();
  }

  #handleKey(event: InputKeyEvent): boolean {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return false;
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const next = Math.min(
      this.#fixture.logicalRows - 1,
      Math.max(0, this.#state.activeIndex + delta),
    );
    const moved = this.#model.scrollTo(next);
    resultValue(moved);
    this.#state = Object.freeze({ ...this.#state, activeIndex: next });
    this.#notify();
    return true;
  }

  #handleResize(event: InputResizeEvent): void {
    const viewport = Object.freeze({ columns: event.columns, rows: event.rows });
    const resized = this.#model.resize(viewport);
    resultValue(resized);
    this.#state = Object.freeze({ ...this.#state, viewport });
    this.#notify();
  }

  async #flush(): Promise<void> {
    const flushed = await this.#renderer.flush();
    resultValue(flushed);
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error("large-list host session is disposed");
  }
}

async function runOperation(
  session: LargeListHostSession,
  operation: LargeListControlOperation,
): Promise<void> {
  switch (operation.kind) {
    case "stream":
      await session.stream(operation.revision);
      return;
    case "move":
      await session.move(operation.delta);
      return;
    case "pointer-jump":
      await session.pointerJump();
      return;
    case "resize":
      await session.resize(operation.viewport);
      return;
  }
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

function phaseFor(operation: LargeListControlOperation): LargeListHostPhase {
  switch (operation.kind) {
    case "stream":
      return "streaming";
    case "move":
      return "moves";
    case "pointer-jump":
      return "pointer-jump";
    case "resize":
      return "resize-storm";
  }
}

async function runScenario(
  session: LargeListHostSession,
  operations: readonly LargeListControlOperation[],
  nowMicros: () => number,
  bounds: MutableBounds,
): Promise<SampleRun> {
  const timings = emptyTimings();
  const frames: LargeListHostFrameEvidence[] = [];
  const initial = session.capture("initial", "initial");
  frames.push(initial);
  let previousKeyReads = session.counters.keyReads;
  let previousItemReads = session.counters.itemReads;
  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index];
    if (operation === undefined) throw new Error("large-list operation is missing");
    const phase = phaseFor(operation);
    const started = nowMicros();
    await runOperation(session, operation);
    const elapsed = Math.max(0, Math.round(nowMicros() - started));
    timings[phase].push(elapsed);
    const keyReads = session.counters.keyReads - previousKeyReads;
    const itemReads = session.counters.itemReads - previousItemReads;
    bounds.maxKeyReadsPerOperation = Math.max(bounds.maxKeyReadsPerOperation, keyReads);
    bounds.maxItemReadsPerOperation = Math.max(bounds.maxItemReadsPerOperation, itemReads);
    previousKeyReads = session.counters.keyReads;
    previousItemReads = session.counters.itemReads;
    const checkpoint =
      operation.kind === "stream" && operation.revision === LARGE_LIST_STREAM_UPDATES
        ? true
        : operation.kind === "move" && index > LARGE_LIST_STREAM_UPDATES
          ? index === LARGE_LIST_STREAM_UPDATES + LARGE_LIST_SELECTION_MOVES - 1
          : operation.kind === "pointer-jump" || operation.kind === "resize";
    const frame = session.capture(operationName(operation, index), phase);
    bounds.maxMaterializedRows = Math.max(bounds.maxMaterializedRows, frame.materializedRows);
    bounds.maxRenderedRows = Math.max(bounds.maxRenderedRows, frame.renderedRows);
    if (checkpoint) frames.push(frame);
  }
  return Object.freeze({
    frames: Object.freeze(frames),
    timings: Object.freeze({
      "pointer-jump": Object.freeze(timings["pointer-jump"]),
      "resize-storm": Object.freeze(timings["resize-storm"]),
      moves: Object.freeze(timings.moves),
      streaming: Object.freeze(timings.streaming),
    }),
  });
}

function mergeFrames(
  target: LargeListHostFrameEvidence[],
  source: readonly LargeListHostFrameEvidence[],
): void {
  for (const frame of source) {
    if (frame.phase === "initial") continue;
    target.push(frame);
  }
}

function representativeHostFrames(
  frames: readonly LargeListHostFrameEvidence[],
): LargeListHostRepresentativeFrames {
  const wide = frames.find((frame: LargeListHostFrameEvidence) => frame.viewport.columns === 80);
  const narrow = frames.find((frame: LargeListHostFrameEvidence) => frame.viewport.columns === 20);
  if (wide === undefined || narrow === undefined) {
    throw new Error("large-list host did not capture wide and narrow representative frames");
  }
  return Object.freeze({ narrow, wide });
}

function representativeControlFrames(frames: readonly LargeListControlFrame[]): Readonly<{
  readonly wide: LargeListControlFrame;
  readonly narrow: LargeListControlFrame;
}> {
  let wide: LargeListControlFrame | undefined;
  let narrow: LargeListControlFrame | undefined;
  for (const frame of frames) {
    if (frame.viewport.columns === 80 && wide === undefined) wide = frame;
    if (frame.viewport.columns === 20 && narrow === undefined) narrow = frame;
  }
  if (wide === undefined || narrow === undefined) {
    throw new Error("large-list control did not capture wide and narrow representative frames");
  }
  return Object.freeze({ narrow, wide });
}

function assertCrossHostSemanticParity(
  hostFrames: readonly LargeListHostFrameEvidence[],
  controlFrames: LargeListControlRunReport["frames"],
): void {
  if (hostFrames.length !== controlFrames.length) {
    throw new Error("large-list cross-host semantic parity has mismatched checkpoints");
  }
  for (let index = 0; index < hostFrames.length; index += 1) {
    const host = hostFrames[index];
    const control = controlFrames[index];
    if (host === undefined || control === undefined) {
      throw new Error("large-list cross-host semantic parity checkpoint is missing");
    }
    if (
      host.operation !== control.operation ||
      !sameViewport(host.viewport, control.viewport) ||
      host.streamRevision !== control.streamRevision ||
      host.visibleStart !== control.visibleStart ||
      host.visibleEnd !== control.visibleEnd ||
      host.materializedRows !== control.materializedRows ||
      host.activeIndex !== control.activeIndex ||
      host.semanticHash !== control.semanticHash ||
      host.rows.length !== control.rows.length ||
      host.rows.some(
        (row, rowIndex) =>
          row.index !== control.rows[rowIndex]?.index ||
          row.key !== control.rows[rowIndex]?.key ||
          row.text !== control.rows[rowIndex]?.text,
      )
    ) {
      throw new Error(`large-list cross-host semantic parity failed at ${host.operation}`);
    }
  }
}

export async function runLargeListHostBenchmark(
  options: LargeListHostBenchmarkOptions = {},
): Promise<LargeListHostBenchmarkReport> {
  const fixture = options.fixture ?? LARGE_LIST_FIXTURE;
  validateLargeListFixture(fixture);
  const samples = boundedRunCount(options.samples ?? 3, "samples", 20);
  const warmup = boundedWarmup(options.warmup ?? 1);
  const operations = largeListControlOperations(fixture);
  const nowMicros = options.nowMicros ?? wallClockMicros;
  const sampleResources = options.sampleResources ?? true;
  const environment = createBenchmarkEnvironment(options.environment);
  const session = new LargeListHostSession(fixture);
  const phaseTimings = emptyTimings();
  const frames: LargeListHostFrameEvidence[] = [];
  const rssSamples: Array<number | null> = [];
  const initial = session.capture("initial", "initial");
  const bounds: MutableBounds = {
    maxItemReadsPerOperation: 0,
    maxKeyReadsPerOperation: 0,
    maxMaterializedRows: initial.materializedRows,
    maxRenderedRows: initial.renderedRows,
  };
  try {
    for (let index = 0; index < warmup; index += 1) {
      await runScenario(session, operations, nowMicros, bounds);
      await session.reset();
    }
    for (let index = 0; index < samples; index += 1) {
      const before = sampleResources ? process.memoryUsage().rss : null;
      const sample = await runScenario(session, operations, nowMicros, bounds);
      const after = sampleResources ? process.memoryUsage().rss : null;
      rssSamples.push(sampleResources ? Math.max(before ?? 0, after ?? 0) : null);
      if (frames.length === 0) frames.push(...sample.frames);
      else mergeFrames(frames, sample.frames);
      for (const phase of PHASES) phaseTimings[phase].push(...sample.timings[phase]);
      await session.reset();
    }
  } finally {
    session.dispose();
  }
  const phaseReport = Object.fromEntries(
    PHASES.map((phase) => [phase, phaseEvidence(phaseTimings[phase])]),
  ) as Record<LargeListHostPhase, LargeListHostPhaseEvidence>;
  const allRss = rssSamples.filter((value): value is number => value !== null);
  const controlResult = await runLargeListControlProcess({
    controlArguments: options.controlArguments,
    controlCwd: options.controlCwd,
    controlExecutable: options.controlExecutable,
    controlTimeoutMs: options.controlTimeoutMs,
    environment: options.environment,
    fixture,
    operations,
    sampleResources,
    samples,
    warmup,
  });
  assertCrossHostSemanticParity(frames, controlResult.report.frames);
  const control = Object.freeze(controlResult.report);
  const controlRepresentativeFrames = representativeControlFrames(control.frames);
  return Object.freeze({
    benchmarkRevision: LARGE_LIST_BENCHMARK_REVISION,
    boundary: Object.freeze({
      comparison: "verified" as const,
      controlInterfaceRevision: LARGE_LIST_CONTROL_INTERFACE_REVISION,
      fixtureRevision: LARGE_LIST_FIXTURE_REVISION,
      framework: "sytui" as const,
      renderer: "native-component-test-host" as const,
    }),
    bounds: Object.freeze({
      itemReads: session.counters.itemReads,
      keyReads: session.counters.keyReads,
      logicalRows: fixture.logicalRows,
      maxItemReadsPerOperation: bounds.maxItemReadsPerOperation,
      maxKeyReadsPerOperation: bounds.maxKeyReadsPerOperation,
      maxMaterializedRows: bounds.maxMaterializedRows,
      maxRenderedRows: bounds.maxRenderedRows,
    }),
    environment,
    fixture,
    frames: Object.freeze(frames),
    hostBoundaryRevision: LARGE_LIST_HOST_BOUNDARY_REVISION,
    memory: Object.freeze({
      available: sampleResources,
      peakBytes: allRss.length === 0 ? null : Math.max(...allRss),
      samplesBytes: Object.freeze(rssSamples),
      source: "process-rss-includes-js-and-native" as const,
    }),
    operations: operations.length,
    phases: Object.freeze(phaseReport),
    representativeFrames: representativeHostFrames(frames),
    controlRepresentativeFrames,
    control,
    samples,
    semanticParity: "verified" as const,
    warmup,
  });
}

export {
  LARGE_LIST_CONTROL_INTERFACE_REVISION,
  LARGE_LIST_FIXTURE_REVISION,
  LARGE_LIST_FIXTURE,
  LARGE_LIST_POINTER_JUMP,
  LARGE_LIST_SELECTION_MOVES,
  LARGE_LIST_STREAM_UPDATES,
  largeListControlOperations,
};
