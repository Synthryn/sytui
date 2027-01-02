import type { AbsoluteArtifactSnapshot } from "../src/host/absolute-artifacts.ts";
import { describe, expect, it, vi } from "vitest";

import {
  InputInteractionHost,
  type NativeAppliedCommit,
  type NativeInputAdmission,
  type NativeInputRecord,
  type NativeHitTestReceipt,
  type NativeTargetBinding,
  type NodeTerminalNativeInputIngress,
  type NodeTerminalNativeInputResult,
} from "../src/host/index.ts";
import { attachNativeRecordHitTest } from "../src/host/native-input-publication-private.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import { createElement, type ReactNode } from "react";
import {
  attachNativeFacade,
  createNativeFacadeBridge,
  trackNativeRoot,
} from "../src/native-facade.ts";
import type { SytuiApp } from "../src/facade-types.ts";
import { directSource, appFixture, renderContext } from "./native-facade-fixtures.ts";
import { requireNativeIngress, FakeNativeSession, element } from "./native-facade-fake-session.ts";

function required<Value>(value: Value | null | undefined, message: string): Value {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}

function requireInputResult(
  value: void | NodeTerminalNativeInputResult,
): NodeTerminalNativeInputResult {
  if (value === undefined) throw new Error("native input admission returned no result");
  return value;
}

function withButtonHitRegion(artifacts: AbsoluteArtifactSnapshot): AbsoluteArtifactSnapshot {
  const target = required(artifacts.targets[0], "rendered button target missing");
  if (artifacts.hitRegions.some((region) => region.targetId === target.nodeId)) return artifacts;
  return Object.freeze({
    ...artifacts,
    hitRegions: Object.freeze([
      ...artifacts.hitRegions,
      Object.freeze({
        targetId: target.nodeId,
        ownerId: target.nodeId,
        rect: Object.freeze({ column: 0, row: 0, width: 1, height: 1 }),
        layer: "content" as const,
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto" as const,
      }),
    ]),
  });
}

type RecordFixtureFactory = (
  applied: NativeAppliedCommit,
  binding: NativeTargetBinding | undefined,
  sequence: string,
  admissionId: string,
) => Readonly<{
  readonly event: NativeInputRecord["event"];
  readonly target: NativeInputRecord["target"];
  readonly hitTest?: NativeHitTestReceipt;
}>;

class ControlledInputSession extends FakeNativeSession {
  recordFactory: RecordFixtureFactory | null = null;
  nextAdmissionWatermark: Pick<
    NativeInputAdmission,
    "transaction" | "sceneRevision" | "rootEpoch"
  > | null = null;
  /** The engine refuses the next commit because a newer one is already on the screen. */
  refuseNextCommit = false;
  #refusedCommit: string | null = null;
  #sequence = 0;
  #drainWaiters: Array<() => void> = [];
  #drain: Readonly<{
    readonly events: readonly NativeInputRecord[];
    readonly admissions: readonly NativeInputAdmission[];
  }> | null = null;

  override drainEvents(maximum: number) {
    const events = super.drainEvents(maximum);
    const refused = this.refuseNextCommit ? events[0] : undefined;
    if (refused === undefined) return events;
    this.refuseNextCommit = false;
    this.#refusedCommit = refused.transaction;
    throw new Error("native commit is stale after a newer commit was applied");
  }

  override failedCommitTransaction(): string | null {
    const refused = this.#refusedCommit;
    this.#refusedCommit = null;
    return refused ?? super.failedCommitTransaction();
  }

  override feedInputWithAdmission(bytes: Uint8Array) {
    this.fedInput.push(new Uint8Array(bytes));
    const applied = this.lastAppliedCommit();
    if (applied === null) throw new Error("native commit missing");
    const sequence = String(++this.#sequence);
    const admissionId = `read-${sequence}`;
    const binding = this.contexts.at(-1)?.targetBindings?.[0];
    const fixture = this.recordFactory?.(applied, binding, sequence, admissionId);
    this.recordFactory = null;
    const record: NativeInputRecord = {
      sequence,
      routeGeneration: "native-source",
      event:
        fixture?.event ??
        ({ type: "key", key: "x", modifiers: [], routeGeneration: "native-source" } as const),
      target:
        fixture !== undefined
          ? fixture.target
          : binding === undefined
            ? null
            : {
                session: applied.sessionGeneration,
                node: binding.publicNode,
                generation: binding.generation,
              },
    };
    if (fixture?.hitTest !== undefined) attachNativeRecordHitTest(record, fixture.hitTest);
    const admissionWatermark = this.nextAdmissionWatermark ?? applied;
    this.nextAdmissionWatermark = null;
    this.#drain = {
      events: [record],
      admissions: [
        {
          sequence,
          admissionId,
          transaction: admissionWatermark.transaction,
          sceneRevision: admissionWatermark.sceneRevision,
          rootEpoch: admissionWatermark.rootEpoch,
        },
      ],
    };
    this.enqueueInput(Uint8Array.of(1));
    return { count: 1, admissionId };
  }

  override drainInputEventsWithProvenance(maximum: number) {
    super.drainInputEvents(maximum);
    const drain = this.#drain;
    this.#drain = null;
    this.#drainWaiters.shift()?.();
    return {
      bytes: new Uint8Array(),
      events: drain?.events ?? [],
      admissions: drain?.admissions ?? [],
    };
  }

  queueRecords(
    records: readonly NativeInputRecord[],
    admissions: readonly NativeInputAdmission[],
  ): void {
    this.#drain = { events: records, admissions };
    this.enqueueInput(Uint8Array.of(1));
  }

  waitForNextDrain(): Promise<void> {
    const barrier = Promise.withResolvers<void>();
    this.#drainWaiters.push(barrier.resolve);
    return barrier.promise;
  }
}

