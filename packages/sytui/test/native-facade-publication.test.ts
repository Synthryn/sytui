import { describe, expect, it, vi } from "vitest";
import {
  createTerminalApp,
  InputInteractionHost,
  type NativeAppliedCommit,
  type NodeHostWriteReceipt,
  NativeOrchestrator,
} from "../src/host/index.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../src/core/accessibility.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import { createNativeFacadeBridge, trackNativeRoot } from "../src/native-facade.ts";
import {
  createNativeOutputHost,
  nativeInteractionArtifacts,
  nativeOutputReceipt,
  renderContext,
  directSource,
  fakeDirectOutput,
} from "./native-facade-fixtures.ts";
import { FakeNativeSession, element } from "./native-facade-fake-session.ts";
import { frame } from "./host/frame-fixture.ts";

function realConsumer(
  onApplied?: (commit: NativeAppliedCommit) => void,
  onOutput?: (bytes: Uint8Array) => NodeHostWriteReceipt | Promise<NodeHostWriteReceipt>,
  foreignRoots?: ReturnType<typeof trackNativeRoot>,
) {
  const host = createNativeOutputHost();
  const interaction = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
  expect(
    interaction.dispatch({ type: "resize", columns: 80, rows: 24, routeGeneration: "1" }).ok,
  ).toBe(true);
  const listener = { current: null as (() => void) | null };
  const { source } = directSource(listener);
  const session = new FakeNativeSession();
  const applied: NativeAppliedCommit[] = [];
  const abortedCorrelations: string[] = [];
  let frameNumber = 0;
  const tracked = trackNativeRoot(() => {
    const id = String(++frameNumber);
    return fakeDirectOutput({ frame: { ...frame(id), sceneRevision: "1" } });
  });
  const bridge = createNativeFacadeBridge({
    source,
    interaction,
    viewport: { columns: 80, rows: 24 },
    rootCommitSource:
      foreignRoots === undefined
        ? tracked
        : {
            subscribe: (onRootCommit) => {
              const remove = tracked.subscribe(onRootCommit);
              const removeForeign = foreignRoots.subscribe(onRootCommit);
              return () => {
                remove();
                removeForeign();
              };
            },
          },
    sessionFactory: () => session,
    onOutput: (bytes) => onOutput?.(bytes) ?? nativeOutputReceipt(bytes, applied.length + 1),
    onNativeRootAborted: (root) => {
      abortedCorrelations.push(root.rootEpoch);
    },
    onAcceptedAppliedCommit: (commit) => {
      if (commit === null) return;
      applied.push(commit);
      onApplied?.(commit);
    },
  });
  const outputs: ReturnType<typeof tracked.renderRoot>[] = [];
  const makeApp = (target: ReturnType<typeof createNativeOutputHost>) =>
    createTerminalApp({
      host: target.host,
      interaction,
      profile: { kind: "ansi", colorDepth: "truecolor", noColor: false, osc8: false },
      resourceProfile: {
        profileId: "consumer",
        revision: "0.1",
        outputBytes: 1048576,
        terminalOperations: 4096,
        writeBoundaries: 4096,
      },
      render: (context) => {
        const output = tracked.renderRoot(element, {
          ...renderContext,
          interaction: { ...renderContext.interaction, viewport: context.interaction.viewport },
        });
        outputs.push(output);
        if (output.frame === undefined) throw new Error("fixture frame missing");
        return { ...output, frame: output.frame, nativeOnly: false };
      },
    });
  const app = makeApp(host);
  const writes = vi.spyOn(host.host, "write");
  return {
    app,
    makeApp,
    tracked,
    outputs,
    bridge,
    session,
    interaction,
    listener,
    applied,
    abortedCorrelations,
    writes,
    host,
  };
}

