import { describe, expect, it } from "vitest";

import { frameRest, runRenderSeries } from "../../src/host/app-render-series.ts";
import { createTerminalApp } from "../../src/host/index.ts";
import { fixture, resource } from "./app-fixture.ts";
import { frame } from "./frame-fixture.ts";
import { eventually } from "../support/eventually.ts";

function selfInvalidatingApp(invalidations: number) {
  const fixtureState = fixture();
  let renderCount = 0;
  let activeRenders = 0;
  let app: ReturnType<typeof createTerminalApp> | undefined;
  app = createTerminalApp({
    host: fixtureState.host,
    interaction: fixtureState.interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    render: () => {
      renderCount += 1;
      // The render asks for its next frame, the way a streaming source does.
      if (app?.snapshot.state === "active") {
        activeRenders += 1;
        if (activeRenders <= invalidations) {
          app.requestRender({ settleDuringInput: "acknowledge" }).catch(() => undefined);
        }
      }
      return frame(String(renderCount), String(renderCount).padEnd(4));
    },
  });
  return { app, renders: () => renderCount };
}

/** A stream that asks for `reruns` more frames; `rested` runs in every rest. */
function stream(reruns: number, rested: (series: { owed: number }) => void = () => undefined) {
  const state = { owed: reruns };
  const log: string[] = [];
  const series = {
    render: () => Promise.resolve(void log.push("frame")),
    owesRerun: () => state.owed > 0,
    takeRerun: () => {
      const owed = state.owed > 0;
      state.owed = Math.max(0, state.owed - 1);
      return owed;
    },
    retire: () => false,
    resume: () => undefined,
  };
  const rest = (): Promise<void> => {
    log.push("rest");
    rested(state);
    return Promise.resolve();
  };
  return runRenderSeries(series, rest).then(() => log);
}

describe("frames of a stream", () => {
  it("follow the first at once and rest from then on", async () => {
    expect(await stream(1)).toEqual(["frame", "frame"]);
    expect(await stream(3)).toEqual(["frame", "frame", "rest", "frame", "rest", "frame"]);
  });

  it("are not drawn again when an input frame showed them during the rest", async () => {
    const log = await stream(2, (state) => {
      state.owed = 0;
    });
    expect(log).toEqual(["frame", "frame", "rest"]);
  });

  it("rest as long as the last one took, within bounds", () => {
    expect([1, 40, 900].map(frameRest)).toEqual([16, 40, 100]);
  });
});

describe("terminal app render request series", () => {
  it("settles a request while the render keeps invalidating itself", async () => {
    const { app, renders } = selfInvalidatingApp(Number.POSITIVE_INFINITY);
    await app.start();
    let settled = false;
    const request = app.requestRender().then((output) => {
      settled = true;
      return output;
    });
    await eventually(() => expect(settled).toBe(true));
    await request;
    // The invalidation did not end the event loop's turns: a timer still fires between frames.
    const before = renders();
    await eventually(() => expect(renders()).toBeGreaterThan(before));
    await app.close();
  });

  it("still renders every invalidation a settled series left behind", async () => {
    const invalidations = 40;
    const { app, renders } = selfInvalidatingApp(invalidations);
    await app.start();
    await app.requestRender();
    // One frame per invalidation plus the last render: none are dropped by yielding.
    await eventually(() => expect(app.snapshot.frameId).toBe(String(invalidations + 2)));
    expect(renders()).toBe(invalidations + 2);
    await app.close();
  });
});
