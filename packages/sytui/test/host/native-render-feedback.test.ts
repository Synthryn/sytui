import { describe, expect, it } from "vitest";
import { createNativeOrchestrator, type NativeRenderFeedbackLoop } from "../../src/host/index.ts";
import { FakeSource, fakeSession } from "./native-orchestrator-fixtures.ts";

async function macrotask(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function fixture(options: { readonly invalidateWhileRendering: (frame: number) => boolean }) {
  const source = new FakeSource();
  const { session } = fakeSession({ appliedCommits: true });
  const loops: NativeRenderFeedbackLoop[] = [];
  let revision = 0n;
  let frames = 0;
  const orchestrator = createNativeOrchestrator({
    source,
    session,
    reconciler: {
      reconcile: () => {
        frames += 1;
        if (options.invalidateWhileRendering(frames)) {
          // The source notifies from a microtask after the render, as the app source does.
          queueMicrotask(() => source.emit(++revision));
        }
        return Uint8Array.of(1);
      },
      dispose: () => undefined,
    },
    onRenderFeedbackLoop: (loop) => loops.push(loop),
  });
  return {
    orchestrator,
    loops,
    frames: () => frames,
    emit: () => source.emit(++revision),
    /** One wait ends with the frames it knew of, not with a loop that asks for another from each. */
    untilLoopEnds: async () => {
      await orchestrator.flush();
      while (orchestrator.pending) await orchestrator.whenIdle();
    },
  };
}

describe("native render feedback loop diagnostic", () => {
  it("reports a render that keeps invalidating its own source, once per streak", async () => {
    // The loop is bounded so the synchronous fake session cannot spin the microtask queue forever.
    const app = fixture({ invalidateWhileRendering: (frame) => frame < 150 });
    await app.untilLoopEnds();
    expect(app.frames()).toBe(150);
    expect(app.loops).toHaveLength(1);
    expect(app.loops[0]?.consecutiveFrames).toBe(64);
    await app.orchestrator.disposeAsync();
  });

  it("does not report a stream whose changes arrive between renders", async () => {
    const app = fixture({ invalidateWhileRendering: () => false });
    for (let tick = 0; tick < 200; tick += 1) {
      app.emit();
      await macrotask();
    }
    await app.orchestrator.whenIdle();
    expect(app.frames()).toBeGreaterThanOrEqual(200);
    expect(app.loops).toEqual([]);
    await app.orchestrator.disposeAsync();
  });

  it("does not report a loop shorter than the threshold", async () => {
    const app = fixture({ invalidateWhileRendering: (frame) => frame < 40 });
    await app.untilLoopEnds();
    expect(app.frames()).toBe(40);
    expect(app.loops).toEqual([]);
    await app.orchestrator.disposeAsync();
  });
});
