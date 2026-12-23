import { describe, expect, it } from "vitest";

import { createTerminalAppFacade } from "../../src/host/index.ts";
import { fixture, resource } from "./app-fixture.ts";
import { frame } from "./frame-fixture.ts";
import { eventually } from "../support/eventually.ts";

function consumeDelay(queue: Promise<void>[]): Promise<void> {
  return queue.shift() ?? Promise.resolve();
}

describe("SyTUI terminal app facade EOF", () => {
  it("ends the run at EOF without a lastError while a source refresh is still being written", async () => {
    const eofGate = Promise.withResolvers<void>();
    const refreshWriteGate = Promise.withResolvers<void>();
    const writeDelays = [Promise.resolve(), refreshWriteGate.promise];
    const listeners = new Set<() => void>();
    let value = "init";
    let frames = 0;
    const state = fixture({
      reads: [{ outcome: "eof" }],
      readDelay: () => eofGate.promise,
      writeDelay: () => consumeDelay(writeDelays),
    });
    const facade = createTerminalAppFacade({
      host: state.host,
      interaction: state.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source: {
        getSnapshot: () => value,
        render: (snapshot) => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      renderRoot: (root) => frame(String((frames += 1)), root),
    });

    const run = facade.run();
    await eventually(() => expect(facade.snapshot.state).toBe("active"));
    value = "changed";
    for (const listener of listeners) listener();
    // The refresh's frame write is now held open.
    await eventually(() => expect(writeDelays).toHaveLength(0));
    eofGate.resolve();
    await eventually(() => expect(facade.snapshot.state).toBe("closing"));
    refreshWriteGate.resolve();

    await expect(run).resolves.toMatchObject({ outcome: "eof" });
    expect(facade.lastError).toBeNull();
  });
});
