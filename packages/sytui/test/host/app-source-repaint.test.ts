import { describe, expect, it, vi } from "vitest";

import { createTerminalAppFacade, type TerminalFrameSource } from "../../src/host/index.ts";
import { frame } from "./frame-fixture.ts";
import {
  awaitWithTimeout,
  failRefreshRender,
  fixture,
  resource,
  signalSecondWrite,
} from "./app-fixture.ts";

describe("terminal app source repaint and routed input", () => {
  it("presents one frame for the renders handlers request while a read routes native input", async () => {
    let routing = false;
    const routeRenders = async (): Promise<void> => {
      routing = true;
      await state.app.requestRender();
      await Promise.resolve();
      await state.app.requestRender();
      routing = false;
    };
    const state = fixture({
      reads: [{ outcome: "input", input: "\r" }, { outcome: "eof" }],
      readDelay: async (readNumber) => {
        await [routeRenders][readNumber - 1]?.();
      },
    });
    Object.defineProperty(state.host, "nativeInputRouting", {
      get: () => routing,
    });
    await state.app.start();
    expect(state.frames).toEqual(["initial:0:none"]);

    await state.app.step();

    expect(state.frames).toHaveLength(2);
    expect(state.frames[1]).toMatch(/^input:/u);
    await state.app.close();
  });

  it("repaints a source while the next input read is pending", async () => {
    const readStarted = Promise.withResolvers<void>();
    const readGate = Promise.withResolvers<void>();
    let repaintStarted = false;
    const markRepaintStarted = (): void => {
      repaintStarted = true;
    };
    const fixtureState = fixture({
      onWriteStart: (writeNumber) => signalSecondWrite(writeNumber, markRepaintStarted),
      readDelay: () => {
        readStarted.resolve();
        return readGate.promise;
      },
    });
    const listeners = new Set<() => void>();
    let value = "before";
    let renderCount = 0;
    const reasons: string[] = [];
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root, context) => {
        reasons.push(context.reason);
        renderCount += 1;
        return frame(String(renderCount), root.slice(0, 4).padEnd(4));
      },
    });

    await app.start();
    const write = vi.spyOn(fixtureState.host, "write");
    let stepSettled = false;
    const step = app.app.step().finally(() => {
      stepSettled = true;
    });
    await readStarted.promise;

    value = "after";
    for (const listener of listeners) listener();
    const idle = app.whenIdle();
    for (let index = 0; index < 32; index += 1) await Promise.resolve();

    expect(stepSettled).toBe(false);
    expect(repaintStarted).toBe(true);
    expect(app.snapshot).toMatchObject({ framesWritten: 2, frameId: "2" });
    expect(reasons).toEqual(["initial", "refresh"]);
    expect(write).toHaveBeenCalledTimes(1);

    readGate.resolve();
    await expect(step).resolves.toMatchObject({ outcome: "events" });
    await idle;
    expect(reasons).toEqual(["initial", "refresh", "input"]);
    await app.close();
  });

  it("rejects a run when a source repaint fails during a pending read", async () => {
    const readStarted = Promise.withResolvers<void>();
    const readGate = Promise.withResolvers<void>();
    const fixtureState = fixture({
      readDelay: () => {
        readStarted.resolve();
        return readGate.promise;
      },
    });
    const listeners = new Set<() => void>();
    let value = "before";
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: failRefreshRender,
    });

    await app.start();
    const run = app.run();
    await readStarted.promise;

    value = "after";
    for (const listener of listeners) listener();
    await expect(app.whenIdle()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(listeners).toHaveLength(0);

    const runFailure = await awaitWithTimeout(
      run.then(
        () => null,
        (cause: unknown) => cause,
      ),
      readGate.resolve,
    );
    expect(runFailure).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(app.lastError).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(fixtureState.host.snapshot.state).toBe("closed");
    expect(fixtureState.host.snapshot.session.state).toBe("closed");
    expect(fixtureState.host.snapshot.session.mode.leases).toHaveLength(0);

    readGate.resolve();
  });

  it("keeps a source repaint failure when the pending read exits normally", async () => {
    const readStarted = Promise.withResolvers<void>();
    const readGate = Promise.withResolvers<void>();
    const fixtureState = fixture({
      reads: [{ outcome: "eof" }],
      readDelay: () => {
        readStarted.resolve();
        return readGate.promise;
      },
    });
    const listeners = new Set<() => void>();
    let value = "before";
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: failRefreshRender,
    });

    await app.start();
    const run = app.run();
    await readStarted.promise;

    value = "after";
    for (const listener of listeners) listener();
    await expect(app.whenIdle()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });

    readGate.resolve();
    await expect(run).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(fixtureState.host.snapshot.state).toBe("closed");
  });
});
