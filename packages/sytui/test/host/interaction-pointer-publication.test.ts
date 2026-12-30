import { joinInteractionWork } from "../../src/host/interaction-handlers.ts";
import { CapabilityLedger } from "../../src/host/capability.ts";
import { normalizeTerminalResourceProfile } from "../../src/host/resource-profile.ts";
import {
  executeTerminalRender,
  type TerminalRenderExecutionOptions,
} from "../../src/host/app-render-publication.ts";
import {
  getPreparingRenderPublication,
  observeAcceptedRenderPublication,
  subscribeAcceptedRenderPublication,
  quarantineAcceptedRenderPublication,
  type RenderPublicationAttempt,
} from "../../src/host/render-publication-private.ts";
import { frame } from "./frame-fixture.ts";

import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { EventDispatcher, type InteractionTarget } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester, type HitRegion } from "../../src/core/interaction-pointer.ts";
import { getRenderPublicationControl } from "../../src/host/render-publication-control.ts";
import {
  InputInteractionHost,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionCommandHandler,
} from "../../src/host/interaction-host.ts";
import type { InputMouseEvent } from "../../src/host/input-types.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

const target = (nodeId: bigint, overrides: Partial<InteractionTarget> = {}): InteractionTarget => ({
  nodeId,
  parentId: null,
  layer: "content",
  visible: true,
  pointerEvents: "auto",
  focusable: true,
  disabled: false,
  ...overrides,
});

const region = (targetId: bigint, overrides: Partial<HitRegion> = {}): HitRegion => ({
  targetId,
  ownerId: targetId,
  rect: { column: 0, row: 0, width: 4, height: 2 },
  layer: "content",
  paintOrder: 0,
  visible: true,
  pointerEvents: "auto",
  ...overrides,
});

function artifacts(
  targets: readonly InteractionTarget[] = [target(1n)],
  hitRegions: readonly HitRegion[] = [region(1n)],
  focusScopes: InputInteractionArtifactSnapshot["focusScopes"] = [{ id: "root", nodeIds: [1n] }],
  bindings: InputInteractionArtifactSnapshot["bindings"] = [
    {
      id: "drag",
      title: "drag",
      source: "focused-component",
      targetId: 1n,
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    },
  ],
): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return {
    accessibility: accessibility.value,
    bindings,
    focusOrder: targets
      .filter((candidate) => candidate.nodeId === 1n)
      .map((candidate) => candidate.nodeId),
    focusScopes,
    hitRegions,
    parents: targets.map((candidate) => ({
      childId: candidate.nodeId,
      parentId: candidate.parentId,
    })),
    sceneRevision: "1",
    sessionGeneration: "1",
    targets,
  };
}

function mouse(action: InputMouseEvent["action"]): InputMouseEvent {
  return {
    type: "mouse",
    action,
    button: action === "release" ? "none" : "primary",
    column: 1,
    row: 1,
    delta: 0,
    modifiers: [],
    routeGeneration: "0",
  };
}

function fixture(calls: Parameters<InputInteractionCommandHandler>[0][]): InputInteractionHost {
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onCommand: (invocation) => {
      calls.push(invocation);
    },
  });
  expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
  return host;
}

function startCapturedDrag(host: InputInteractionHost): void {
  expect(host.dispatch(mouse("press"))).toMatchObject({ ok: true, value: { targetId: 1n } });
  expect(host.capturePointer(1n)).toEqual({ ok: true, value: true });
}

function preparedArtifact(
  result: ReturnType<InputInteractionHost["prepareArtifacts"]>,
): InputInteractionArtifactPreparation {
  if (!result.ok) throw new Error(result.error.received[0] ?? result.error.code);
  return result.value;
}

function heldDragCancellation(
  entered: () => void,
  release: Promise<void>,
  phases: string[],
): NonNullable<ConstructorParameters<typeof InputInteractionHost>[0]["onCommandAsync"]> {
  return async (invocation) => {
    const phase = invocation.pointer?.phase ?? "none";
    phases.push(phase);
    if (phase === "cancel") {
      entered();
      await release;
    }
  };
}

