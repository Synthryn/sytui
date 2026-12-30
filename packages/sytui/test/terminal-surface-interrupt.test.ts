import { describe, expect, it, vi } from "vitest";

import { createReadHandler } from "../src/app-lifecycle.ts";
import type { NodeHostReadReceipt } from "../src/host/host-node-contracts.ts";

const ctrlC: NodeHostReadReceipt = {
  error: null,
  events: [
    { type: "key", key: "c", modifiers: ["ctrl"], eventType: "press", routeGeneration: "0" },
  ],
  outcome: "events",
};

describe("Ctrl+C with a pane that takes it", () => {
  it.each([
    { captured: true, closes: 0 },
    { captured: false, closes: 1 },
  ])("ends the app $closes times when captured is $captured", ({ captured, closes }) => {
    const close = vi.fn<() => void>();
    const read = createReadHandler(undefined, undefined, close, () => captured);
    expect(read).toBeInstanceOf(Function);
    read?.(ctrlC);
    expect(close).toHaveBeenCalledTimes(closes);
  });
});