function observerFailureGraph(error: unknown): {
  readonly observers: readonly Error[];
  readonly causes: readonly unknown[];
} {
  if (error instanceof AggregateError) {
    const messages = [
      "native facade startup failed",
      "native facade disposal failed",
      "native orchestrator disposal failed",
      "native slice scheduler disposal failed",
    ];
    const failures: readonly unknown[] = error.errors;
    if (!messages.includes(error.message) || failures.length === 0)
      throw new Error("unexpected aggregate observer failure", { cause: error });
    const causes = error.cause === undefined ? failures : [...failures, error.cause];
    const graphs = causes.map(observerFailureGraph);
    return {
      observers: graphs.flatMap((graph) => graph.observers),
      causes: graphs.flatMap((graph) => graph.causes),
    };
  }
  if (error instanceof Error && error.name === "NativeCommitAdmissionObserverError")
    return { observers: [error], causes: [error.cause] };
  return { observers: [], causes: [error] };
}

function assertObserverFailure(error: unknown, sentinel: Error): void {
  const graph = observerFailureGraph(error);
  expect(graph.observers.length).toBeGreaterThan(0);
  for (const cause of graph.causes) expect(cause).toBe(sentinel);
}

function assertObserverRejection(
  outcome: PromiseSettledResult<void> | undefined,
  sentinel: Error,
): void {
  expect(outcome?.status).toBe("rejected");
  if (outcome?.status !== "rejected") throw new Error("expected retained observer rejection");
  assertObserverFailure(outcome.reason, sentinel);
}

function observeReplacementAdmission(
  session: FakeNativeSession,
  admitted: (() => void) | undefined,
): void {
  const commitWithContext = session.commitWithContext.bind(session);
  vi.spyOn(session, "commitWithContext").mockImplementation((bytes, context) => {
    const result = commitWithContext(bytes, context);
    if (context.frame === "2") admitted?.();
    return result;
  });
}

function rejectPreparedReplacement(consumer: ReturnType<typeof realConsumer>): () => void {
  return consumer.tracked.subscribe((root) => {
    if (root.phase === "prepared" && root.frameId === "2") throw new Error("reject C before write");
  });
}

function observeAbortedRoots(
  consumer: ReturnType<typeof realConsumer>,
  abort: (root: unknown) => void,
): () => void {
  return consumer.tracked.subscribe((root) => {
    if (root.phase === "aborted") abort(root);
  });
}

function disposeOnCommittedReplacement(
  consumer: ReturnType<typeof realConsumer>,
  onDisposal: (operation: Promise<void>) => void,
): () => void {
  return consumer.tracked.subscribe((root) => {
    if (root.phase === "committed" && root.frameId === "2") onDisposal(consumer.bridge.dispose());
  });
}

