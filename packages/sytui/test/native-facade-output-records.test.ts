import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  InputInteractionHost,
  type NodeHostWriteReceipt,
  type NativeInputRecord,
  type NativeOutputWatermark,
  createNativeInteractionRouteBridge,
  type NativeCommitEvidence,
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

import {
  admitNativeInput,
  feedNativeInput,
  routeNativeInput,
  routeNativeInputRecords,
  type PendingNativeInput,
} from "../src/native-facade-input.ts";
import { drainNativeFacadeOutput } from "../src/native-facade-output.ts";
import { flushPendingNativePublications } from "../src/native-facade-commit.ts";

import type { SytuiCellFrame, UIElement } from "../src/public-types.ts";
import {
  appFixture,
  encodedNativeKey,
  nativeCommitContext,
  nativeInputEvidence,
  nativeInputKey,
  nativeInteractionArtifacts,
  nativeOutputReceipt,
  outputChunk,
  renderContext,
  directSource,
  fakeDirectOutput,
} from "./native-facade-fixtures.ts";
import {
  element,
  FakeNativeSession,
  FramedFakeNativeSession,
  requireNativeOutputWatermark,
  ScriptedFramedNativeSession,
  type ScriptedOutputStep,
} from "./native-facade-fake-session.ts";

describe("native public facade bridge", () => {
  // Every app here shares one compiler. A cold build would mount the first test's tree late.
  beforeAll(() => directSource({ current: null }).ready);

  it("does not resolve public idle before a delayed native commit completes", async () => {
    const listener = { current: null as (() => void) | null };
    const output: number[] = [];
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes, _watermark): NodeHostWriteReceipt => {
        output.push(...bytes.subarray(0, 1));
        return nativeOutputReceipt(bytes, output.length);
      },
    });

    await bridge.start();
    session.delayNextCommit = true;
    listener.current?.();
    const idle = bridge.whenIdle();
    let settled = false;
    void idle.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(session.commits).toHaveLength(2);
    expect(session.pendingEvents()).toBe(1);
    expect(settled).toBe(false);

    session.releaseDelayedCommit();
    await idle;
    expect(output).toEqual([1, 2]);
    expect(session.pendingEvents()).toBe(0);
    await bridge.dispose();
  });

  it("refuses a legacy session when native output owns the physical writer", async () => {
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      nativeOutputAuthority: true,
      onOutput: (bytes, _watermark) => nativeOutputReceipt(bytes, 1),
    });

    await expect(bridge.start()).rejects.toMatchObject({
      code: "SYTUI_NATIVE_API_UNSUPPORTED",
    });
    expect(String(bridge.lastError)).toContain("framed native session API");
    expect(session.isDisposed()).toBe(true);
  });

  it("accumulates short framed output chunks before one physical write", async () => {
    const session = new ScriptedFramedNativeSession([
      {
        peek: outputChunk([0x41, 0x42, 0x43], 0),
        drain: outputChunk([0x41], 0),
      },
      {
        peek: outputChunk([0x42, 0x43], 1),
        drain: outputChunk([0x42], 1),
      },
      {
        peek: outputChunk([0x43], 2),
        drain: outputChunk([0x43], 2),
      },
    ]);
    const writes: Uint8Array[] = [];
    const watermarks: NativeOutputWatermark[] = [];

    await drainNativeFacadeOutput({
      onOutput: (bytes, watermark) => {
        writes.push(bytes);
        watermarks.push(requireNativeOutputWatermark(watermark));
        return nativeOutputReceipt(bytes, writes.length);
      },
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
    });

    expect(writes).toEqual([Uint8Array.from([0x41, 0x42, 0x43])]);
    expect(watermarks).toEqual([{ transaction: "1", frame: "public-1", rootEpoch: "7" }]);
    expect(session.pendingOutput()).toBe(0);
  });

  it("does not physically write malformed framed output fragments", async () => {
    const malformed: readonly (readonly ScriptedOutputStep[])[] = [
      [
        {
          peek: outputChunk([0x41, 0x42], 0, 2),
          drain: outputChunk([0x41], 1, 2),
        },
      ],
      [
        {
          peek: outputChunk([0x41], 0, 2),
          drain: outputChunk([0x41], 0, 2),
        },
        {
          peek: outputChunk([0x42], 0, 2),
          drain: outputChunk([0x42], 0, 2),
        },
      ],
      [
        {
          peek: outputChunk([0x41], 0, 1),
          drain: outputChunk([0x42], 0, 1),
        },
      ],
    ];
    for (const steps of malformed) {
      const session = new ScriptedFramedNativeSession(steps);
      const writes: Uint8Array[] = [];
      await expect(
        drainNativeFacadeOutput({
          onOutput: (bytes, _watermark) => {
            writes.push(bytes);
            return nativeOutputReceipt(bytes, writes.length);
          },
          outputSequence: 0,
          session,
          setOutputSequence: () => undefined,
        }),
      ).rejects.toThrow(/framed output (?:chunk|record)/u);
      expect(writes).toEqual([]);
    }
  });

  it("keeps a later commit-framed output record behind its own watermark", async () => {
    const session = new FramedFakeNativeSession();
    const { direct } = directSource({ current: null }).source;
    session.commitWithContext(direct.emptyCommit(), nativeCommitContext("public-1", "7"));
    session.commitWithContext(direct.emptyCommit(), nativeCommitContext("public-2", "7"));
    const seen: NativeOutputWatermark[] = [];
    let sequence = 0;
    const drain = (watermark: NativeOutputWatermark) =>
      drainNativeFacadeOutput({
        onOutput: (bytes, outputWatermark) => {
          const applied = requireNativeOutputWatermark(outputWatermark);
          seen.push(applied);
          return nativeOutputReceipt(bytes, ++sequence);
        },
        outputSequence: sequence,
        session,
        setOutputSequence: (next) => {
          sequence = next;
        },
        watermark,
      });

    await drain({ transaction: "1", frame: "public-1", rootEpoch: "7" });
    expect(seen).toEqual([{ transaction: "1", frame: "public-1", rootEpoch: "7" }]);
    expect(session.pendingOutput()).toBe(1);

    await drain({ transaction: "2", frame: "public-2", rootEpoch: "7" });
    expect(seen).toEqual([
      { transaction: "1", frame: "public-1", rootEpoch: "7" },
      { transaction: "2", frame: "public-2", rootEpoch: "7" },
    ]);
    expect(session.pendingOutput()).toBe(0);
  });

  it("reports an unsettled watermark when a later output record is queued", async () => {
    const session = new ScriptedFramedNativeSession([
      {
        peek: outputChunk([0x42], 0, 1, {
          transaction: "2",
          frame: "public-2",
        }),
        drain: outputChunk([0x42], 0, 1, {
          transaction: "2",
          frame: "public-2",
        }),
      },
    ]);

    const earlier = await drainNativeFacadeOutput({
      onOutput: () => nativeOutputReceipt(Uint8Array.of(0x41), 1),
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
      watermark: { transaction: "1", frame: "public-1", rootEpoch: "7" },
    });
    expect(earlier.watermarkSettled).toBe(false);

    const later = await drainNativeFacadeOutput({
      onOutput: (bytes) => nativeOutputReceipt(bytes, 1),
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
      watermark: { transaction: "2", frame: "public-2", rootEpoch: "7" },
    });
    expect(later.watermarkSettled).toBe(true);
  });

  it("waits for a committed root before applying delayed source and viewport work", async () => {
    const listener = { current: null as (() => void) | null };
    const { source } = directSource(listener);
    const firstRoot = element;
    const secondRoot: UIElement = Object.freeze({ ...element, key: "second" });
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
    const tracked = trackNativeRoot(() => fakeDirectOutput({ frame }));
    const rootPublications: string[] = [];
    tracked.subscribe((commit) => rootPublications.push(commit.phase));
    const firstOutput = tracked.renderRoot(firstRoot, {
      ...renderContext,
      interaction: {
        ...renderContext.interaction,
        viewport: { columns: 80, rows: 24 },
      },
    });
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source,
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      interaction,
      sessionFactory: () => session,
    });
    firstOutput.onCommit?.();

    await bridge.start();
    expect(session.commits).toHaveLength(1);
    expect(session.lastAppliedCommit()?.frame).toBe("1");
    expect(rootPublications).toEqual(["committed"]);
    bridge.resize(80, 24);
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(1);
    expect(session.resizes).toEqual([[80, 24]]);
    expect(rootPublications).toEqual(["committed"]);

    bridge.resize(40, 20);
    listener.current?.();
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(1);
    expect(session.resizes).toEqual([[80, 24]]);
    expect(rootPublications).toEqual(["committed"]);

    const secondOutput = tracked.renderRoot(secondRoot, {
      ...renderContext,
      interaction: {
        ...renderContext.interaction,
        viewport: { columns: 40, rows: 20 },
      },
    });
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(1);
    expect(session.resizes).toEqual([[80, 24]]);

    secondOutput.onCommit?.();
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(2);
    expect(session.resizes).toEqual([
      [80, 24],
      [40, 20],
    ]);
    expect(rootPublications).toEqual(["committed", "committed"]);
    await bridge.dispose();
  });

  it("routes native input through the public interaction host", async () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    const commandsSeen: string[] = [];
    const interaction = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => {
        commandsSeen.push(invocation.commandId);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
    });

    await bridge.start();
    session.enqueueInput(encodedNativeKey());
    await bridge.flush();

    expect(commandsSeen).toEqual(["activate"]);
    await bridge.dispose();
    expect(session.isDisposed()).toBe(true);
  });

  it("does not publish interaction evidence when native application is unreported", async () => {
    const commandsSeen: string[] = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onCommand: (invocation) => {
        commandsSeen.push(invocation.commandId);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const replaceArtifacts = vi.spyOn(interaction, "replaceArtifacts");
    const session = new FakeNativeSession();
    session.emitAppliedCommit = false;
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
    });

    await expect(bridge.start()).rejects.toThrow("native facade startup failed");
    expect(String(bridge.lastError)).toContain(
      "native commit event is missing its applied witness",
    );
    expect(bridge.started).toBe(false);
    expect(session.isDisposed()).toBe(true);
    expect(replaceArtifacts).not.toHaveBeenCalled();
    expect(commandsSeen).toEqual([]);
  });

  it("discards a stale queued native publication after a newer commit", () => {
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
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
    const older = nativeInputEvidence();
    const newer = Object.freeze({
      ...older,
      commit: Object.freeze({ ...older.commit, transaction: "2" }),
    });
    expect(routeBridge.publish(newer)).toEqual({ ok: true, value: true });

    const pending = [{ evidence: older, rootEpoch: "1" }];
    const published: NativeCommitEvidence[] = [];
    expect(() =>
      flushPendingNativePublications(
        {
          interaction,
          onPublished: (commit) => published.push(commit),
          pendingPublications: pending,
          routeBridge,
        },
        "1",
      ),
    ).not.toThrow();
    expect(pending).toHaveLength(0);
    expect(published).toHaveLength(0);
  });

  it("does not publish a delayed acknowledgement after native failure", async () => {
    const listener = { current: null as (() => void) | null };
    const outputStarted = Promise.withResolvers<void>();
    const releaseOutput = Promise.withResolvers<void>();
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const replaceArtifacts = vi.spyOn(interaction, "replaceArtifacts");
    const session = new FakeNativeSession();
    session.reuseCommitTransactions = true;
    let outputSequence = 0;
    let outputCompletions = 0;
    const bridge = createNativeFacadeBridge({
      ...directSource(listener),
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
      onOutput: async (bytes, _watermark): Promise<NodeHostWriteReceipt> => {
        outputStarted.resolve();
        await releaseOutput.promise;
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
      onNativeOutputComplete: () => {
        outputCompletions += 1;
      },
    });

    const starting = bridge.start();
    await outputStarted.promise;
    listener.current?.();
    await expect(bridge.waitForFailure()).rejects.toThrow("admission transaction collision");

    releaseOutput.resolve();
    await expect(starting).rejects.toThrow("admission transaction collision");
    expect(outputCompletions).toBe(0);
    expect(replaceArtifacts).not.toHaveBeenCalled();
    expect(session.isDisposed()).toBe(true);
    expect(bridge.started).toBe(false);
  });

  it("bounds facade close when a native route callback never settles", async () => {
    vi.useFakeTimers();
    try {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const interaction = new InputInteractionHost({
        commands: new CommandRegistry(),
        dispatcher: new EventDispatcher(),
        focus: new FocusManager(),
        hitTester: new HitTester(),
        onCommandAsync: async () => {
          entered.resolve();
          await release.promise;
        },
      });
      expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
        ok: true,
        value: true,
      });
      const session = new FakeNativeSession();
      const bridge = createNativeFacadeBridge({
        ...directSource({ current: null }),
        viewport: { columns: 80, rows: 24 },
        interaction,
        routeGeneration: "native-1",
        sessionFactory: () => session,
      });
      const fixture = appFixture("closed");
      const attached = attachNativeFacade(fixture.app, bridge);

      await attached.start();
      session.enqueueInput(encodedNativeKey());
      await entered.promise;

      const closing = attached.close().catch((cause: unknown) => cause);
      await vi.advanceTimersByTimeAsync(50);
      const cause = await closing;
      expect(cause).toBeInstanceOf(Error);
      expect(String(cause)).toMatch(/callback completion is uncertain/u);
      expect(fixture.state()).toBe("closed");
      expect(session.isDisposed()).toBe(true);
      expect(bridge.session).toBe(null);

      const repeatedClose = attached.close().catch((error: unknown) => error);
      await expect(repeatedClose).resolves.toBe(cause);

      release.resolve();
      await vi.runAllTimersAsync();
      await expect(attached.close()).resolves.toMatchObject({ outcome: "failed" });
      expect(session.isDisposed()).toBe(true);
      expect(bridge.session).toBe(null);
      await interaction.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles a physical feed only on its native admission id", async () => {
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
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
    const session = new FakeNativeSession();
    session.feedAdmission = { count: 1, admissionId: "2" };
    let pending: PendingNativeInput | null = null;
    const setPending = (next: PendingNativeInput | null): void => {
      pending = next;
    };
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    };
    const result = feedNativeInput(
      {
        session,
        routeBridge,
        pending: null,
        lastNativeCommit: commit,
        inputAdmissions: [],
        maxAdmissions: 8,
        setPending,
        rejectPending: (error: unknown): void => {
          throw error;
        },
      },
      Uint8Array.of(0x1b, 0x5b, 0x41),
    );
    expect(result).toBeInstanceOf(Promise);
    const pendingResult = Promise.resolve(result);
    const routeState = {
      routeBridge,
      get pending() {
        return pending;
      },
      inputAdmissions: [],
      consumeInterrupts: false,
      suppressNativeResize: undefined,
      setPending,
    };
    const revision = { major: 0, minor: 1 } as const;
    await routeNativeInput(routeState, { revision, events: [nativeInputKey(1n)] }, [
      {
        sequence: "1",
        admissionId: "1",
        transaction: "1",
        sceneRevision: "1",
        rootEpoch: "1",
      },
    ]);
    await routeNativeInput(routeState, { revision, events: [nativeInputKey(2n)] }, [
      {
        sequence: "2",
        admissionId: "2",
        transaction: "1",
        sceneRevision: "1",
        rootEpoch: "1",
      },
    ]);
    await expect(pendingResult).resolves.toMatchObject({ events: [{ type: "key" }] });
    expect(pending).toBe(null);
  });

  it("consumes a native resize echo without dispatching a second public resize", async () => {
    const resizes: Array<readonly [number, number]> = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onResize: (event) => {
        resizes.push([event.columns, event.rows]);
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
    await routeNativeInput(
      {
        routeBridge,
        pending: null,
        inputAdmissions: [],
        consumeInterrupts: false,
        suppressNativeResize: undefined,
        setPending: () => undefined,
      },
      {
        revision: { major: 0, minor: 1 },
        events: [{ kind: "resize", sequence: 1n, columns: 100, rows: 30 }],
      },
      [
        {
          sequence: "1",
          admissionId: "1",
          transaction: "1",
          sceneRevision: "1",
          rootEpoch: "1",
        },
      ],
    );
    expect(resizes).toEqual([]);
  });

  it("rejects native input when admission witnesses are missing or mismatched", async () => {
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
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
    const state = {
      routeBridge,
      pending: null,
      inputAdmissions: [],
      consumeInterrupts: false,
      suppressNativeResize: undefined,
      setPending: () => undefined,
    };
    const batch = {
      revision: { major: 0, minor: 1 },
      events: [nativeInputKey(1n)],
    } as const;

    await expect(routeNativeInput(state, batch)).rejects.toThrow(
      "native input arrived without a complete admission watermark",
    );
    await expect(
      routeNativeInput(state, batch, [
        {
          sequence: "2",
          admissionId: "1",
          transaction: "1",
          sceneRevision: "1",
          rootEpoch: "1",
        },
      ]),
    ).rejects.toThrow("native input admission sequence does not match its event");
  });

  it("enforces the native input admission budget before routing", () => {
    const session = new FakeNativeSession();
    const state = {
      session,
      routeBridge: null,
      pending: null,
      lastNativeCommit: null,
      inputAdmissions: [],
      maxAdmissions: 2,
      setPending: () => undefined,
      rejectPending: () => undefined,
    };
    for (const count of [-1, 3, 1.5, Number.NaN]) {
      expect(() => admitNativeInput(state, () => count)).toThrow(
        "native input admission count must be within 0..2",
      );
    }
    expect(admitNativeInput(state, () => 0)).toBeUndefined();
  });

  it("routes interleaved resize and signal records by their admission identifiers", async () => {
    const signals: string[] = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onSignal: (event) => {
        signals.push(event.signal);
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
    const session = new FakeNativeSession();
    session.feedAdmission = { count: 1, admissionId: "2" };
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    };
    let pending: PendingNativeInput | null = null;
    const setPending = (next: PendingNativeInput | null): void => {
      pending = next;
    };
    const feed = feedNativeInput(
      {
        session,
        routeBridge,
        pending: null,
        lastNativeCommit: commit,
        inputAdmissions: [],
        maxAdmissions: 8,
        setPending,
        rejectPending: (error: unknown): void => {
          throw error;
        },
      },
      Uint8Array.of(0x1b, 0x5b, 0x41),
    );
    const records: readonly NativeInputRecord[] = [
      {
        sequence: "1",
        routeGeneration: "native-source",
        event: { type: "resize", columns: 100, rows: 30, routeGeneration: "native-source" },
        target: null,
      },
      {
        sequence: "2",
        routeGeneration: "native-source",
        event: { type: "signal", signal: "interrupt", routeGeneration: "native-source" },
        target: null,
      },
    ];
    const admissions = records.map((record, index) => ({
      sequence: record.sequence,
      admissionId: String(index + 1),
      transaction: "1",
      sceneRevision: "1",
      rootEpoch: "1",
    }));
    await routeNativeInputRecords(
      {
        routeBridge,
        get pending() {
          return pending;
        },
        inputAdmissions: [],
        consumeInterrupts: false,
        suppressNativeResize: undefined,
        setPending,
      },
      records,
      admissions,
    );

    await expect(feed).resolves.toMatchObject({ events: [{ type: "signal" }] });
    expect(signals).toEqual(["interrupt"]);
    expect(pending).toBe(null);
  });
});
