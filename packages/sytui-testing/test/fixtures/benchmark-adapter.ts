import { SelectionController, VirtualizationController } from "@sytui/controllers";
import { jsx, mount, Text } from "@sytui/jsx";

import type { BenchmarkAdapterResult, BenchmarkCounters } from "../../src/index.ts";

function emptyCounters(): BenchmarkCounters {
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

export function adapterProbe(nodeCount: number): BenchmarkAdapterResult {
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
    ...emptyCounters(),
    allocations: nodeCount + selection.snapshot.items.length,
    bytes: JSON.stringify(app.element).length,
    cellsScanned: app.element.children.length * 4,
    changedCells: app.element.children.length,
    nodesVisited: nodeCount,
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