function publicationFixture(
  render?: TerminalRenderExecutionOptions["render"],
  onCommandAsync?: NonNullable<
    ConstructorParameters<typeof InputInteractionHost>[0]["onCommandAsync"]
  >,
) {
  const host = new InputInteractionHost(
    omitUndefined({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onCommandAsync,
    }),
  );
  const written: string[] = [],
    recorded: string[] = [],
    cleanup: unknown[] = [];
  const signal = new AbortController();
  let transaction = 0;
  const write: TerminalRenderExecutionOptions["writeFrame"] = (value) => {
    written.push(value.targetFrameId);
    return Promise.resolve({
      probeError: null,
      probeReadiness: "not-requested",
      session: {
        transactionId: value.transactionId,
        targetFrameId: value.targetFrameId,
        outcome: "completed",
        acceptedByteOffset: 0,
        baselineFrameId: null,
        recoveryState: "none",
        state: "active",
        writer: {
          transactionId: value.transactionId,
          outcome: "completed",
          acceptedByteOffset: 0,
          writerState: "idle",
          error: null,
        },
      },
    });
  };
  const options: TerminalRenderExecutionOptions = {
    callbackOwner: {},
    assertLifecycle: () => {
      if (signal.signal.aborted) throw new Error("render closed");
    },
    cancellation: () => new Error("render closed"),
    onCommitArtifacts: () => undefined,
    onReplaceCandidate: () => undefined,
    context: () => ({
      events: [],
      interaction: host.snapshot,
      previousFrame: null,
      reason: "refresh",
    }),
    createError: (_code, _expected, received) => new Error(received),
    interaction: host,
    lifecycleGeneration: 0,
    nextTransactionId: () => String(++transaction),
    onAcceptFrame: (value, nativeFrameId) => {
      recorded.push(value?.frameId ?? nativeFrameId ?? "missing");
    },
    onFrameWritten: () => undefined,
    reason: "refresh",
    render: render ?? (() => ({ artifacts: artifacts(), frame: frame() })),
    renderCancellation: () => null,
    recordCleanupFailure: (cause) => {
      cleanup.push(cause);
    },
    resourceProfile: normalizeTerminalResourceProfile({
      profileId: "publication-test",
      revision: "0.1",
      outputBytes: 1024,
      terminalOperations: 16,
      writeBoundaries: 16,
    }),
    sessionGeneration: "1",
    signal: signal.signal,
    writeFrame: write,
    writeNativeOnly: write,
    host: {
      nativeOutputAuthorityAttached: true,
      snapshot: {
        acceptedRoute: {
          route: {
            routeId: "test",
            routeGeneration: "1",
            observedAt: "1",
            topology: [
              {
                kind: "terminal",
                name: "declared",
                version: "0.1",
                configurationHash: "a".repeat(64),
              },
            ],
          },
        },
        capabilities: new CapabilityLedger({ route: "test", routeGeneration: "1" }).snapshot,
        session: { mode: { epoch: "1" } },
      },
    },
  };
  return { host, options, written, recorded, cleanup, signal };
}

function releasePreparedLease(
  host: InputInteractionHost,
  lease: ReturnType<InputInteractionHost["acquirePublicationLease"]>,
): void {
  if (!lease.ok) throw new Error(lease.error.code);
  const released = host.releasePublicationLease(lease.value);
  if (!released.ok) throw new Error(released.error.code);
}

const LATE_RETIREMENT_FAILURE = new Error("late retirement failed");

function focusOnCancellation(
  host: () => InputInteractionHost,
): NonNullable<ConstructorParameters<typeof InputInteractionHost>[0]["onCommandAsync"]> {
  return (invocation) => {
    if (invocation.pointer?.phase === "cancel") host().focusNode(2n);
  };
}

function focusDependentReplacement(
  contexts: (bigint | null)[],
): TerminalRenderExecutionOptions["render"] {
  return (context) => {
    const id = context.interaction.focusedNodeId === 2n ? "2" : "1";
    contexts.push(context.interaction.focusedNodeId);
    const current = artifacts([target(2n)], [region(2n)], [{ id: "root", nodeIds: [2n] }], []);
    return {
      frame: frame(id),
      artifacts: {
        ...current,
        sceneRevision: id,
        accessibility: { ...current.accessibility, revision: id },
      },
    };
  };
}

