import { describe, expect, it, vi } from "vitest";
import {
  InputInteractionHost,
  type NodeTerminalNativeInputIngress,
  type NodeHostWriteReceipt,
  createNativeInteractionRouteBridge,
} from "../src/host/index.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import {
  attachNativeFacade,
  createNativeFacadeBridge,
  trackNativeRoot,
} from "../src/native-facade.ts";

import { routeNativeInputRecords } from "../src/native-facade-input.ts";

import type { SytuiApp, SytuiAppSnapshot, SytuiRenderRoot } from "../src/facade-types.ts";
import type { SytuiCellFrame, UIElement } from "../src/public-types.ts";
import {
  appFixture,
  createNativeOutputHost,
  nativeFrame,
  nativeFrameForRootKey,
  nativeInputEvidence,
  nativeInputKeyRecord,
  nativeInteractionArtifacts,
  nativeOutputReceipt,
  renderContext,
  directSource,
  fakeDirectOutput,
  throwForCommitPhase,
  withTimeout,
} from "./native-facade-fixtures.ts";
import {
  AbortAfterNativeAdmissionSession,
  element,
  FakeNativeSession,
  FramedFakeNativeSession,
  requireNativeIngress,
} from "./native-facade-fake-session.ts";
import type { FrameSource } from "../src/host-source.ts";
import { requireAggregateError } from "./native-facade-support.ts";
import { omitUndefined } from "../src/runtime/optional.ts";

