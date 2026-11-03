import { describe, expect, it } from "vitest";
import { Text } from "@sytui/ui";
import { createApp, createAppSource, type NativeRenderFeedbackLoop } from "../src/index.ts";
import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";
import { FramedFakeNativeSession } from "./native-facade-fixtures.ts";

/** A source whose render invalidates itself until `stopAfter` frames have rendered. */
function loopingSource(stopAfter: number) {
  let frames = 0;
  const source = createAppSource({
    initialState: 0,
    render: (state) => {
      frames += 1;
      // The invalidation lands from a microtask after the render, as an app subscriber's does.
      if (frames < stopAfter) queueMicrotask(() => source.invalidate());
      return Text({ text: `frame ${state}` });
    },
  });
  return { source, frames: () => frames };
}

async function runLoop(
  stopAfter: number,
  onRenderFeedbackLoop?: (loop: NativeRenderFeedbackLoop) => void,
): Promise<number> {
  const session = new FramedFakeNativeSession();
  registerLoadedNativeSession(session);
  const looping = loopingSource(stopAfter);
  const app = createApp({
    ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
    source: looping.source,
    ...(onRenderFeedbackLoop === undefined ? {} : { onRenderFeedbackLoop }),
  });
  try {
    await app.start();
    await app.whenIdle();
    return looping.frames();
  } finally {
    await app.dispose();
    session.dispose();
  }
}

describe("createApp onRenderFeedbackLoop", () => {
  it("reports a render that keeps invalidating its own source", async () => {
    const loops: NativeRenderFeedbackLoop[] = [];
    const frames = await runLoop(150, (loop) => loops.push(loop));
    expect(frames).toBe(150);
    expect(loops).toHaveLength(1);
    expect(loops[0]?.consecutiveFrames).toBe(64);
  });

  it("stays silent for a bounded render sequence below the threshold", async () => {
    const loops: NativeRenderFeedbackLoop[] = [];
    await runLoop(20, (loop) => loops.push(loop));
    expect(loops).toEqual([]);
  });
});
