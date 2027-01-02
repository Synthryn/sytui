import { createElement, useEffect, useState } from "react";
import { describe, expect, it } from "vitest";
import { type SytuiRenderFeedbackLoop } from "../src/index.ts";
import { registerLoadedNativeSession } from "../src/host/native.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { FramedFakeNativeSession } from "./native-facade-fake-session.ts";
import { createHostedApp } from "../src/react-app.ts";

/** A React tree whose render asks for its own next frame until `stopAfter` frames have rendered. */
function loopingTree(stopAfter: number) {
  let frames = 0;
  const Loop = () => {
    const [count, setCount] = useState(0);
    frames += 1;
    useEffect(() => {
      // The update lands from a microtask after the commit, as an app subscriber's does.
      if (count < stopAfter) queueMicrotask(() => setCount(count + 1));
    });
    return createElement("text", null, `frame ${count}`);
  };
  return { element: createElement(Loop), frames: () => frames };
}

async function runLoop(
  stopAfter: number,
  onRenderFeedbackLoop?: (loop: SytuiRenderFeedbackLoop) => void,
): Promise<number> {
  const session = new FramedFakeNativeSession();
  registerLoadedNativeSession(session);
  const looping = loopingTree(stopAfter);
  const app = createHostedApp({
    ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
    element: looping.element,
    ...(onRenderFeedbackLoop === undefined ? {} : { onRenderFeedbackLoop }),
  });
  try {
    await app.start();
    // One wait ends with the frames it knew of, not with a loop that asks for another from each.
    let frames: number;
    do {
      frames = looping.frames();
      await app.whenIdle();
    } while (looping.frames() > frames);
    return frames;
  } finally {
    await app.dispose();
    session.dispose();
  }
}

describe("hosted app onRenderFeedbackLoop", () => {
  it("reports a render that keeps invalidating its own source", async () => {
    const loops: SytuiRenderFeedbackLoop[] = [];
    const frames = await runLoop(150, (loop) => loops.push(loop));
    expect(frames).toBeGreaterThan(64);
    expect(loops).toHaveLength(1);
    expect(loops[0]?.consecutiveFrames).toBe(64);
  });

  it("stays silent for a bounded render sequence below the threshold", async () => {
    const loops: SytuiRenderFeedbackLoop[] = [];
    await runLoop(20, (loop) => loops.push(loop));
    expect(loops).toEqual([]);
  });
});