function lateOutput(
  onAbort: () => void,
  failure: Error | null,
): ReturnType<TerminalRenderExecutionOptions["render"]> {
  return {
    frame: frame(),
    artifacts: artifacts(),
    onAbort: () => {
      onAbort();
      if (failure !== null) throw failure;
    },
  };
}

function acceptedAttemptAt(
  attempts: readonly RenderPublicationAttempt[],
  index: number,
): RenderPublicationAttempt {
  const attempt = attempts[index];
  if (attempt === undefined) throw new Error("missing accepted attempt");
  return attempt;
}

function preparationOrThrow(host: InputInteractionHost): RenderPublicationAttempt {
  const attempt = getPreparingRenderPublication(host);
  if (attempt === null) throw new Error("missing preparing attempt");
  return attempt;
}

describe("pointer capture publication invalidation", () => {
  it("cancels a press whose release the terminal never sent", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    expect(host.replaceArtifacts(artifacts([target(1n)], [region(1n)])).ok).toBe(true);
    startCapturedDrag(host);
    expect(host.dispatch({ ...mouse("move"), button: "none" }).ok).toBe(true);
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
  });

  it("keeps capture over unchanged background but cancels for a new occluder", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    const background = region(2n, {
      rect: { column: 0, row: 0, width: 20, height: 4 },
      paintOrder: 0,
    });
    const current = artifacts(
      [target(1n), target(2n)],
      [background, region(1n, { paintOrder: 1 })],
    );
    expect(host.replaceArtifacts(current).ok).toBe(true);
    startCapturedDrag(host);
    expect(host.dispatch({ ...mouse("move"), column: 10 }).ok).toBe(true);
    expect(host.replaceArtifacts(current)).toEqual({ ok: true, value: true });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "move"]);
    expect(
      host.replaceArtifacts({
        ...current,
        targets: [...current.targets, target(3n)],
        parents: [...current.parents, { childId: 3n, parentId: null }],
        hitRegions: [
          ...current.hitRegions,
          region(3n, {
            rect: { column: 9, row: 0, width: 2, height: 2 },
            paintOrder: 2,
          }),
        ],
      }).ok,
    ).toBe(true);
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "move", "cancel"]);
  });

  it("publishes a disabled captured target with an async handler", async () => {
    const phases: Parameters<InputInteractionCommandHandler>[0]["pointer"][] = [];
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onCommandAsync: async (invocation) => {
        await Promise.resolve();
        phases.push(invocation.pointer);
      },
    });
    expect(host.replaceArtifacts(artifacts()).ok).toBe(true);
    await expect(host.dispatchAsync(mouse("press"))).resolves.toMatchObject({ ok: true });
    expect(host.capturePointer(1n).ok).toBe(true);
    const prepared = preparedArtifact(
      host.prepareArtifacts({
        ...artifacts([target(1n, { disabled: true })]),
        focusOrder: [],
        focusScopes: [{ id: "root", nodeIds: [] }],
      }),
    );
    await expect(getRenderPublicationControl(host).cancelPointer(prepared)).resolves.toEqual({
      ok: true,
      value: true,
    });
    expect(host.commitArtifacts(prepared)).toEqual({ ok: true, value: true });
    expect(phases).toMatchObject([{ phase: "press" }, { phase: "cancel" }]);
  });

  it.each([
    [
      "full clip",
      () => ({
        hitRegions: [region(1n, { clipRect: { column: 8, row: 8, width: 1, height: 1 } })],
      }),
    ],
    ["disabled region", () => ({ hitRegions: [region(1n, { disabled: true })] })],
  ])("cancels before a %s invalidates the captured target", (_name, replacement) => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    startCapturedDrag(host);
    expect(host.replaceArtifacts(replacement())).toEqual({ ok: true, value: true });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
    expect(host.dispatch(mouse("release"))).toMatchObject({
      ok: true,
      value: { targetId: null, command: null },
    });
  });

  it("cancels before an overlay occludes the captured target", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    expect(host.replaceArtifacts(artifacts([target(1n), target(2n, { layer: "modal" })]))).toEqual({
      ok: true,
      value: true,
    });
    startCapturedDrag(host);
    expect(
      host.replaceArtifacts({
        hitRegions: [region(1n), region(2n, { layer: "modal", paintOrder: 1 })],
      }),
    ).toEqual({ ok: true, value: true });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
  });

  it.each([
    { name: "keeps a drag for an overlay at its screen column", overlay: 20, end: [] },
    { name: "cancels a drag for an overlay on its text", overlay: 0, end: ["cancel"] },
  ])("on turned text, $name", ({ overlay, end }) => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    const targets = [target(1n), target(2n, { layer: "modal" })];
    const background = region(1n, { rect: { column: 0, row: 0, width: 30, height: 2 } });
    expect(host.replaceArtifacts(artifacts(targets, [background])).ok).toBe(true);
    expect(host.dispatch({ ...mouse("press"), column: 20, textColumn: 1 }).ok).toBe(true);
    expect(host.capturePointer(1n)).toEqual({ ok: true, value: true });
    const above = region(2n, {
      layer: "modal",
      paintOrder: 1,
      rect: { column: overlay, row: 0, width: 4, height: 2 },
    });
    expect(host.replaceArtifacts({ hitRegions: [background, above] }).ok).toBe(true);
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", ...end]);
  });

  it("forgets the text column once a drag leaves turned text", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    const targets = [target(1n), target(2n, { layer: "modal" })];
    const background = region(1n, { rect: { column: 0, row: 0, width: 30, height: 2 } });
    expect(host.replaceArtifacts(artifacts(targets, [background])).ok).toBe(true);
    expect(host.dispatch({ ...mouse("press"), column: 20, textColumn: 1 }).ok).toBe(true);
    expect(host.capturePointer(1n)).toEqual({ ok: true, value: true });
    expect(host.dispatch({ ...mouse("move"), column: 10 }).ok).toBe(true);
    const above = region(2n, { layer: "modal", paintOrder: 1 });
    expect(host.replaceArtifacts({ hitRegions: [background, above] }).ok).toBe(true);
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "move"]);
  });

  it("cancels before a full unmount removes the captured target", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    startCapturedDrag(host);
    expect(host.replaceArtifacts(artifacts([], [], [{ id: "root", nodeIds: [] }], []))).toEqual({
      ok: true,
      value: true,
    });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
    expect(host.dispatch(mouse("release"))).toMatchObject({
      ok: true,
      value: { targetId: null, command: null },
    });
  });

  it("cancels an uncaptured press before unmount so a remounted target accepts the next press", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    expect(host.dispatch(mouse("press"))).toMatchObject({
      ok: true,
      value: { targetId: 1n },
    });

    expect(host.replaceArtifacts(artifacts([], [], [{ id: "root", nodeIds: [] }], []))).toEqual({
      ok: true,
      value: true,
    });
    expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
    expect(host.dispatch(mouse("press"))).toMatchObject({
      ok: true,
      value: { targetId: 1n },
    });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel", "press"]);
  });

  it("cancels before a modal publication makes the old target inert", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    startCapturedDrag(host);
    const modal = target(2n, { layer: "modal" });
    expect(
      host.replaceArtifacts(
        artifacts(
          [target(1n), modal],
          [region(1n), region(2n, { layer: "modal", paintOrder: 1 })],
          [
            { id: "root", nodeIds: [1n] },
            { id: "dialog", nodeIds: [2n], modal: true, parentId: "root" },
          ],
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
  });

  it("rejects a stale unmount without cancelling a newer captured drag", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    startCapturedDrag(host);

    const staleUnmount = preparedArtifact(
      host.prepareArtifacts(artifacts([], [], [{ id: "root", nodeIds: [] }], [])),
    );

    expect(
      host.replaceArtifacts(
        artifacts(
          [target(2n)],
          [region(2n)],
          [{ id: "root", nodeIds: [2n] }],
          [
            {
              id: "drag",
              title: "drag",
              source: "focused-component",
              targetId: 2n,
              pointerRoutes: [{ gesture: "drag", button: "primary" }],
            },
          ],
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(host.dispatch(mouse("press"))).toMatchObject({
      ok: true,
      value: { targetId: 2n },
    });
    expect(host.capturePointer(2n)).toEqual({ ok: true, value: true });

    expect(host.commitArtifacts(staleUnmount)).toMatchObject({
      ok: false,
      error: { operation: "interaction.artifacts.commit" },
    });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel", "press"]);
  });

  it.each([
    [
      "occlusion",
      artifacts(
        [target(1n), target(2n, { layer: "modal" })],
        [region(1n), region(2n, { layer: "modal", paintOrder: 1 })],
      ),
    ],
    [
      "modal scope",
      artifacts(
        [target(1n), target(2n)],
        [region(1n)],
        [
          { id: "root", nodeIds: [1n] },
          { id: "dialog", nodeIds: [2n], modal: true, parentId: "root" },
        ],
      ),
    ],
  ] as const)("cancels an uncaptured active press before %s", (_name, candidate) => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    expect(host.dispatch(mouse("press"))).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(host.replaceArtifacts(candidate)).toEqual({ ok: true, value: true });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
    expect(host.dispatch(mouse("release"))).toMatchObject({ ok: true, value: { command: null } });
  });

  it("keeps an enabled uncaptured press usable across a matching publication", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    expect(host.dispatch(mouse("press"))).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
    expect(host.dispatch(mouse("release"))).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(host.dispatch(mouse("press"))).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(calls.map((call) => call.pointer?.phase)).not.toContain("cancel");
  });

  it("awaits the old drag handler before allowing a prepared unmount", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const phases: string[] = [];
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onCommandAsync: heldDragCancellation(() => entered.resolve(), release.promise, phases),
    });
    expect(host.replaceArtifacts(artifacts()).ok).toBe(true);
    await expect(host.dispatchAsync(mouse("press"))).resolves.toMatchObject({ ok: true });
    expect(host.capturePointer(1n).ok).toBe(true);
    const old = host.artifacts;
    const prepared = preparedArtifact(
      host.prepareArtifacts(artifacts([], [], [{ id: "root", nodeIds: [] }], [])),
    );
    const cancelled = getRenderPublicationControl(host).cancelPointer(prepared);
    await entered.promise;
    expect(host.artifacts).toBe(old);
    expect(phases).toEqual(["press", "cancel"]);
    release.resolve();
    await expect(cancelled).resolves.toEqual({ ok: true, value: true });
    expect(host.artifacts).toBe(old);
    expect(host.commitArtifacts(prepared)).toEqual({ ok: true, value: true });
    expect(host.dispatch(mouse("release"))).toMatchObject({ ok: true, value: { targetId: null } });
  });
});

