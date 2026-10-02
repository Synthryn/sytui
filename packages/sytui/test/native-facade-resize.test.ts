import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type InteractionError,
} from "@sytui/core";
import { InputInteractionHost } from "@sytui/host-node";
import { describe, expect, it, vi } from "vitest";

import { createNativeFacadeResizeHandler } from "../src/native-facade-resize.ts";
import { FakeNativeSession } from "./native-facade-fixtures.ts";

describe("native facade physical resize", () => {
  it("forwards a physical resize when the mapped footer viewport is unchanged", async () => {
    const session = new FakeNativeSession();
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 12 },
      disposed: () => false,
      disposing: () => false,
      interaction: undefined,
      notifySourceCommit: () => undefined,
      rootCommitSource: undefined,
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
      rootCommitSource: undefined,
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
});
