import { describe, expect, it } from "vitest";
import { createTerminalApp, type TerminalApp } from "../../src/host/app.ts";
import { fixture, resource } from "./app-fixture.ts";
import { frame } from "./frame-fixture.ts";

async function rendererClose(wait: boolean): Promise<unknown> {
  const setup = fixture();
  let app: TerminalApp | undefined;
  let waitFailure: unknown;
  let requested = false;
  app = createTerminalApp({
    host: setup.host,
    interaction: setup.interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    render: async (context) => {
      if (context.reason === "refresh") {
        requested = true;
        const closing = app?.close();
        if (closing === undefined) throw new Error("app missing");
        if (wait) {
          try {
            await closing;
          } catch (cause: unknown) {
            waitFailure = cause;
          }
        }
      }
      return frame("1", "test");
    },
  });
  await app.start();
  await Promise.allSettled([app.requestRender()]);
  await expect(app.close()).resolves.toMatchObject({ outcome: "closed" });
  expect(requested).toBe(true);
  expect(setup.closeCalls).toHaveLength(1);
  return waitFailure;
}

describe("renderer close ownership", () => {
  it("rejects awaiting renderer-owned teardown", async () => {
    expect(await rendererClose(true)).toHaveProperty("code", "SYTUI_REENTRANT_QUEUE_WAIT");
  });
  it("accepts fire-and-forget renderer teardown", async () => {
    expect(await rendererClose(false)).toBeUndefined();
  });
});

describe("a close between the request for a step and its turn", () => {
  it("ends the run as every requested close does", async () => {
    const { app, closeCalls } = fixture({ reads: [] });
    await app.start();
    const step = app.step.bind(app);
    app.step = () => {
      const asked = step();
      void app.close();
      return asked;
    };
    await expect(app.run()).resolves.toMatchObject({ outcome: "closed", error: null });
    expect(closeCalls).toHaveLength(1);
  });
});