describe("terminal publication ownership", () => {
  it("keeps equal-looking frames distinct and delivers only after required finalization", async () => {
    const state = publicationFixture();
    const prepared: RenderPublicationAttempt[] = [],
      accepted: RenderPublicationAttempt[] = [];
    const snapshot = artifacts();
    const stop = subscribeAcceptedRenderPublication(state.host, (attempt) => {
      accepted.push(attempt);
    });
    const options = {
      ...state.options,
      render: () => ({
        frame: frame(),
        artifacts: snapshot,
        onPrepare: () => {
          prepared.push(preparationOrThrow(state.host));
        },
        onCommit: () => {
          expect(accepted).toHaveLength(prepared.length - 1);
        },
      }),
    };
    expect(() => subscribeAcceptedRenderPublication(state.host, () => undefined)).toThrow(
      /already registered/u,
    );
    const observed: RenderPublicationAttempt[] = [];
    observeAcceptedRenderPublication(state.host, (attempt) => observed.push(attempt));
    expect(() => getPreparingRenderPublication({})).toThrow(/unrecognized/u);
    await executeTerminalRender(options);
    await executeTerminalRender(options);
    expect(getPreparingRenderPublication(state.host)).toBeNull();
    expect(accepted).toEqual(prepared);
    expect(observed).toEqual(prepared);
    expect(accepted[0]?.attempt).not.toBe(accepted[1]?.attempt);
    expect(accepted.map((attempt) => attempt.hostWriteTransactionId)).toEqual(["1", "2"]);
    expect(accepted.every((attempt) => attempt.sourceArtifacts === snapshot)).toBe(true);
    stop();
    await state.host.close();
  });

  it("retires a cancellation-invalidated candidate and writes only its current replacement", async () => {
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const phases: string[] = [],
      retired: number[] = [];
    const state = publicationFixture(
      undefined,
      heldDragCancellation(() => entered.resolve(), release.promise, phases),
    );
    expect(state.host.replaceArtifacts(artifacts()).ok).toBe(true);
    await state.host.dispatchAsync(mouse("press"));
    expect(state.host.capturePointer(1n).ok).toBe(true);
    let renderNumber = 0;
    const render: TerminalRenderExecutionOptions["render"] = () => {
      const sequence = ++renderNumber;
      return {
        frame: frame(String(sequence)),
        artifacts: {
          ...artifacts([], [], [{ id: "root", nodeIds: [] }], []),
          sceneRevision: String(sequence),
          accessibility: { ...artifacts().accessibility, revision: String(sequence) },
        },
        onAbort: () => {
          retired.push(sequence);
        },
      };
    };
    const publication = executeTerminalRender({ ...state.options, render });
    await entered.promise;
    expect(state.written).toEqual([]);
    expect(state.host.artifacts?.targets).toHaveLength(1);
    release.resolve();
    await publication;
    expect(retired).toEqual([1]);
    expect(state.written).toEqual(["2"]);
    expect(state.host.artifacts?.targets).toEqual([]);
    await state.host.close();
  });

  it("retains old authority when pre-prepare validation retires a resolved candidate", async () => {
    const state = publicationFixture();
    let retired = 0;
    expect(state.host.replaceArtifacts(artifacts()).ok).toBe(true);
    const old = state.host.artifacts;
    await expect(
      executeTerminalRender({
        ...state.options,
        render: () => ({
          frame: frame("2"),
          artifacts: artifacts(),
          onAbort: () => {
            retired += 1;
          },
        }),
      }),
    ).rejects.toThrow("frame 2; artifacts 1");
    expect(retired).toBe(1);
    expect(state.written).toEqual([]);
    expect(state.host.artifacts).toBe(old);
    expect(state.host.dispatch(mouse("press"))).toMatchObject({
      ok: true,
      value: { targetId: 1n },
    });
    await state.host.close();
  });

  it("quarantines unaccepted finalization without disposing a borrowed interaction host", async () => {
    const state = publicationFixture();
    let retired = 0;
    const accepted: RenderPublicationAttempt[] = [];
    const stop = subscribeAcceptedRenderPublication(state.host, (attempt) => {
      accepted.push(attempt);
    });
    await expect(
      executeTerminalRender({
        ...state.options,
        render: () => ({
          frame: frame(),
          artifacts: artifacts(),
          onAbort: () => {
            retired += 1;
          },
          onCommit: () => {
            expect(state.host.capturePointer(1n).ok).toBe(false);
            throw new Error("required finalization failed");
          },
        }),
      }),
    ).rejects.toThrow(/required finalization/u);
    expect(retired).toBe(1);
    expect(accepted).toEqual([]);
    expect(state.recorded).toEqual(["1"]);
    expect(state.host.dispatch(mouse("press"))).toMatchObject({ ok: false });
    const independent = fixture([]);
    expect(independent.dispatch(mouse("press")).ok).toBe(true);
    stop();
    await state.host.close();
    await independent.close();
  });

  it("never aborts accepted work when notification and owned lease release fail", async () => {
    const state = publicationFixture();
    let retired = 0;
    const delivery = new Error("consumer failed"),
      release = new Error("release failed");
    const accepted: RenderPublicationAttempt[] = [];
    const stop = subscribeAcceptedRenderPublication(state.host, (attempt) => {
      accepted.push(attempt);
      throw delivery;
    });
    state.host.releasePublicationLease = () => {
      throw release;
    };
    await expect(
      executeTerminalRender({
        ...state.options,
        render: () => ({
          frame: frame(),
          artifacts: artifacts(),
          onAbort: () => {
            retired += 1;
          },
        }),
      }),
    ).rejects.toMatchObject({ errors: [delivery, release] });
    expect(accepted).toHaveLength(1);
    expect(retired).toBe(0);
    expect(state.recorded).toEqual(["1"]);
    expect(state.host.acquirePublicationLease()).toMatchObject({ ok: false });
    stop();
    await state.host.close();
  });

  it.each([
    ["successful", null, [{ status: "fulfilled", value: undefined }]],
    [
      "throwing",
      LATE_RETIREMENT_FAILURE,
      [{ status: "rejected", reason: LATE_RETIREMENT_FAILURE }],
    ],
  ] as const)(
    "retains real renderer ownership through %s late retirement after abort",
    async (_name, retirementFailure, expected) => {
      const state = publicationFixture();
      const entered = Promise.withResolvers<void>();
      const output =
        Promise.withResolvers<Awaited<ReturnType<TerminalRenderExecutionOptions["render"]>>>();
      let retired = 0;
      const response = executeTerminalRender({
        ...state.options,
        render: () => {
          entered.resolve();
          return output.promise;
        },
      });
      await entered.promise;
      state.signal.abort();
      await expect(response).rejects.toThrow(/render closed/u);
      expect(state.host.acquirePublicationLease()).toMatchObject({ ok: false });
      output.resolve(
        await lateOutput(() => {
          retired += 1;
        }, retirementFailure),
      );
      const settled = await Promise.allSettled([joinInteractionWork(state.options.callbackOwner)]);
      expect(settled).toEqual(expected);
      expect(retired).toBe(1);
      expect(state.written).toEqual([]);
      const lease = state.host.acquirePublicationLease();
      expect(lease.ok).toBe(true);
      releasePreparedLease(state.host, lease);
      await state.host.close();
    },
  );

  it("writes the replacement using focus changed by the old cancellation handler", async () => {
    let host: InputInteractionHost;
    const handler = focusOnCancellation(() => host);
    const state = publicationFixture(undefined, handler);
    host = state.host;
    expect(
      host.replaceArtifacts(
        artifacts([target(1n), target(2n)], [region(1n)], [{ id: "root", nodeIds: [1n, 2n] }]),
      ).ok,
    ).toBe(true);
    await host.dispatchAsync(mouse("press"));
    expect(host.capturePointer(1n).ok).toBe(true);
    const contexts: (bigint | null)[] = [];
    await executeTerminalRender({ ...state.options, render: focusDependentReplacement(contexts) });
    expect(contexts).toEqual([1n, 2n]);
    expect(state.written).toEqual(["2"]);
    await host.close();
  });

  it("quarantines only the exact current accepted attempt without waiting on its caller", async () => {
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const accepted: RenderPublicationAttempt[] = [];
    let host: InputInteractionHost,
      poisoned = false,
      aborted = 0;
    const state = publicationFixture(undefined, () => {
      poisoned = quarantineAcceptedRenderPublication(host, acceptedAttemptAt(accepted, 1));
      entered.resolve();
      return release.promise;
    });
    host = state.host;
    const stop = subscribeAcceptedRenderPublication(host, (attempt) => {
      accepted.push(attempt);
    });
    const options = {
      ...state.options,
      render: () => ({
        frame: frame(),
        artifacts: artifacts(),
        onAbort: () => {
          aborted += 1;
        },
      }),
    };
    await executeTerminalRender(options);
    await executeTerminalRender(options);
    expect(() => quarantineAcceptedRenderPublication({}, acceptedAttemptAt(accepted, 1))).toThrow(
      /unrecognized/u,
    );
    expect(quarantineAcceptedRenderPublication(host, acceptedAttemptAt(accepted, 0))).toBe(false);
    expect(quarantineAcceptedRenderPublication(host, { ...acceptedAttemptAt(accepted, 1) })).toBe(
      false,
    );
    expect(
      host.dispatch({
        type: "control",
        kind: "c0",
        command: "diagnostic",
        recognized: false,
        routeGeneration: "0",
      }).ok,
    ).toBe(true);
    const response = host.dispatchAsync(mouse("press"));
    await entered.promise;
    expect(poisoned).toBe(true);
    expect(host.capturePointer(1n).ok).toBe(false);
    expect(quarantineAcceptedRenderPublication(host, acceptedAttemptAt(accepted, 1))).toBe(true);
    await expect(response).resolves.toMatchObject({ ok: false });
    release.resolve();
    await host.close();
    expect(aborted).toBe(0);
    stop();
  });
});
