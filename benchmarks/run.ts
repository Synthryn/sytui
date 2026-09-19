import { SelectionController, VirtualizationController } from "@sytui/controllers";
import { createNativeSession } from "@sytui/host-node";
import { jsx, mount, Text } from "@sytui/jsx";
import {
  BenchmarkFailure,
  runTierABenchmarks,
  runHitTestBenchmarks,
  type BenchmarkAdapterResult,
  type BenchmarkCounters,
} from "@sytui/testing";
import { runLargeListHostBenchmark } from "./large-list-host.ts";

declare const process: {
  readonly argv: readonly string[];
  readonly stdout: Readonly<{ write(value: string): boolean }>;
  readonly stderr: Readonly<{ write(value: string): boolean }>;
  exitCode: number;
};

const NATIVE_COMMIT_MAGIC = [83, 89, 84, 77] as const;

function u16(value: number): readonly number[] {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function u32(value: number): readonly number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function u64(value: number): readonly number[] {
  const bytes: number[] = [];
  let remaining = BigInt(value);
  for (let index = 0; index < 8; index += 1) {
    bytes.push(Number(remaining & 0xffn));
    remaining >>= 8n;
  }
  return bytes;
}

function nativeHandle(node: number): readonly number[] {
  return [...u64(1), ...u64(node), ...u64(1)];
}

function nativeCommit(nodeCount: number): Uint8Array {
  const text = new TextEncoder().encode(`native-${nodeCount}`);
  return Uint8Array.from([
    ...NATIVE_COMMIT_MAGIC,
    ...u16(0),
    ...u16(1),
    ...u16(3),
    1,
    ...nativeHandle(1),
    3,
    ...nativeHandle(2),
    ...nativeHandle(1),
    ...u32(text.byteLength),
    ...text,
    7,
    ...u64(1),
  ]);
}

function waitForNativeReady(ready: () => number, label: string): void {
  for (let attempt = 0; attempt < 100_000; attempt += 1) {
    if (ready() > 0) return;
  }
  throw new Error(`native benchmark ${label} did not become ready`);
}

function exerciseNativeAdapter(nodeCount: number): void {
  const session = createNativeSession({ headless: true });
  try {
    const commitWithContext = session.commitWithContext;
    if (commitWithContext === undefined) {
      throw new Error("native benchmark artifact does not expose commit context");
    }
    const acknowledgement = commitWithContext.call(session, nativeCommit(nodeCount), {
      sessionGeneration: "1",
      sceneRevision: String(nodeCount),
      rootEpoch: "1",
      columns: 80,
      rows: 24,
    });
    if (!acknowledgement.accepted) {
      throw new Error("native benchmark commit was not accepted");
    }
    const pendingReadyEvents =
      session.pendingReadyEvents === undefined
        ? () => session.pendingEvents()
        : () => session.pendingReadyEvents?.() ?? 0;
    waitForNativeReady(pendingReadyEvents, "commit completion");
    const commits = session.drainEvents(1);
    if (commits.length !== 1 || commits[0]?.applied === undefined) {
      throw new Error("native benchmark did not publish applied commit evidence");
    }
    const output =
      session.pendingOutput() > 0 ? session.drainOutput(session.pendingOutput()) : new Uint8Array();
    if (output.byteLength === 0) {
      throw new Error("native benchmark did not capture its output");
    }
    if (output.includes(0x1b)) {
      throw new Error("native benchmark emitted terminal control bytes");
    }

    const feedInputWithAdmission = session.feedInputWithAdmission;
    const drainInputEventsWithProvenance = session.drainInputEventsWithProvenance;
    const pendingReadyInputEvents = session.pendingReadyInputEvents;
    if (
      feedInputWithAdmission === undefined ||
      drainInputEventsWithProvenance === undefined ||
      pendingReadyInputEvents === undefined
    ) {
      throw new Error("native benchmark artifact does not expose input provenance");
    }
    const input = feedInputWithAdmission.call(session, new TextEncoder().encode("a"));
    if (input.count !== 1) {
      throw new Error(`native benchmark admitted ${String(input.count)} input events`);
    }
    waitForNativeReady(() => pendingReadyInputEvents.call(session), "input completion");
    const drainedInput = drainInputEventsWithProvenance.call(session, input.count);
    if (drainedInput.events?.length !== input.count) {
      throw new Error("native benchmark dropped a public input record");
    }
  } finally {
    session.dispose();
  }
}

function adapterProbe(nodeCount: number): BenchmarkAdapterResult {
  let state = { nodeCount };
  const listeners: Array<() => void> = [];
  const source = {
    dispose: (): void => {
      listeners.length = 0;
    },
    getSnapshot: (): Readonly<{ readonly nodeCount: number }> => state,
    render: (current: Readonly<{ readonly nodeCount: number }>) =>
      jsx("view", {
        children: Array.from({ length: current.nodeCount }, (_, index) =>
          Text({ text: `item-${index}`, selectable: index === 0 }),
        ),
        label: "benchmark adapter",
      }),
    subscribe: (listener: () => void): (() => void) => {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
  };
  const app = mount(source, { maxRequests: 32 });
  const handle = app.handle("item-0");
  handle.focus();
  handle.measure();
  handle.command("item.activate");
  state = { nodeCount: nodeCount + 1 };
  for (const listener of listeners) listener();
  exerciseNativeAdapter(nodeCount);
  const selection = new SelectionController({
    items: Array.from({ length: Math.min(32, nodeCount) }, (_, index) => ({
      id: `item-${index}`,
      label: `item ${index}`,
    })),
  });
  selection.dispatch({ kind: "keyboard", key: "ArrowDown" });
  const virtualization = new VirtualizationController({
    itemCount: nodeCount,
    overscan: 4,
    viewportSize: 40,
  });
  virtualization.scrollTo(Math.floor(nodeCount / 2));
  const requests = app.drainRequests();
  const counters: BenchmarkCounters = {
    allocations: nodeCount + selection.snapshot.items.length,
    bytes: JSON.stringify(app.element).length,
    cellsScanned: app.element.children.length * 4,
    changedCells: app.element.children.length,
    nodesVisited: nodeCount,
    queuePeak: 0,
    writeCalls: 1,
  };
  const result: BenchmarkAdapterResult = {
    correctness: {
      activeIndex: selection.snapshot.activeIndex,
      childCount: app.element.children.length,
      requests: requests.map((request) => request.kind),
      virtualRange: [virtualization.snapshot.start, virtualization.snapshot.end],
    },
    counters,
  };
  app.dispose();
  selection.dispose();
  virtualization.dispose();
  return result;
}

const focused = process.argv.includes("--focused");
async function main(): Promise<void> {
  try {
    const report = process.argv.includes("--large-list")
      ? await runLargeListHostBenchmark({
          samples: focused ? 1 : 3,
          warmup: focused ? 0 : 1,
        })
      : process.argv.includes("--hit-test")
        ? runHitTestBenchmarks({
            samples: 3,
            warmup: focused ? 0 : 1,
          })
        : runTierABenchmarks({
            adapterProbe,
            samples: focused ? 1 : 3,
            warmup: focused ? 0 : 1,
          });
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } catch (error: unknown) {
    const detail =
      error instanceof BenchmarkFailure
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : "unknown benchmark failure";
    process.stderr.write(`${detail}\n`);
    process.exitCode = 1;
  }
}

void main();
