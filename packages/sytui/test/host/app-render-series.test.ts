import { describe, expect, it, vi } from "vitest";

import { createTerminalApp } from "../../src/host/index.ts";
import { fixture, resource } from "./app-fixture.ts";
import { frame } from "./frame-fixture.ts";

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

describe("terminal app render request series", () => {
  it("settles a request while the render keeps invalidating itself", async () => {
    const { app, renders } = selfInvalidatingApp(Number.POSITIVE_INFINITY);
    await app.start();
    let settled = false;
    const request = app.requestRender().then((output) => {
      settled = true;
      return output;
    });
    await vi.waitFor(() => expect(settled).toBe(true), { timeout: 2000 });
    await request;
    // The invalidation did not end the event loop's turns: a timer still fires between frames.
    const before = renders();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(renders()).toBeGreaterThan(before);
    await app.close();
  });

  it("still renders every invalidation a settled series left behind", async () => {
    const invalidations = 40;
    const { app, renders } = selfInvalidatingApp(invalidations);
    await app.start();
    await app.requestRender();
    // One frame per invalidation plus the last render: none are dropped by yielding.
    await vi.waitFor(() => expect(app.snapshot.frameId).toBe(String(invalidations + 2)), {
      timeout: 2000,
    });
    expect(renders()).toBe(invalidations + 2);
    await app.close();
  });
});
