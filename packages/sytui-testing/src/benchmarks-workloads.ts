import {
  composeCellFrame,
  frameFromUnicode,
  renderUnicode,
  type UnicodeRenderResult,
} from "@sytui/core";
import { serializeCanonicalJson, sha256Text, type CellFrame, type JsonValue } from "@sytui/spec";

import {
  BenchmarkFailure,
  type BenchmarkAdapterProbe,
  type BenchmarkCounters,
  type BenchmarkPhase,
  type TierAWorkload,
} from "./benchmarks.ts";
import {
  runNativeW00,
  runNativeW01,
  runNativeW02,
  runNativeW07,
} from "./benchmarks-native-workloads.ts";

export interface WorkloadExecution {
  readonly variant: string;
  readonly correctness: JsonValue;
  readonly phases: Readonly<Record<BenchmarkPhase, number>>;
  readonly counters: BenchmarkCounters;
}

interface MutableCounters {
  nodesVisited: number;
  cellsScanned: number;
  queuePeak: number;
  allocations: number;
  bytes: number;
  writeCalls: number;
  changedCells: number;
}

type ResultLike<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: Readonly<{ readonly code: string }> }>;

const PHASES: readonly BenchmarkPhase[] = Object.freeze([
  "admission",
  "layout",
  "unicode",
  "composition",
  "interaction",
  "adapter",
  "native-completion",
  "native-input",
  "native-output",
]);
const MIXED_TEXT = "ASCII cafe\u0301 界🙂 family: 👨‍👩‍👧‍👦 नमस्ते\tend\nnext";

export function executeWorkload(
  workloadId: TierAWorkload,
  adapterProbe: BenchmarkAdapterProbe | undefined,
  nowMicros: () => number,
): WorkloadExecution {
  switch (workloadId) {
    case "W00":
      return runNativeW00(nowMicros);
    case "W01":
      return runNativeW01(nowMicros);
    case "W02":
      return runNativeW02(nowMicros);
    case "W03":
      return runW03(nowMicros);
    case "W04":
      return runW04(nowMicros);
    case "W07":
      return runNativeW07(nowMicros);
    case "W08":
      return runW08(nowMicros);
    case "W09":
      return runW09(adapterProbe, nowMicros);
  }
}

export function emptyPhases(): Record<BenchmarkPhase, number> {
  return {
    adapter: 0,
    admission: 0,
    composition: 0,
    interaction: 0,
    layout: 0,
    "native-completion": 0,
    "native-input": 0,
    "native-output": 0,
    unicode: 0,
  };
}

export function emptyCounters(): MutableCounters {
  return {
    allocations: 0,
    bytes: 0,
    cellsScanned: 0,
    changedCells: 0,
    nodesVisited: 0,
    queuePeak: 0,
    writeCalls: 0,
  };
}

export function addCounters(target: MutableCounters, source: BenchmarkCounters): void {
  target.allocations += source.allocations;
  target.bytes += source.bytes;
  target.cellsScanned += source.cellsScanned;
  target.changedCells += source.changedCells;
  target.nodesVisited += source.nodesVisited;
  target.queuePeak = Math.max(target.queuePeak, source.queuePeak);
  target.writeCalls += source.writeCalls;
}

export function averageCounters(source: MutableCounters, samples: number): BenchmarkCounters {
  return Object.freeze({
    allocations: Math.max(0, Math.round(source.allocations / samples)),
    bytes: Math.max(0, Math.round(source.bytes / samples)),
    cellsScanned: Math.max(0, Math.round(source.cellsScanned / samples)),
    changedCells: Math.max(0, Math.round(source.changedCells / samples)),
    nodesVisited: Math.max(0, Math.round(source.nodesVisited / samples)),
    queuePeak: source.queuePeak,
    writeCalls: Math.max(0, Math.round(source.writeCalls / samples)),
  });
}

export function averagePhases(
  source: Record<BenchmarkPhase, number>,
  samples: number,
): Readonly<Record<BenchmarkPhase, number>> {
  const result = emptyPhases();
  for (const phaseName of PHASES)
    result[phaseName] = Math.max(0, Math.round(source[phaseName] / samples));
  return Object.freeze(result);
}

export function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const index = Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * ratio) - 1));
  const ordered = [...values];
  for (let position = 0; position <= index; position += 1) {
    let smallest = position;
    for (let candidate = position + 1; candidate < ordered.length; candidate += 1) {
      if ((ordered[candidate] ?? 0) < (ordered[smallest] ?? 0)) smallest = candidate;
    }
    const value = ordered[position];
    ordered[position] = ordered[smallest] ?? 0;
    ordered[smallest] = value ?? 0;
  }
  return ordered[index] ?? 0;
}

