import { describe, expect, it } from "vitest";
import { TextInputController } from "../src/controllers/index.ts";
import { Text } from "../src/jsx/index.ts";

import { createApplicationRenderRoot } from "../src/render-root.ts";
import type { SytuiRenderContext } from "../src/facade-types.ts";

const context: SytuiRenderContext = {
  events: [],
  interaction: {
    focusedNodeId: null,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  },
  previousFrame: null,
  reason: "refresh",
};

describe("application render root", () => {
  it("retires the resolved inner output if binding validation fails before returning", () => {
    const cleanup = new Error("retirement failed");
    let retired = 0;
    const renderRoot = createApplicationRenderRoot(
      () => ({
        nativeOnly: true,
        nativeFrameId: "1",
        onAbort: () => {
          retired += 1;
          throw cleanup;
        },
      }),
      // A bound input needs a complete artifact snapshot, which this output lacks.
      [{ nodeId: 1n, controller: new TextInputController() }],
      () => null,
      () => null,
      () => undefined,
    );
    expect(() => renderRoot(Text({ text: "tree" }), context)).toThrow(AggregateError);
    expect(retired).toBe(1);
  });
});