function foreignPublicationFixture() {
  const accessibility = createAccessibilitySnapshot({
    sessionGeneration: 2n,
    revision: 1n,
    focusedNodeId: null,
    nodes: [],
    fullResync: true,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  const artifacts = {
    ...nativeInteractionArtifacts(),
    sessionGeneration: "2",
    accessibility: accessibility.value,
  };
  const foreign = trackNativeRoot(() => fakeDirectOutput({ artifacts, frame: frame("1") }));
  const consumer = realConsumer(
    undefined,
    (bytes): Promise<NodeHostWriteReceipt> => consumer.host.host.writeNativeOutput(bytes),
    foreign,
  );
  const foreignHost = createNativeOutputHost();
  const foreignInteraction = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
  expect(
    foreignInteraction.dispatch({ type: "resize", columns: 80, rows: 24, routeGeneration: "1" }).ok,
  ).toBe(true);
  const foreignApp = createTerminalApp({
    host: foreignHost.host,
    interaction: foreignInteraction,
    profile: { kind: "ansi", colorDepth: "truecolor", noColor: false, osc8: false },
    resourceProfile: {
      profileId: "foreign",
      revision: "0.1",
      outputBytes: 1048576,
      terminalOperations: 4096,
      writeBoundaries: 4096,
    },
    render: (context) => {
      const output = foreign.renderRoot(
        { ...element, key: "foreign" },
        {
          ...renderContext,
          interaction: { ...renderContext.interaction, viewport: context.interaction.viewport },
        },
      );
      if (output.frame === undefined) throw new Error("foreign frame missing");
      return { ...output, frame: output.frame, nativeOnly: false };
    },
  });
  const remove = foreign.subscribe((root) => {
    if (root.phase === "prepared") throw new Error("foreign C abort");
  });
  return { consumer, foreignApp, remove };
}

describe("production publication root consumer", () => {
  it("waits for native application after a real host acceptance", async () => {
    const consumer = realConsumer(undefined, (bytes): Promise<NodeHostWriteReceipt> =>
      consumer.host.host.writeNativeOutput(bytes),
    );
    try {
      await consumer.app.start();
      consumer.session.failNextDrainWithRecovery = true;
      await consumer.bridge.start();
      expect(
        consumer.session.contexts.some((context) => context.recoveryOfTransaction !== undefined),
      ).toBe(true);
      let admitted: (() => void) | undefined;
      const admission = new Promise<void>((resolve) => {
        admitted = resolve;
      });
      observeReplacementAdmission(consumer.session, admitted);
      consumer.session.delayNextCommit = true;
      consumer.bridge.resize(20, 24);
      expect(
        consumer.interaction.dispatch({
          type: "resize",
          columns: 20,
          rows: 24,
          routeGeneration: "1",
        }).ok,
      ).toBe(true);
      const receipt = await consumer.app.requestRender();
      expect(consumer.session.resizes).toEqual([[80, 24]]);
      await admission;
      consumer.session.releaseDelayedCommit();
      await consumer.bridge.flush();
      expect(consumer.session.resizes).toContainEqual([20, 24]);
      const hostId = consumer.writes.mock.calls.at(-1)?.[0].transactionId;
      const native = consumer.applied.find((commit) => commit.frame === "2");
      expect(native).toMatchObject({ frame: "2" });
      expect(native?.transaction).not.toBe(hostId);
      expect(consumer.app.snapshot).toMatchObject({ frameId: "2", framesWritten: 2 });
      expect(receipt?.session).toMatchObject({
        outcome: "completed",
        targetFrameId: "2",
        acceptedByteOffset: 0,
      });
      expect(consumer.host.writes.length).toBeGreaterThan(0);
    } finally {
      await consumer.bridge.dispose();
      await consumer.app.close();
    }
  });

  it("waits for host acceptance after a real native application", async () => {
    const consumer = realConsumer();
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: (() => void) | undefined;
    const writeEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    try {
      await consumer.app.start();
      await consumer.bridge.start();
      const write = consumer.host.host.write.bind(consumer.host.host);
      consumer.writes.mockImplementationOnce(async (transaction) => {
        entered?.();
        await held;
        return write(transaction);
      });
      consumer.bridge.resize(20, 24);
      expect(
        consumer.interaction.dispatch({
          type: "resize",
          columns: 20,
          rows: 24,
          routeGeneration: "1",
        }).ok,
      ).toBe(true);
      const render = consumer.app.requestRender();
      await writeEntered;
      // The native acknowledgement barrier observes real reconciler output, not a fabricated fact.
      await consumer.bridge.flush();
      expect(consumer.applied.some((commit) => commit.frame === "2")).toBe(true);
      expect(consumer.session.resizes).toEqual([[80, 24]]);
      release?.();
      await render;
      await consumer.bridge.flush();
      expect(consumer.session.resizes).toContainEqual([20, 24]);
    } finally {
      release?.();
      await consumer.bridge.dispose();
      await consumer.app.close();
    }
  });
  it("retains A through aborted C and applies accepted D on the same runtime", async () => {
    const consumer = realConsumer();
    let replacement: ReturnType<typeof createTerminalApp> | undefined;
    const remove = rejectPreparedReplacement(consumer);
    try {
      await consumer.app.start();
      await consumer.bridge.start();
      consumer.bridge.resize(40, 24);
      expect(
        consumer.interaction.dispatch({
          type: "resize",
          columns: 40,
          rows: 24,
          routeGeneration: "1",
        }).ok,
      ).toBe(true);
      await expect(consumer.app.requestRender()).rejects.toThrow("reject C before write");
      expect(consumer.session.resizes).toEqual([[80, 24]]);
      expect(
        consumer.interaction.dispatch({
          type: "resize",
          columns: 20,
          rows: 24,
          routeGeneration: "1",
        }).ok,
      ).toBe(true);
      consumer.bridge.resize(20, 24);
      replacement = consumer.makeApp(createNativeOutputHost());
      await replacement.start();
      await consumer.bridge.flush();
      expect(consumer.session.resizes).toContainEqual([20, 24]);
      expect(consumer.session.resizes).not.toContainEqual([40, 24]);
      consumer.outputs[1]?.onAbort?.();
      await consumer.bridge.flush();
      expect(consumer.interaction.snapshot.viewport).toEqual({ columns: 20, rows: 24 });
      expect(consumer.applied.some((commit) => commit.frame === "3")).toBe(true);
    } finally {
      remove();
      await consumer.bridge.dispose();
      await replacement?.close();
      await consumer.app.close();
    }
  });

  it("does not abort or dispose an accepted root when later native delivery fails", async () => {
    const failure = new Error("native notification failed");
    const consumer = realConsumer(() => {
      throw failure;
    });
    const abort = vi.fn<(root: unknown) => void>();
    const remove = observeAbortedRoots(consumer, abort);
    const close = vi.spyOn(consumer.interaction, "close");
    try {
      await consumer.app.start();
      const starting = await Promise.allSettled([consumer.bridge.start()]);
      assertObserverRejection(starting[0], failure);
      assertObserverFailure(consumer.bridge.lastError, failure);
      await expect(consumer.bridge.waitForFailure()).rejects.toBe(failure);
      expect(consumer.applied[0]?.frame).toBe("1");
      expect(abort).not.toHaveBeenCalled();
      expect(consumer.abortedCorrelations).toEqual([]);
      expect(close).not.toHaveBeenCalled();
      expect(
        consumer.interaction.dispatch({
          type: "resize",
          columns: 20,
          rows: 24,
          routeGeneration: "1",
        }).ok,
      ).toBe(false);
      expect(consumer.app.snapshot.frameId).toBe("1");
    } finally {
      remove();
      const disposals = await Promise.allSettled([consumer.bridge.dispose()]);
      const closings = await Promise.allSettled([consumer.app.close()]);
      assertObserverRejection(disposals[0], failure);
      expect(closings).toMatchObject([
        { status: "fulfilled", value: { outcome: "closed", issues: [] } },
      ]);
    }
  });

  it("keeps independent runtimes admitted when one accepted delivery fails", async () => {
    const failure = new Error("first runtime only");
    const first = realConsumer(() => {
      throw failure;
    });
    const second = realConsumer();
    try {
      await first.app.start();
      await second.app.start();
      const starting = await Promise.allSettled([first.bridge.start()]);
      assertObserverRejection(starting[0], failure);
      assertObserverFailure(first.bridge.lastError, failure);
      await expect(first.bridge.waitForFailure()).rejects.toBe(failure);
      await second.bridge.start();
      expect(
        first.interaction.dispatch({ type: "resize", columns: 20, rows: 24, routeGeneration: "1" })
          .ok,
      ).toBe(false);
      expect(
        second.interaction.dispatch({ type: "resize", columns: 20, rows: 24, routeGeneration: "1" })
          .ok,
      ).toBe(true);
      second.bridge.resize(20, 24);
      await second.app.requestRender();
      await second.bridge.flush();
      expect(second.session.resizes).toContainEqual([20, 24]);
    } finally {
      const disposals = await Promise.allSettled([first.bridge.dispose(), second.bridge.dispose()]);
      const closings = await Promise.allSettled([first.app.close(), second.app.close()]);
      assertObserverRejection(disposals[0], failure);
      expect(disposals[1]).toEqual({ status: "fulfilled", value: undefined });
      expect(closings).toMatchObject([
        { status: "fulfilled", value: { outcome: "closed", issues: [] } },
        { status: "fulfilled", value: { outcome: "closed", issues: [] } },
      ]);
    }
  });

  it("joins the actual replacement acknowledgement after native output recovery", async () => {
    const consumer = realConsumer();
    try {
      await consumer.app.start();
      await consumer.bridge.start();
      consumer.session.failNextDrainWithRecovery = true;
      consumer.bridge.resize(20, 24);
      expect(
        consumer.interaction.dispatch({
          type: "resize",
          columns: 20,
          rows: 24,
          routeGeneration: "1",
        }).ok,
      ).toBe(true);
      await consumer.app.requestRender();
      await consumer.bridge.whenIdle();
      const recovery = consumer.session.contexts.find(
        (context) => context.recoveryOfTransaction !== undefined,
      );
      expect(recovery).toMatchObject({ frame: "2", columns: 20, rows: 24, fullFrame: true });
      const replacement = consumer.applied.find((commit) => commit.frame === "2");
      expect(replacement?.transaction).not.toBe(recovery?.recoveryOfTransaction);
      expect(consumer.session.resizes).toContainEqual([20, 24]);
      expect(consumer.bridge.lastError).toBeNull();
    } finally {
      await consumer.bridge.dispose();
      await consumer.app.close();
    }
  });
  it("does not apply a queued root after disposal admission during held startup", async () => {
    let release: (() => void) | undefined;
    let entered: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const outputEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const consumer = realConsumer(undefined, async (bytes) => {
      entered?.();
      await held;
      return consumer.host.host.writeNativeOutput(bytes);
    });
    const resize = vi.spyOn(NativeOrchestrator.prototype, "resize");
    let disposal: Promise<void> | undefined;
    const remove = disposeOnCommittedReplacement(consumer, (operation) => {
      disposal = operation;
    });
    try {
      await consumer.app.start();
      const start = consumer.bridge.start();
      await outputEntered;
      expect(
        consumer.interaction.dispatch({
          type: "resize",
          columns: 20,
          rows: 24,
          routeGeneration: "1",
        }).ok,
      ).toBe(true);
      await consumer.app.requestRender();
      expect(resize).not.toHaveBeenCalledWith(20, 24);
      release?.();
      await expect(start).resolves.toBeUndefined();
      await expect(disposal).resolves.toBeUndefined();
      expect(consumer.session.resizes).not.toContainEqual([20, 24]);
      expect(consumer.applied.some((commit) => commit.frame === "2")).toBe(false);
    } finally {
      release?.();
      remove();
      const disposals = await Promise.allSettled([consumer.bridge.dispose()]);
      const closings = await Promise.allSettled([consumer.app.close()]);
      expect(disposals).toEqual([{ status: "fulfilled", value: undefined }]);
      expect(closings).toMatchObject([
        { status: "fulfilled", value: { outcome: "closed", issues: [] } },
      ]);
    }
  });
  it("declines foreign C epoch-wide cleanup while accepted A and pending D remain owned", async () => {
    const { consumer, foreignApp, remove } = foreignPublicationFixture();
    let release: (() => void) | undefined;
    let entered: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writeEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    try {
      await consumer.app.start();
      await consumer.bridge.start();
      const write = consumer.host.host.write.bind(consumer.host.host);
      consumer.writes.mockImplementationOnce(async (transaction) => {
        entered?.();
        await held;
        return write(transaction);
      });
      consumer.bridge.resize(20, 24);
      expect(
        consumer.interaction.dispatch({
          type: "resize",
          columns: 20,
          rows: 24,
          routeGeneration: "1",
        }).ok,
      ).toBe(true);
      const pendingD = consumer.app.requestRender();
      await writeEntered;
      await expect(foreignApp.start()).rejects.toThrow("foreign C abort");
      expect(consumer.abortedCorrelations).toEqual([]);
      expect(consumer.session.resizes).toEqual([[80, 24]]);
      release?.();
      await pendingD;
      await consumer.bridge.flush();
      expect(consumer.session.resizes).toContainEqual([20, 24]);
      expect(consumer.app.snapshot.frameId).toBe("2");
      expect(consumer.host.writes.length).toBeGreaterThan(0);
    } finally {
      release?.();
      remove();
      await consumer.bridge.dispose();
      await consumer.app.close();
      await foreignApp.close();
    }
  });
});