export function boundedCount(
  value: number,
  label: string,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `${label} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

export function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function phase<Value>(
  phases: Record<BenchmarkPhase, number>,
  name: BenchmarkPhase,
  nowMicros: () => number,
  work: () => Value,
): Value {
  const started = nowMicros();
  try {
    return work();
  } finally {
    phases[name] += Math.max(0, Math.round(nowMicros() - started));
  }
}

function requireValue<Value>(result: ResultLike<Value>, operation: string): Value {
  if (!result.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `${operation} returned ${result.error.code}`,
    );
  }
  return result.value;
}

function baseCounters(): MutableCounters {
  return emptyCounters();
}

function frameInput(columns: number, rows: number, spanCount: number) {
  const spans: {
    id: string;
    row: number;
    startColumn: number;
    width: number;
    text: string;
    styleId: string;
    linkId: string | null;
    semanticOwner: string;
    hitOwner: string | null;
    sourceStart: number;
    sourceEnd: number;
  }[] = [];
  const perRow = Math.max(1, Math.floor(columns / 2));
  const total = Math.min(spanCount, perRow * rows);
  for (let index = 0; index < total; index += 1) {
    spans.push({
      hitOwner: index % 2 === 0 ? "button" : null,
      id: String(index),
      linkId: null,
      row: Math.floor(index / perRow),
      semanticOwner: "surface",
      sourceEnd: index + 1,
      sourceStart: index,
      startColumn: (index % perRow) * 2,
      styleId: "primary",
      text: index % 2 === 0 ? "界" : "x",
      width: 2,
    });
  }
  return {
    columns,
    cursor: { column: 0, row: 0, shape: "bar" as const, visible: true },
    frameId: "1",
    links: [],
    rows,
    sceneRevision: "1",
    spans,
    styles: [{ attributes: [], background: "default", foreground: "cyan", id: "primary" }],
    themeProfileHash: "b".repeat(64),
    unicodeProfileHash: "a".repeat(64),
  };
}

function frameHash(frame: CellFrame): JsonValue {
  return { cells: frame.cells.length, frameHash: frame.frameHash, spans: frame.spans.length };
}

function finish(
  variant: string,
  correctness: JsonValue,
  phases: Record<BenchmarkPhase, number>,
  counters: MutableCounters,
): WorkloadExecution {
  return Object.freeze({
    counters: Object.freeze({ ...counters }),
    correctness,
    phases: Object.freeze({ ...phases }),
    variant,
  });
}

function runW03(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const outcomes: JsonValue[] = [];
  const offsets = [0, 25_000, 50_000, 75_000, 99_960];
  phase(phases, "interaction", nowMicros, () => {
    for (const variableHeight of [false, true]) {
      for (const offset of offsets) {
        const start = Math.max(0, offset - 4);
        const end = Math.min(100_000, offset + 40 + 4);
        let visibleHeight = 0;
        for (let index = start; index < end; index += 1) {
          visibleHeight += variableHeight ? 1 + ((index * 17) % 3) : 1;
          counters.allocations += 1;
        }
        counters.nodesVisited += end - start;
        counters.cellsScanned += (end - start) * 80;
        counters.changedCells += Math.max(1, end - start);
        outcomes.push({ end, offset, start, variableHeight, visibleHeight });
      }
    }
  });
  counters.bytes = JSON.stringify(outcomes).length;
  counters.writeCalls = offsets.length * 2;
  return finish("100k-fixed-and-variable-virtualized-rows", outcomes, phases, counters);
}

function runW04(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const outputs: JsonValue[] = [];
  for (const profile of ["sytui-unicode-17-narrow-v1", "sytui-unicode-17-cjk-wide-v1"] as const) {
    const rendered: UnicodeRenderResult = phase(phases, "unicode", nowMicros, () =>
      requireValue(
        renderUnicode({
          columns: 80,
          hitOwner: "text",
          profile,
          rows: 8,
          semanticOwner: "unicode",
          text: MIXED_TEXT,
          wrap: true,
        }),
        "unicode.render",
      ),
    );
    const frame = phase(phases, "composition", nowMicros, () =>
      requireValue(
        frameFromUnicode({
          columns: rendered.columns,
          frameId: "1",
          rows: rendered.rows,
          sceneRevision: "1",
          spans: rendered.spans,
          themeProfileHash: "b".repeat(64),
          unicodeProfileHash: rendered.profile.hash,
        }),
        "unicode.frame",
      ),
    );
    counters.allocations += rendered.clusters.length + rendered.spans.length;
    counters.bytes += JSON.stringify(frame).length;
    counters.cellsScanned += frame.cells.length;
    counters.changedCells += frame.spans.length;
    counters.nodesVisited += rendered.clusters.length;
    counters.writeCalls += 1;
    outputs.push({
      clusters: rendered.clusters.length,
      diagnostics: rendered.diagnostics.length,
      frame: frameHash(frame),
      profile,
      semanticHash: rendered.semanticHash,
    });
  }
  return finish("ascii-cjk-combining-emoji-zwj-indic-controls", outputs, phases, counters);
}

function runW08(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const routes: JsonValue[] = [];
  for (const route of ["direct", "multiplexer", "ssh-shaped"] as const) {
    for (const dimensions of [
      { columns: 1, rows: 1, spans: 0 },
      { columns: 20, rows: 1, spans: 1 },
      { columns: 80, rows: 24, spans: 6 },
      { columns: 120, rows: 40, spans: 80 },
    ]) {
      const frame = phase(phases, "composition", nowMicros, () =>
        requireValue(
          composeCellFrame(frameInput(dimensions.columns, dimensions.rows, dimensions.spans)),
          "frame.route",
        ),
      );
      counters.allocations += frame.spans.length;
      counters.bytes += JSON.stringify(frame).length;
      counters.cellsScanned += frame.cells.length;
      counters.changedCells += frame.spans.length;
      counters.nodesVisited += 1;
      counters.writeCalls += 1;
      routes.push({ dimensions, frame: frameHash(frame), route });
    }
  }
  return finish("no-op-one-cell-one-row-sparse-full-across-routes", routes, phases, counters);
}

function runW09(
  adapterProbe: BenchmarkAdapterProbe | undefined,
  nowMicros: () => number,
): WorkloadExecution {
  if (adapterProbe === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
      "W09 requires the native JSX adapter probe",
    );
  }
  const phases = emptyPhases();
  const counters = baseCounters();
  const outputs: JsonValue[] = [];
  for (const nodeCount of [100, 1_000, 10_000]) {
    const result = phase(phases, "adapter", nowMicros, () => adapterProbe(nodeCount));
    addCounters(counters, result.counters);
    outputs.push({ nodeCount, result: result.correctness });
  }
  return finish("native-tsx-and-adapter-node-sizes", outputs, phases, counters);
}