describe("native public facade bridge", () => {
  it("consumes alternate-layout Ctrl-C records before the key handler", async () => {
    const keys: string[] = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKey: (event) => {
        keys.push(event.key);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const records = [
      nativeInputKeyRecord("1"),
      nativeInputKeyRecord("2", omitUndefined({ key: "C", baseLayoutKey: undefined })),
      nativeInputKeyRecord("3", { key: "Control-c", modifiers: [] }),
      nativeInputKeyRecord("4", { modifiers: [] }),
      nativeInputKeyRecord("5", { eventType: "release" }),
      nativeInputKeyRecord("6", { baseLayoutKey: "d" }),
    ] as const;
    const admissions = records.map((record) => ({
      sequence: record.sequence,
      admissionId: `admission-${record.sequence}`,
      transaction: "1",
      sceneRevision: "1",
      rootEpoch: "1",
    }));

    await routeNativeInputRecords(
      {
        routeBridge,
        pending: null,
        inputAdmissions: [],
        consumeInterrupts: true,
        suppressNativeResize: undefined,
        setPending: () => undefined,
      },
      records,
      admissions,
    );

    expect(keys).toEqual(["a", "a"]);
  });

  it("attaches production host reads to native input admission", async () => {
    const session = new FakeNativeSession();
    let ingress: NodeTerminalNativeInputIngress | null = null;
    const ingressEvents: string[] = [];
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      inputIngressHost: {
        attachNativeInputIngress: (next: NodeTerminalNativeInputIngress): (() => void) => {
          ingress = next;
          ingressEvents.push("attach");
          return (): void => {
            ingressEvents.push("remove");
            ingress = null;
          };
        },
        stopNativeInputAdmissions: (): Promise<void> => {
          ingressEvents.push("stop");
          return Promise.resolve();
        },
      },
    });

    await bridge.start();
    const activeIngress = requireNativeIngress(ingress);
    const bytes = Uint8Array.of(0x1b, 0x5b, 0x41);
    await activeIngress.feedInput(bytes);
    await activeIngress.resize(100, 30);
    expect(session.fedInput).toEqual([bytes]);
    expect(session.resizes).toContainEqual([100, 30]);
    await bridge.dispose();
    expect(ingress).toBe(null);
    expect(ingressEvents).toEqual(["attach", "stop", "remove"]);
  });

  it("rejects idle and flush operations after a native commit failure", async () => {
    const listener = { current: null as (() => void) | null };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    session.throwOnCommit = true;
    listener.current?.();
    await expect(bridge.whenIdle()).rejects.toThrow("native commit failed");
    await expect(bridge.flush()).rejects.toThrow("native commit failed");
  });

  it("closes the public app when native startup fails", async () => {
    const listener = { current: null as (() => void) | null };
    const session = new FakeNativeSession();
    session.throwOnCommit = true;
    const bridge = createNativeFacadeBridge({
      ...directSource(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");

    const attached = attachNativeFacade(fixture.app, bridge);
    await expect(attached.start()).rejects.toThrow("native commit failed");
    expect(fixture.disposeCalls()).toBe(1);
    expect(fixture.state()).toBe("closed");
    expect(session.isDisposed()).toBe(true);
    await expect(attached.close()).resolves.toMatchObject({ outcome: "closed" });
    await expect(attached.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("fails and closes a blocked public run after a background native failure", async () => {
    const listener = { current: null as (() => void) | null };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const runStarted = Promise.withResolvers<void>();
    const fixture = appFixture("blocking", () => runStarted.resolve());
    const attached = attachNativeFacade(fixture.app, bridge);

    await attached.start();
    const running = attached.run();
    await runStarted.promise;
    session.throwOnCommit = true;
    listener.current?.();

    await expect(withTimeout(running)).rejects.toThrow("native commit failed");
    expect(fixture.disposeCalls()).toBe(1);
    expect(fixture.state()).toBe("closed");
    expect(session.isDisposed()).toBe(true);

    await expect(attached.dispose()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("surfaces native teardown failures instead of reporting disposal success", async () => {
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    session.disposeError = new Error("native disposal failed");
    await expect(bridge.dispose()).rejects.toThrow("native disposal failed");
    expect(bridge.disposed).toBe(true);

    session.disposeError = null;
    await expect(bridge.dispose()).resolves.toBeUndefined();
    expect(session.isDisposed()).toBe(true);
  });

  it("preserves an irreversible output failure across repeated close", async () => {
    const session = new FakeNativeSession();
    const outputFailure = new Error("native output failed");
    let outputSequence = 0;
    let writeOutput = (bytes: Uint8Array): NodeHostWriteReceipt => {
      outputSequence += 1;
      return nativeOutputReceipt(bytes, outputSequence);
    };
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes): NodeHostWriteReceipt => writeOutput(bytes),
    });
    const fixture = appFixture("closed");
    const attached = attachNativeFacade(fixture.app, bridge);

    await attached.start();
    writeOutput = () => {
      throw outputFailure;
    };
    session.output.push(Uint8Array.of(1));
    await expect(bridge.flush()).rejects.toThrow("native output failed");

    writeOutput = (bytes): NodeHostWriteReceipt => {
      outputSequence += 1;
      return nativeOutputReceipt(bytes, outputSequence);
    };
    const first = await attached.close();
    expect(first.outcome).toBe("failed");
    expect(first.issues).toContainEqual(
      expect.objectContaining({
        error: outputFailure,
        outcome: "failed",
        stage: "session",
      }),
    );
    const second = await attached.close();
    expect(second.outcome).toBe("failed");
    expect(second.issues).toContainEqual(
      expect.objectContaining({
        error: outputFailure,
        outcome: "failed",
        stage: "session",
      }),
    );
    expect(session.isDisposed()).toBe(true);
  });

  it("returns a typed run receipt when final native cleanup fails", async () => {
    const session = new FakeNativeSession();
    const disposalFailure = new Error("native disposal failed");
    session.disposeError = disposalFailure;
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");
    const attached = attachNativeFacade(fixture.app, bridge);

    const receipt = await attached.run();

    expect(receipt.close.outcome).toBe("failed");
    expect(receipt.close.issues).toContainEqual(
      expect.objectContaining({
        error: disposalFailure,
        outcome: "failed",
        stage: "session",
      }),
    );
    expect(fixture.state()).toBe("closed");
    expect(session.isDisposed()).toBe(true);
  });

  it("returns a failed close report after native disposal completes with an error", async () => {
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");
    const disposalFailure = new Error("native disposal failed");
    const attached = attachNativeFacade(fixture.app, bridge);

    await bridge.start();
    session.disposeError = disposalFailure;

    const report = await attached.close();

    expect(report.outcome).toBe("failed");
    expect(report.issues).toEqual([
      expect.objectContaining({
        error: disposalFailure,
        outcome: "failed",
        stage: "session",
      }),
    ]);
    expect(report.steps).toContainEqual({ stage: "session", outcome: "failed" });
    expect(fixture.state()).toBe("closed");
  });

  it("retains a failed source unsubscribe for a later disposal retry", async () => {
    const listener = { current: null as (() => void) | null };
    const unsubscribeFailure = new Error("source unsubscribe failed");
    let unsubscribeAttempts = 0;
    const unsubscribeActions: Array<() => void> = [
      () => {
        throw unsubscribeFailure;
      },
      () => {
        throw unsubscribeFailure;
      },
      () => {
        listener.current = null;
      },
    ];
    const source: FrameSource<null> = {
      getSnapshot: () => null,
      subscribe: (next) => {
        listener.current = next;
        return () => {
          unsubscribeAttempts += 1;
          unsubscribeActions.shift()?.();
        };
      },
      direct: directSource({ current: null }).source.direct,
      render: () => element,
      dispose: () => undefined,
    };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      source,
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    const firstFailure = await bridge.dispose().then(
      () => null,
      (error: unknown) => error,
    );
    expect(requireAggregateError(firstFailure).errors).toContain(unsubscribeFailure);
    expect(listener.current).not.toBeNull();

    await expect(bridge.dispose()).resolves.toBeUndefined();
    expect(listener.current).toBeNull();
    expect(unsubscribeAttempts).toBe(3);
  });

  it("joins native teardown before starting public cleanup", async () => {
    const order: string[] = [];
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");
    const app: SytuiApp<null> = {
      ...fixture.app,
      close: async () => {
        order.push("app");
        return fixture.app.close();
      },
      dispose: async () => {
        order.push("app");
        return fixture.app.dispose();
      },
    };
    const originalDispose = bridge.dispose.bind(bridge);
    const dispose = vi.spyOn(bridge, "dispose").mockImplementation(async () => {
      order.push("bridge");
      await originalDispose();
    });

    await attachNativeFacade(app, bridge).close();

    expect(order).toEqual(["bridge", "app"]);
    dispose.mockRestore();
  });

  it("keeps the public host active while native disposal drains output", async () => {
    const session = new FakeNativeSession();
    const fixture = appFixture("closed");
    const outputStates: SytuiAppSnapshot["state"][] = [];
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes, _watermark): NodeHostWriteReceipt => {
        outputStates.push(fixture.state());
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });
    const attached = attachNativeFacade(fixture.app, bridge);

    await attached.start();
    outputStates.length = 0;
    session.output.push(Uint8Array.of(0x5a));

    await attached.close();

    expect(outputStates).toEqual(["active"]);
    expect(fixture.state()).toBe("closed");
  });

  it("publishes a root only after the wrapped render commits", () => {
    const first = element;
    const second: UIElement = Object.freeze({ ...element, key: "second" });
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.6" },
      frameId: "1",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const renderFailure = new Error("render failed");
    let activeRenderRoot: SytuiRenderRoot = () => {
      return { frame };
    };
    const renderRoot: SytuiRenderRoot = (root, context) => activeRenderRoot(root, context);
    const tracked = trackNativeRoot(renderRoot);

    const firstOutput = tracked.renderRoot(first, renderContext);
    firstOutput.onCommit?.();

    activeRenderRoot = () => {
      throw renderFailure;
    };
    expect(() => tracked.renderRoot(second, renderContext)).toThrow("render failed");
  });

  it("cancels prepared correlations before a retry and does not restage on commit", () => {
    const first = element;
    const second: UIElement = Object.freeze({ ...element, key: "retry" });
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.6" },
      frameId: "retry-frame",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const tracked = trackNativeRoot(() => ({ frame }));
    const commits: Array<{ readonly phase: string; readonly epoch: bigint }> = [];
    tracked.subscribe((commit) => {
      commits.push({ phase: commit.phase, epoch: commit.epoch });
    });

    const firstOutput = tracked.renderRoot(first, renderContext);
    firstOutput.onPrepare?.();
    firstOutput.onPrepare?.();
    firstOutput.onAbort?.();
    firstOutput.onAbort?.();
    const retryOutput = tracked.renderRoot(second, renderContext);
    retryOutput.onPrepare?.();
    retryOutput.onCommit?.();

    expect(commits).toEqual([
      { phase: "prepared", epoch: 1n },
      { phase: "aborted", epoch: 1n },
      { phase: "prepared", epoch: 2n },
      { phase: "committed", epoch: 2n },
    ]);
  });

  it("stages a prepared root once and cancels it when publication aborts", async () => {
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.6" },
      frameId: "bridge-frame",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const tracked = trackNativeRoot(() => ({ frame }));
    const staged: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const canceled: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      onNativeRootPrepared: (correlation) => staged.push(correlation),
      onNativeRootAborted: (correlation) => canceled.push(correlation),
    });
    const output = tracked.renderRoot(element, renderContext);

    output.onPrepare?.();
    output.onCommit?.();
    expect(staged).toEqual([{ frame: "bridge-frame", rootEpoch: "1" }]);
    expect(canceled).toEqual([]);

    const abortedOutput = tracked.renderRoot(element, renderContext);
    abortedOutput.onPrepare?.();
    abortedOutput.onAbort?.();
    expect(staged).toEqual([
      { frame: "bridge-frame", rootEpoch: "1" },
      { frame: "bridge-frame", rootEpoch: "2" },
    ]);
    expect(canceled).toEqual([{ frame: "bridge-frame", rootEpoch: "2" }]);
    await bridge.dispose();
  });

  it("unwinds the wrapped preparation when native staging fails", () => {
    const preparationFailure = new Error("native staging failed");
    let prepareCalls = 0;
    let abortCalls = 0;
    const phases: string[] = [];
    const tracked = trackNativeRoot(() => ({
      frame: nativeFrame("prepare-failure"),
      onPrepare: () => {
        prepareCalls += 1;
      },
      onAbort: () => {
        abortCalls += 1;
      },
    }));
    tracked.subscribe((commit) => {
      phases.push(commit.phase);
      throwForCommitPhase(commit.phase, "prepared", preparationFailure);
    });
    const output = tracked.renderRoot(element, renderContext);

    expect(() => output.onPrepare?.()).toThrow(preparationFailure);
    output.onAbort?.();
    expect(prepareCalls).toBe(1);
    expect(abortCalls).toBe(1);
    expect(phases).toEqual(["prepared", "aborted"]);
  });

  it("does not abort a published root when a commit listener fails", () => {
    const commitFailure = new Error("native commit observer failed");
    let abortCalls = 0;
    let commitCalls = 0;
    const root = Object.freeze({ ...element, key: "committed" });
    const tracked = trackNativeRoot(() => ({
      frame: nativeFrame("commit-failure"),
      onAbort: () => {
        abortCalls += 1;
      },
      onCommit: () => {
        commitCalls += 1;
      },
    }));
    tracked.subscribe((commit) => {
      throwForCommitPhase(commit.phase, "committed", commitFailure);
    });
    const output = tracked.renderRoot(root, renderContext);

    output.onPrepare?.();
    expect(() => output.onCommit?.()).toThrow(commitFailure);
    output.onAbort?.();
    expect(commitCalls).toBe(1);
    expect(abortCalls).toBe(0);
  });

  it("restores the last committed root and discards output from an admitted abort", async () => {
    const first = Object.freeze({ ...element, key: "first" });
    const second = Object.freeze({ ...element, key: "second" });
    const firstFrame = nativeFrame("first-frame");
    const secondFrame = nativeFrame("second-frame");
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot((root) =>
      fakeDirectOutput({
        artifacts,
        frame: nativeFrameForRootKey(root.key, firstFrame, secondFrame),
      }),
    );
    const firstOutput = tracked.renderRoot(first, renderContext);
    const session = new AbortAfterNativeAdmissionSession();
    const writes: Uint8Array[] = [];
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      sessionFactory: () => session,
      onOutput: (bytes) => {
        writes.push(new Uint8Array(bytes));
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });
    firstOutput.onPrepare?.();
    firstOutput.onCommit?.();
    await bridge.start();

    const secondOutput = tracked.renderRoot(second, renderContext);
    session.onAdmission = () => {
      session.onAdmission = null;
      secondOutput.onAbort?.();
    };
    secondOutput.onPrepare?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(3);
    expect(writes).toEqual([Uint8Array.of(1), Uint8Array.of(3)]);
    await bridge.dispose();
  });

  it("keeps NodeTerminalHost native receipts contiguous across an admitted abort", async () => {
    const first = Object.freeze({ ...element, key: "first" });
    const second = Object.freeze({ ...element, key: "second" });
    const firstFrame = nativeFrame("first-frame");
    const secondFrame = nativeFrame("second-frame");
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot((root) =>
      fakeDirectOutput({
        artifacts,
        frame: nativeFrameForRootKey(root.key, firstFrame, secondFrame),
      }),
    );
    const firstOutput = tracked.renderRoot(first, renderContext);
    const session = new AbortAfterNativeAdmissionSession();
    const fixture = createNativeOutputHost();
    fixture.host.enableNativeOutputAuthority();
    await fixture.host.open();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      sessionFactory: () => session,
      nativeOutputAuthority: true,
      onOutput: async (bytes, watermark): Promise<NodeHostWriteReceipt> => {
        const receipt = await fixture.host.writeNativeOutput(bytes, watermark);
        fixture.receipts.push(receipt.session.targetFrameId);
        return receipt;
      },
      onNativeRootPrepared: fixture.host.stageNativeOutputCorrelation,
      onNativeRootAborted: fixture.host.cancelNativeOutputCorrelation,
      onNativeOutputReady: fixture.host.markNativeOutputReady,
      onNativeOutputCorrelation: fixture.host.bindNativeOutputCorrelation,
      onNativeOutputComplete: fixture.host.acknowledgeNativeOutput,
    });
    firstOutput.onPrepare?.();
    firstOutput.onCommit?.();
    await bridge.start();

    const secondOutput = tracked.renderRoot(second, renderContext);
    session.onAdmission = () => {
      session.onAdmission = null;
      secondOutput.onAbort?.();
    };
    secondOutput.onPrepare?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(3);
    expect(fixture.receipts).toEqual(["native-1", "native-2"]);
    expect(fixture.writes).toEqual([1, 3]);
    await bridge.dispose();
    await fixture.host.close();
  });

  it("skips a prepared root aborted before reconciliation", async () => {
    const first = Object.freeze({ ...element, key: "first" });
    const second = Object.freeze({ ...element, key: "second" });
    const firstFrame = nativeFrame("first-frame");
    const secondFrame = nativeFrame("second-frame");
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot((root) =>
      fakeDirectOutput({
        artifacts,
        frame: nativeFrameForRootKey(root.key, firstFrame, secondFrame),
      }),
    );
    const firstOutput = tracked.renderRoot(first, renderContext);
    const session = new FramedFakeNativeSession();
    const writes: Uint8Array[] = [];
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      sessionFactory: () => session,
      onOutput: (bytes) => {
        writes.push(new Uint8Array(bytes));
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });
    firstOutput.onPrepare?.();
    firstOutput.onCommit?.();
    await bridge.start();

    const secondOutput = tracked.renderRoot(second, renderContext);
    secondOutput.onPrepare?.();
    secondOutput.onAbort?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(2);
    expect(writes).toEqual([Uint8Array.of(1), Uint8Array.of(2)]);
    await bridge.dispose();
  });

  it("cancels a retained prepared correlation during disposal", async () => {
    const tracked = trackNativeRoot(() => ({ frame: nativeFrame("dispose-frame") }));
    const canceled: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      onNativeRootAborted: (correlation) => canceled.push(correlation),
    });
    const output = tracked.renderRoot(element, renderContext);
    output.onPrepare?.();

    await bridge.dispose();

    expect(canceled).toEqual([{ frame: "dispose-frame", rootEpoch: "1" }]);
  });
});