/** A focusable pressable view; a new key remounts it, so every generation is a new native target. */
function buttonTree(generation: number): ReactNode {
  return createElement(
    "view",
    { key: generation, tabIndex: 0, onPress: () => undefined },
    createElement("text", null, "button"),
  );
}

type TrackedRoot = ReturnType<typeof trackNativeRoot>;
type TrackedOutput = ReturnType<TrackedRoot["renderRoot"]>;

async function createPublicationFixture(onKey: (key: string) => void | Promise<void>): Promise<
  Readonly<{
    readonly bridge: ReturnType<typeof createNativeFacadeBridge>;
    readonly ingress: () => NodeTerminalNativeInputIngress;
    readonly interaction: InputInteractionHost;
    readonly renderButton: (generation: number) => TrackedOutput;
    readonly session: ControlledInputSession;
  }>
> {
  const interaction = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onKeyAsync: async (event) => {
      await onKey(event.key);
      return true;
    },
  });
  const direct = directSource({ current: null }, buttonTree(1));
  await direct.ready;
  let tree = buttonTree(1);
  const tracked = trackNativeRoot(() => {
    const output = direct.render(tree);
    const artifacts = output.artifacts;
    const committedArtifacts = artifacts === undefined ? undefined : withButtonHitRegion(artifacts);
    return {
      ...output,
      ...(committedArtifacts === undefined ? {} : { artifacts: committedArtifacts }),
      onCommit: (): void => {
        if (committedArtifacts === undefined)
          throw new Error("render output has no interaction artifacts");
        const replaced = interaction.replaceArtifacts(committedArtifacts);
        if (!replaced.ok) throw new Error(replaced.error.code);
        output.onCommit?.();
      },
    };
  });
  const renderButton = (generation: number): TrackedOutput => {
    tree = buttonTree(generation);
    return tracked.renderRoot(element, renderContext);
  };
  // A running host renders the first frame once the facade listens.
  let started = false;
  const rootCommitSource = {
    ...tracked,
    subscribe: (next: Parameters<typeof tracked.subscribe>[0]) => {
      const unsubscribe = tracked.subscribe(next);
      if (!started) {
        started = true;
        const first = renderButton(1);
        if (first.artifacts === undefined) throw new Error("initial render has no artifacts");
        first.onPrepare?.();
        first.onCommit?.();
      }
      return unsubscribe;
    },
  };

  const session = new ControlledInputSession();
  let inputIngress: NodeTerminalNativeInputIngress | null = null;
  const bridge = createNativeFacadeBridge({
    ...direct,
    viewport: { columns: 80, rows: 24 },
    rootCommitSource,
    interaction,
    motionAuthoring: {
      compile: (input) => ({
        policy: input.policy ?? "full",
        transitions: [],
        keyframes: [],
        animations: [],
        diagnostics: [],
      }),
    },
    sessionFactory: () => session,
    inputIngressHost: {
      attachNativeInputIngress: (next) => {
        inputIngress = next;
        return () => {
          inputIngress = null;
        };
      },
    },
  });
  return {
    bridge,
    ingress: () => requireNativeIngress(inputIngress),
    interaction,
    renderButton,
    session,
  };
}

