import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import { type InteractionError } from "../src/core/interaction-shared.ts";
import { InputInteractionHost } from "../src/host/index.ts";
import { trackFrame } from "../src/host/resize-hold.ts";
import { describe, expect, it, vi } from "vitest";

import { admitNativeMessages } from "../src/host/native-messages.ts";
import { createNativeFacadeResizeHandler } from "../src/native-facade-resize.ts";
import { FakeNativeSession } from "./native-facade-fake-session.ts";

function outputRecovering(): never {
  throw new Error("SYTUI_NAPI_OUTPUT_RECOVERING: native terminal output is desynchronized");
}

function queueFull(): never {
  throw new Error(
    "SYTUI_NAPI_INVALID_STATE: native pending work queue is full (4194419 > 4194304)",
  );
}

describe("native facade physical resize", () => {
  it("waits for the frame in progress and gives native only the newest size", async () => {
    const session = new FakeNativeSession();
    const native = vi.spyOn(session, "resize");
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 24 },
      disposed: () => false,
      disposing: () => false,
      interaction,
      notifySourceCommit: () => undefined,
      repaint: () => undefined,
      routeGeneration: "1",
      viewport: { columns: 80, rows: 24 },
      session: () => session,
      setCommittedViewportEpoch: () => undefined,
      setViewportEpoch: () => undefined,
      viewportEpoch: () => 0n,
    });
    const frame = Promise.withResolvers<void>();
    void trackFrame(interaction, frame.promise);

    const resizes = [resize(90, 30), resize(100, 40)];
    await new Promise((resolve) => setImmediate(resolve));
    expect(native).not.toHaveBeenCalled();

    frame.resolve();
    await Promise.all(resizes);
    expect(native.mock.calls).toEqual([[100, 40]]);
  });

  it("forwards a physical resize when the mapped footer viewport is unchanged", async () => {
    const session = new FakeNativeSession();
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 12 },
      disposed: () => false,
      disposing: () => false,
      interaction: undefined,
      notifySourceCommit: () => undefined,
      repaint: () => undefined,
      routeGeneration: "1",
      viewport: { columns: 80, rows: 12 },
      renderDimensions: () => ({ columns: 80, rows: 12 }),
      session: () => session,
      setCommittedViewportEpoch: () => undefined,
      setViewportEpoch: () => undefined,
      viewportEpoch: () => 0n,
    });

    await resize(80, 24);
    await resize(80, 12);

    expect(session.resizes).toEqual([
      [80, 24],
      [80, 12],
    ]);
  });

  it("commits a footer again in a taller terminal, and repaints when the size is the one it had", async () => {
    const repaint = vi.fn<() => void>();
    const commit = vi.fn<(source: string) => void>();
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 12 },
      disposed: () => false,
      disposing: () => false,
      interaction: undefined,
      notifySourceCommit: commit,
      repaint,
      routeGeneration: "1",
      viewport: { columns: 80, rows: 12 },
      renderDimensions: () => ({ columns: 80, rows: 12 }),
      session: () => new FakeNativeSession(),
      setCommittedViewportEpoch: () => undefined,
      setViewportEpoch: () => undefined,
      viewportEpoch: () => 0n,
    });

    await resize(80, 24);
    expect(commit.mock.calls).toEqual([["physical-resize"]]);
    expect(repaint).not.toHaveBeenCalled();
    await resize(80, 24);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(repaint).toHaveBeenCalledTimes(1);
  });

  it("uses ordered async dispatch for physical resizes and propagates failures", async () => {
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    const dispatch = vi.spyOn(interaction, "dispatch");
    const dispatchAsync = vi.spyOn(interaction, "dispatchAsync");
    const session = new FakeNativeSession();
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 24 },
      disposed: () => false,
      disposing: () => false,
      interaction,
      notifySourceCommit: () => undefined,
      repaint: () => undefined,
      routeGeneration: "1",
      viewport: { columns: 80, rows: 24 },
      session: () => session,
      setCommittedViewportEpoch: () => undefined,
      setViewportEpoch: () => undefined,
      viewportEpoch: () => 0n,
    });

    const result = await resize(81, 24);

    expect(dispatch).not.toHaveBeenCalled();
    expect(dispatchAsync).toHaveBeenCalledWith({
      type: "resize",
      columns: 81,
      rows: 24,
      routeGeneration: "1",
    });
    expect(result).toMatchObject({
      events: [{ type: "resize", columns: 81, rows: 24, routeGeneration: "1" }],
      receipts: [{ route: "resize" }],
    });
    expect(interaction.snapshot.viewport).toEqual({ columns: 81, rows: 24 });

    const dispatchError = {
      code: "interaction-event-failed",
      operation: "interaction.input.command",
      expected: ["a successful asynchronous callback"],
      received: ["a failed asynchronous callback"],
      remedy: "retry the asynchronous interaction",
      severity: "error",
      redacted: true,
    } as const satisfies InteractionError;
    dispatchAsync.mockResolvedValueOnce({ ok: false, error: dispatchError });
    await expect(resize(82, 24)).rejects.toThrow(dispatchError.remedy);
  });

  it("offers a resize again that a full queue and a damaged screen refuse", async () => {
    admitNativeMessages(
      {
        queueFull: "native pending work queue is full",
        residentLimit: "native resident limit",
        incompleteDisposal: "native disposal incomplete",
      },
      "test",
    );
    const session = new FakeNativeSession();
    vi.spyOn(session, "resize")
      .mockImplementationOnce(queueFull)
      .mockImplementationOnce(outputRecovering)
      .mockImplementationOnce(queueFull);
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 12 },
      disposed: () => false,
      disposing: () => false,
      interaction: undefined,
      notifySourceCommit: () => undefined,
      repaint: () => undefined,
      routeGeneration: "1",
      viewport: { columns: 80, rows: 12 },
      renderDimensions: () => ({ columns: 80, rows: 12 }),
      session: () => session,
      setCommittedViewportEpoch: () => undefined,
      setViewportEpoch: () => undefined,
      viewportEpoch: () => 0n,
    });

    await resize(80, 24);

    expect(session.resizes).toEqual([[80, 24]]);
  });

  it("drops a resize that still waits for room when the app ends", async () => {
    const session = new FakeNativeSession();
    let ended = false;
    vi.spyOn(session, "resize").mockImplementation(() => {
      ended = true;
      queueFull();
    });
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 24 },
      disposed: () => ended,
      disposing: () => ended,
      interaction: undefined,
      notifySourceCommit: () => undefined,
      repaint: () => undefined,
      routeGeneration: "1",
      viewport: { columns: 80, rows: 24 },
      session: () => session,
      setCommittedViewportEpoch: () => undefined,
      setViewportEpoch: () => undefined,
      viewportEpoch: () => 0n,
    });

    await expect(resize(90, 30)).resolves.toBeUndefined();
  });

  it("never lets a refused older resize reach native after a newer one", async () => {
    admitNativeMessages(
      {
        queueFull: "native pending work queue is full",
        residentLimit: "native resident limit",
        incompleteDisposal: "native disposal incomplete",
      },
      "test",
    );
    const session = new FakeNativeSession();
    vi.spyOn(session, "resize").mockImplementationOnce(queueFull);
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 12 },
      disposed: () => false,
      disposing: () => false,
      interaction: undefined,
      notifySourceCommit: () => undefined,
      repaint: () => undefined,
      routeGeneration: "1",
      viewport: { columns: 80, rows: 12 },
      session: () => session,
      setCommittedViewportEpoch: () => undefined,
      setViewportEpoch: () => undefined,
      viewportEpoch: () => 0n,
    });

    await Promise.all([resize(90, 30), resize(100, 40)]);

    expect(session.resizes).toEqual([[100, 40]]);
  });

  it("repaints after a resize and back whose intermediate report was superseded", async () => {
    const session = new FakeNativeSession();
    const repaint = vi.fn<() => void>();
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 12 },
      disposed: () => false,
      disposing: () => false,
      interaction: undefined,
      notifySourceCommit: () => undefined,
      repaint,
      routeGeneration: "1",
      viewport: { columns: 80, rows: 12 },
      session: () => session,
      setCommittedViewportEpoch: () => undefined,
      setViewportEpoch: () => undefined,
      viewportEpoch: () => 0n,
    });

    await Promise.all([resize(90, 30), resize(80, 12)]);

    expect(session.resizes).toEqual([[80, 12]]);
    expect(repaint).toHaveBeenCalledOnce();
  });
});