describe("native facade input publication ordering", () => {
  it("routes a captured target and hit receipt once after matching publication", async () => {
    const keys: string[] = [];
    const fixture = await createPublicationFixture((key) => {
      keys.push(key);
    });
    const dispatch = vi.spyOn(fixture.interaction, "dispatchAsync");
    await fixture.bridge.start();

    const next = fixture.renderButton(2);
    const artifacts = required(next.artifacts, "next render has no artifacts");
    const nextTarget = required(artifacts.targets[0], "next render has no target");
    next.onPrepare?.();
    await fixture.bridge.whenIdle();
    required(fixture.session.lastAppliedCommit(), "next native commit missing");
    required(
      fixture.session.contexts
        .at(-1)
        ?.targetBindings?.find((candidate) => candidate.publicNode === String(nextTarget.nodeId)),
      "native target binding missing",
    );
    const region = required(
      artifacts.hitRegions.find((candidate) => candidate.targetId === nextTarget.nodeId),
      "native hit region missing",
    );
    const drained = fixture.session.waitForNextDrain();
    fixture.session.recordFactory = (commit, targetBinding, sequence, admissionId) => {
      const boundTarget = required(targetBinding, "native target binding missing");
      const target = {
        session: commit.sessionGeneration,
        node: boundTarget.publicNode,
        generation: boundTarget.generation,
      };
      const column = region.rect.column;
      const row = region.rect.row;
      return {
        event: {
          type: "mouse",
          action: "move",
          button: "none",
          column,
          row,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-source",
        },
        target,
        hitTest: {
          sequence,
          admissionId,
          transaction: commit.transaction,
          sessionGeneration: commit.sessionGeneration,
          sceneRevision: commit.sceneRevision,
          rootEpoch: commit.rootEpoch,
          pointerId: "1",
          target,
          owner: target,
          column,
          row,
          visibleRect: region.rect,
          layer: region.layer,
          paintOrder: region.paintOrder,
          captured: false,
          selectionStartAllowed: true,
        },
      };
    };
    const input = fixture.ingress().feedInput(Uint8Array.of(0x1b));
    await drained;

    next.onCommit?.();
    const result = requireInputResult(await input);
    await fixture.bridge.whenIdle();

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(result.receipts).toHaveLength(1);
    expect(required(result.receipts[0], "native input receipt missing").targetId).toBe(
      nextTarget.nodeId,
    );
    expect(keys).toEqual([]);
    await fixture.bridge.dispose();
  });

  it("lets an async public input handler await repaint without joining itself", async () => {
    const entered = Promise.withResolvers<void>();
    const repainted = Promise.withResolvers<void>();
    let app: SytuiApp<unknown> | null = null;
    const fixture = await createPublicationFixture(async (_key) => {
      entered.resolve();
      await required(app, "public app missing").invalidate();
      repainted.resolve();
    });
    app = attachNativeFacade(appFixture("closed").app, fixture.bridge);
    await fixture.bridge.start();

    const next = fixture.renderButton(2);
    next.onPrepare?.();
    await fixture.bridge.whenIdle();
    const drained = fixture.session.waitForNextDrain();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    await drained;
    next.onCommit?.();

    await entered.promise;
    await repainted.promise;
    expect(requireInputResult(await input).receipts).toHaveLength(1);
    await fixture.bridge.whenIdle();
    await fixture.bridge.dispose();
  });

  it("external idle joins a blocked handler and its native reconciliation", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const fixture = await createPublicationFixture(async () => {
      entered.resolve();
      await release.promise;
    });
    await fixture.bridge.start();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    await entered.promise;
    let idleSettled = false;
    const idle = fixture.bridge.whenIdle().then(() => {
      idleSettled = true;
      return undefined;
    });
    const next = fixture.renderButton(2);
    next.onPrepare?.();
    await fixture.bridge.flush();
    next.onCommit?.();
    expect(idleSettled).toBe(false);
    release.resolve();
    await input;
    await idle;
    expect(idleSettled).toBe(true);
    expect(fixture.session.contexts.at(-1)?.targetBindings?.[0]?.publicNode).toBe(
      String(required(next.artifacts?.targets[0], "next render has no target").nodeId),
    );
    await fixture.bridge.dispose();
  });

  it("rejects public callback self-idle with a remedy but keeps repaint usable", async () => {
    let app: SytuiApp<unknown> | null = null;
    const fixture = await createPublicationFixture(async () => {
      await expect(required(app, "public app missing").whenIdle()).rejects.toThrow(
        "await whenIdle outside the input callback",
      );
      await required(app, "public app missing").invalidate();
    });
    app = attachNativeFacade(appFixture("closed").app, fixture.bridge);
    await fixture.bridge.start();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    expect(requireInputResult(await input).receipts).toHaveLength(1);
    expect(fixture.bridge.lastError).toBeNull();
    await fixture.bridge.whenIdle();
    await fixture.bridge.dispose();
  });

  it("rejects an older admission instead of waiting or replaying it", async () => {
    const keys: string[] = [];
    const fixture = await createPublicationFixture((key) => {
      keys.push(key);
    });
    await fixture.bridge.start();
    const previous = required(fixture.session.lastAppliedCommit(), "initial native commit missing");
    const next = fixture.renderButton(2);
    next.onPrepare?.();
    await fixture.bridge.whenIdle();
    next.onCommit?.();
    await fixture.bridge.whenIdle();

    fixture.session.nextAdmissionWatermark = {
      transaction: previous.transaction,
      sceneRevision: previous.sceneRevision,
      rootEpoch: previous.rootEpoch,
    };
    const drained = fixture.session.waitForNextDrain();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    await drained;
    const result = requireInputResult(await input);

    expect(result.receipts).toEqual([]);
    expect(keys).toEqual([]);
    await fixture.bridge.dispose();
  });

  it("keeps the active read and delivers the key behind it when a queued root aborts", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const keys: string[] = [];
    const fixture = await createPublicationFixture(async (key) => {
      keys.push(key);
      entered.resolve();
      await release.promise;
    });
    await fixture.bridge.start();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    await entered.promise;
    const next = fixture.renderButton(2);
    next.onPrepare?.();
    await fixture.bridge.flush();
    const applied = required(fixture.session.lastAppliedCommit(), "prepared native commit missing");
    const drained = fixture.session.waitForNextDrain();
    fixture.session.queueRecords(
      [
        {
          sequence: "2",
          routeGeneration: "native-source",
          event: { type: "key", key: "other", modifiers: [], routeGeneration: "native-source" },
          target: null,
        },
      ],
      [
        {
          sequence: "2",
          admissionId: "other-read",
          transaction: applied.transaction,
          sceneRevision: applied.sceneRevision,
          rootEpoch: applied.rootEpoch,
        },
      ],
    );
    await drained;
    next.onAbort?.();
    release.resolve();
    expect(requireInputResult(await input).receipts).toHaveLength(1);
    await fixture.bridge.whenIdle();
    expect(keys).toEqual(["x", "other"]);
    await fixture.bridge.dispose();
  });

  it("delivers a key that waits for a frame which is given up, without another frame", async () => {
    const keys: string[] = [];
    const fixture = await createPublicationFixture((key) => {
      keys.push(key);
    });
    await fixture.bridge.start();
    const next = fixture.renderButton(1);
    next.onPrepare?.();
    await fixture.bridge.whenIdle();

    const drained = fixture.session.waitForNextDrain();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    await drained;
    expect(keys).toEqual([]);
    next.onAbort?.();

    expect(requireInputResult(await input).receipts).toHaveLength(1);
    expect(keys).toEqual(["x"]);
    await fixture.bridge.whenIdle();
    expect(fixture.bridge.lastError).toBeNull();
    await fixture.bridge.dispose();
  });

  it("delivers a key read under a given-up frame that is still on the terminal", async () => {
    const keys: string[] = [];
    const fixture = await createPublicationFixture((key) => {
      keys.push(key);
    });
    await fixture.bridge.start();
    const next = fixture.renderButton(1);
    next.onPrepare?.();
    await fixture.bridge.whenIdle();
    next.onAbort?.();

    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    expect(requireInputResult(await input).receipts).toHaveLength(1);
    expect(keys).toEqual(["x"]);
    await fixture.bridge.dispose();
  });

  it("goes on when the control a waiting key was meant for is gone", async () => {
    const keys: string[] = [];
    const fixture = await createPublicationFixture((key) => {
      keys.push(key);
    });
    await fixture.bridge.start();
    const next = fixture.renderButton(1);
    next.onPrepare?.();
    await fixture.bridge.whenIdle();
    const previous = required(fixture.session.lastAppliedCommit(), "native commit missing");
    const drained = fixture.session.waitForNextDrain();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    await drained;
    // The same step gives the frame up and publishes one with another control in its place.
    next.onAbort?.();
    const replacement = fixture.renderButton(2);
    replacement.onPrepare?.();
    await fixture.bridge.flush();
    replacement.onCommit?.();
    requireInputResult(await input);
    await fixture.bridge.whenIdle();

    expect(fixture.session.lastAppliedCommit()?.transaction).not.toBe(previous.transaction);
    expect(fixture.bridge.lastError).toBeNull();
    const later = fixture.ingress().feedInput(Uint8Array.of(0x78));
    expect(requireInputResult(await later).receipts).toHaveLength(1);
    expect(keys.at(-1)).toBe("x");
    await fixture.bridge.dispose();
  });

  it.each([
    ["is refused as stale", (session: ControlledInputSession) => (session.refuseNextCommit = true)],
    [
      "fails and is sent again",
      (session: ControlledInputSession) => (session.failNextDrainWithRecovery = true),
    ],
  ])("keeps a waiting key when a later frame %s", async (_name, arrange) => {
    const keys: string[] = [];
    const fixture = await createPublicationFixture((key) => {
      keys.push(key);
    });
    await fixture.bridge.start();
    const next = fixture.renderButton(1);
    next.onPrepare?.();
    await fixture.bridge.whenIdle();
    const drained = fixture.session.waitForNextDrain();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    await drained;

    arrange(fixture.session);
    for (const frame of [fixture.renderButton(1), fixture.renderButton(1)]) {
      frame.onPrepare?.();
      await fixture.bridge.flush();
      frame.onCommit?.();
    }

    expect(requireInputResult(await input).receipts).toHaveLength(1);
    expect(keys).toEqual(["x"]);
    await fixture.bridge.dispose();
  });

  it("rejects a waiting input on disposal without replay", async () => {
    const keys: string[] = [];
    const fixture = await createPublicationFixture((key) => {
      keys.push(key);
    });
    await fixture.bridge.start();
    const next = fixture.renderButton(2);
    next.onPrepare?.();
    await fixture.bridge.whenIdle();

    const drained = fixture.session.waitForNextDrain();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    await drained;
    await fixture.bridge.dispose();

    await expect(input).rejects.toThrow("native facade bridge disposed");
    next.onCommit?.();
    expect(keys).toEqual([]);
  });

  it("surfaces failures from a deferred interaction route", async () => {
    const fixture = await createPublicationFixture(() => {
      throw new Error("input handler failed");
    });
    await fixture.bridge.start();
    const next = fixture.renderButton(2);
    next.onPrepare?.();
    await fixture.bridge.whenIdle();

    const drained = fixture.session.waitForNextDrain();
    const input = fixture.ingress().feedInput(Uint8Array.of(0x78));
    await drained;
    next.onCommit?.();

    await expect(input).rejects.toBeInstanceOf(Error);
    await expect(fixture.bridge.waitForFailure()).rejects.toBeInstanceOf(Error);
    await fixture.bridge.dispose();
  });
});
