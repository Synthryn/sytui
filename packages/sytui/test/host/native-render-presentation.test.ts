import { afterEach, describe, expect, it, vi } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import {
  executeTerminalRender,
  type TerminalRenderExecutionOptions,
} from "../../src/host/app-render-publication.ts";
import { CapabilityLedger } from "../../src/host/capability.ts";
import type { NodeHostWriteReceipt } from "../../src/host/host-node.ts";
import type { InputMouseEvent } from "../../src/host/input-types.ts";
import {
  InputInteractionHost,
  type InputInteractionArtifactSnapshot,
} from "../../src/host/interaction-host.ts";
import {
  createNativeInteractionRouteBridge,
  type NativeInteractionEvidence,
  type NativeInteractionRouteBridge,
} from "../../src/host/native-interaction-bridge.ts";
import {
  isNativeOutputAbortCancellation,
  nativeOutputAbortError,
} from "../../src/host/native-output.ts";
import {
  abortNativeRenderLayout,
  failNativeRenderLayout,
  observeNativeRootProjection,
  stageNativeRenderLayout,
  type NativeRenderLayoutDecision,
} from "../../src/host/render-publication-private.ts";
import { normalizeTerminalResourceProfile } from "../../src/host/resource-profile.ts";
import type { TerminalTransaction } from "../../src/spec/index.ts";
import { artifacts, evidence, identity } from "./native-interaction-fixtures.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

interface Cell {
  readonly column: number;
  readonly row: number;
}

/** A cell only the fixture's own geometry covers, and one only its native geometry covers. */
const OLD_ONLY: Cell = { column: 0, row: 0 };
const NEW_ONLY: Cell = { column: 12, row: 3 };
/** What `Scene.hits` reports while the fixture's own geometry routes, and once the native one does. */
const OLD_GEOMETRY = [1n, null];
const NEW_GEOMETRY = [null, 2n];

function mouse(action: InputMouseEvent["action"], at: Cell): InputMouseEvent {
  return {
    type: "mouse",
    action,
    button: action === "press" ? "primary" : "none",
    column: at.column,
    row: at.row,
    delta: 0,
    modifiers: [],
    routeGeneration: "0",
  };
}

function receipt(transaction: TerminalTransaction): NodeHostWriteReceipt {
  return {
    probeError: null,
    probeReadiness: "not-requested",
    session: {
      transactionId: transaction.transactionId,
      targetFrameId: transaction.targetFrameId,
      outcome: "completed",
      acceptedByteOffset: 0,
      baselineFrameId: null,
      recoveryState: "none",
      state: "active",
      writer: {
        transactionId: transaction.transactionId,
        outcome: "completed",
        acceptedByteOffset: 0,
        writerState: "idle",
        error: null,
      },
    },
  };
}

/** One host write of a native-only frame, held until the test presents or fails it. */
interface Delivery {
  readonly frame: string;
  readonly present: () => void;
  readonly fail: (cause: unknown) => void;
}

type Context = Parameters<typeof stageNativeRenderLayout>[1];

/**
 * A host whose terminal shows the fixture scene, and both sides of a native-only render of it:
 * the app's publication, and the test standing in for the native facade, which stages the
 * acknowledged layout and holds the host write until output is presented.
 */
interface Scene {
  readonly host: InputInteractionHost;
  readonly bridge: NativeInteractionRouteBridge;
  /** The snapshot the terminal shows before any render of this scene. */
  readonly presented: InputInteractionArtifactSnapshot | null;
  /** Native frame ids of the candidates the publication retired without presenting. */
  readonly retired: readonly string[];
  /** Native frame ids the host tried to write, in order. */
  readonly deliveries: readonly string[];
  readonly rendered: number;
  /** The native frame id of the candidate rendered last. */
  readonly frame: string;
  /**
   * Starts one publication, each candidate a new snapshot from `source`. Settles to the cause
   * the publication failed with, or to null once its frame is accepted.
   */
  readonly publish: (source?: () => InputInteractionArtifactSnapshot) => Promise<unknown>;
  /** The source snapshot of the candidate now waiting for its native layout. */
  readonly awaitingLayout: () => Promise<InputInteractionArtifactSnapshot>;
  /** The host write the publication is now blocked on. */
  readonly delivery: () => Promise<Delivery>;
  /** The native layout acknowledgement of the candidate rendered last, as the facade stages it. */
  readonly stage: (
    source: InputInteractionArtifactSnapshot,
    staged?: NativeInteractionEvidence,
    context?: Partial<Context>,
  ) => Promise<NativeRenderLayoutDecision | undefined>;
  /** Fails the publication's next lifecycle check after it prepares the projection of `source`. */
  readonly cancelOnceProjected: (source: InputInteractionArtifactSnapshot) => void;
  /** What a pointer would hit at [the old-only cell, the new-only cell]. */
  readonly hits: () => readonly (bigint | null)[];
  /** Routes a whole click through the host and reports the target its press resolved. */
  readonly click: (at: Cell) => bigint | null;
}

function presentedScene(): Scene {
  const hitTester = new HitTester();
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester,
  });
  expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
  const bridge = createNativeInteractionRouteBridge({ interaction: host, sessionGeneration: "1" });
  const presented = host.artifacts;
  let transaction = 0;
  let frame = 1;
  let cancelled = false;
  let rendered = 0;
  const retired: string[] = [];
  const deliveries: string[] = [];
  let prepared = Promise.withResolvers<InputInteractionArtifactSnapshot>();
  let delivering = Promise.withResolvers<Delivery>();
  const options: TerminalRenderExecutionOptions = {
    callbackOwner: {},
    assertLifecycle: () => {
      if (!cancelled) return;
      cancelled = false;
      throw new Error("render cancelled");
    },
    cancellation: () => new Error("render cancelled"),
    onCommitArtifacts: () => undefined,
    onReplaceCandidate: () => undefined,
    context: () => ({
      events: [],
      interaction: { ...host.snapshot, viewport: { columns: 80, rows: 24 } },
      previousFrame: null,
      reason: "refresh",
    }),
    createError: (_code, _expected, received) => new Error(received),
    interaction: host,
    lifecycleGeneration: 0,
    nextTransactionId: () => String(++transaction),
    onAcceptFrame: () => undefined,
    onFrameWritten: () => undefined,
    reason: "refresh",
    render: () => {
      throw new Error("no scene to render");
    },
    renderCancellation: () => null,
    recordCleanupFailure: () => undefined,
    resourceProfile: normalizeTerminalResourceProfile({
      profileId: "presentation-test",
      revision: "0.1",
      outputBytes: 1024,
      terminalOperations: 16,
      writeBoundaries: 16,
    }),
    sessionGeneration: "1",
    signal: new AbortController().signal,
    writeFrame: () => Promise.reject(new Error("a native-only scene writes no cell frame")),
    writeNativeOnly: (value) => {
      const written = Promise.withResolvers<NodeHostWriteReceipt>();
      deliveries.push(value.targetFrameId);
      delivering.resolve({
        frame: value.targetFrameId,
        present: () => written.resolve(receipt(value)),
        fail: (cause) => written.reject(cause),
      });
      return written.promise;
    },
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
  const hit = (at: Cell): bigint | null => {
    const result = hitTester.hitTest(at.column, at.row);
    if (!result.ok) throw new Error(result.error.remedy);
    return result.value?.targetId ?? null;
  };
  return {
    host,
    bridge,
    presented,
    retired,
    deliveries,
    get rendered(): number {
      return rendered;
    },
    get frame(): string {
      return String(frame);
    },
    publish(source = artifacts) {
      return executeTerminalRender({
        ...options,
        render: () => {
          rendered += 1;
          const snapshot = source();
          const nativeFrameId = String(++frame);
          return {
            nativeOnly: true,
            nativeFrameId,
            artifacts: snapshot,
            onPrepare: () => prepared.resolve(snapshot),
            onAbort: () => void retired.push(nativeFrameId),
          };
        },
      }).then(
        () => null,
        (cause: unknown) => cause,
      );
    },
    async awaitingLayout() {
      const source = await prepared.promise;
      prepared = Promise.withResolvers();
      return source;
    },
    async delivery() {
      const delivery = await delivering.promise;
      delivering = Promise.withResolvers();
      return delivery;
    },
    stage(source, staged = evidence(), context = {}) {
      return stageNativeRenderLayout(
        host,
        {
          sessionGeneration: "1",
          sceneRevision: "1",
          rootEpoch: "1",
          columns: 80,
          rows: 24,
          frame: String(frame),
          ...context,
        },
        source,
        staged,
      );
    },
    cancelOnceProjected(source) {
      const prepare = host.prepareArtifacts.bind(host);
      const spy = vi.spyOn(host, "prepareArtifacts").mockImplementation((snapshot, lease) => {
        if (snapshot === source) return prepare(snapshot, lease);
        spy.mockRestore();
        cancelled = true;
        return prepare(snapshot, lease);
      });
    },
    hits: () => [hit(OLD_ONLY), hit(NEW_ONLY)],
    click(at) {
      const pressed = host.dispatch(mouse("press", at));
      const released = host.dispatch(mouse("release", at));
      if (!pressed.ok) throw new Error(pressed.error.received[0] ?? pressed.error.code);
      if (!released.ok) throw new Error(released.error.received[0] ?? released.error.code);
      return pressed.value.targetId;
    },
  };
}

/** Hit testing, pointer routing and the committed snapshot are all still the presented frame's. */
function expectPresentedGeometry(scene: Scene): void {
  expect(scene.host.artifacts).toBe(scene.presented);
  expect(scene.hits()).toEqual(OLD_GEOMETRY);
  expect(scene.click(OLD_ONLY)).toBe(1n);
  expect(scene.click(NEW_ONLY)).toBeNull();
}

/** One more undisturbed frame of the fixture scene: rendered, staged, presented and committed. */
async function presentNext(scene: Scene): Promise<void> {
  const publication = scene.publish();
  const source = await scene.awaitingLayout();
  const staging = scene.stage(source);
  const delivery = await scene.delivery();
  const decision = await staging;
  expect(decision?.discard).toBe(false);
  delivery.present();
  decision?.complete();
  expect(await publication).toBeNull();
}

/** Stages the waiting frame, discards it, and returns what lets its publication settle. */
type Discard = (scene: Scene, source: InputInteractionArtifactSnapshot) => Promise<() => void>;

const cancelAfterProjection: Discard = async (scene, source) => {
  scene.cancelOnceProjected(source);
  const decision = await scene.stage(source);
  // The facade drops this frame's output on a discard decision: nothing reaches the terminal.
  expect(decision?.discard).toBe(true);
  expect(scene.deliveries).toEqual([]);
  return () => decision?.complete();
};

const abortBeforeDelivery: Discard = async (scene, source) => {
  const staging = scene.stage(source);
  abortNativeRenderLayout(source, scene.frame, 1n);
  const decision = await staging;
  expect(decision?.discard).toBe(true);
  const delivery = await scene.delivery();
  // Cancelling the root's output correlation is what fails the host write waiting on it.
  return () => {
    delivery.fail(nativeOutputAbortError(delivery.frame, "1"));
    decision?.complete();
  };
};

/** Native evidence of the fixture scene once its first target is gone. */
const secondOnly = (): NativeInteractionEvidence =>
  omitUndefined({
    ...evidence(),
    targets: [identity(2n)],
    hitRegions: evidence().hitRegions?.slice(1),
  });

/** The fixture evidence acknowledged under another commit stamp. */
function stamped(
  commit: Partial<NativeInteractionEvidence["commit"]>,
  head: Partial<NativeInteractionEvidence> = {},
): NativeInteractionEvidence {
  const staged = evidence();
  return { ...staged, ...head, commit: { ...staged.commit, ...commit } };
}

const hitRegionOf = (node: bigint, generation = 1n): NativeInteractionEvidence => ({
  ...evidence(),
  hitRegions: [
    {
      target: identity(node, generation),
      owner: identity(node, generation),
      rect: { column: 10, row: 1, width: 5, height: 3 },
    },
  ],
});

describe("native geometry of a frame the terminal has not presented", () => {
  afterEach(() => vi.restoreAllMocks());

  it("routes no pointer while presentation is blocked, and every pointer once it is done", async () => {
    const scene = presentedScene();
    const staged = evidence();
    const published = { ...staged, commit: { ...staged.commit } };
    const publication = scene.publish();
    const source = await scene.awaitingLayout();
    expectPresentedGeometry(scene);

    const staging = scene.stage(source, staged);
    const delivery = await scene.delivery();
    const decision = await staging;

    expect(decision?.discard).toBe(false);
    expectPresentedGeometry(scene);
    expect(scene.bridge.publish(published)).toMatchObject({
      ok: false,
      error: { received: ["renderer publication is in progress"] },
    });
    expectPresentedGeometry(scene);

    delivery.present();
    decision?.complete();
    expect(await publication).toBeNull();

    expect(scene.hits()).toEqual(NEW_GEOMETRY);
    expect(scene.click(OLD_ONLY)).toBeNull();
    expect(scene.click(NEW_ONLY)).toBe(2n);
    expect(scene.deliveries).toEqual(["2"]);

    const committed = scene.host.artifacts;
    const observation = observeNativeRootProjection(scene.bridge, published);
    expect(scene.bridge.publish(published)).toEqual({ ok: true, value: true });
    const projection = observation.finish();
    expect(projection?.before).toBe(committed);
    expect(projection?.installed).toBe(scene.host.artifacts);
    expect(scene.host.artifacts?.hitRegions).toBe(committed?.hitRegions);
    expect(scene.hits()).toEqual(NEW_GEOMETRY);
  });

  const discards: readonly (readonly [string, Discard])[] = [
    ["the render is cancelled after preparing its projection", cancelAfterProjection],
    ["its root is aborted before delivery", abortBeforeDelivery],
  ];

  it.each(discards)("keeps routing by the presented frame when %s", async (_name, discard) => {
    const scene = presentedScene();
    const publication = scene.publish();
    const source = await scene.awaitingLayout();

    const settle = await discard(scene, source);
    expectPresentedGeometry(scene);
    settle();

    expect(await publication).toBeInstanceOf(Error);
    expectPresentedGeometry(scene);
    expect(scene.bridge.evidenceRevision).toBeNull();
    expect(scene.retired).toEqual(["2"]);
    expect(scene.rendered).toBe(1);

    await presentNext(scene);
    expect(scene.hits()).toEqual(NEW_GEOMETRY);
  });

  it("reports an aborted root as an output cancellation", async () => {
    const scene = presentedScene();
    const publication = scene.publish();
    const settle = await abortBeforeDelivery(scene, await scene.awaitingLayout());
    settle();

    expect(isNativeOutputAbortCancellation(await publication)).toBe(true);
  });

  it("discards a staged frame that a held press invalidates and presents its replacement", async () => {
    const scene = presentedScene();
    const full = artifacts();
    const withoutFirst = (): InputInteractionArtifactSnapshot => ({
      ...full,
      focusOrder: [2n],
      focusScopes: [{ id: "root", nodeIds: [2n] }],
      hitRegions: full.hitRegions.slice(1),
      parents: full.parents.slice(1),
      targets: full.targets.slice(1),
    });
    expect(scene.host.dispatch(mouse("press", OLD_ONLY))).toMatchObject({
      ok: true,
      value: { targetId: 1n },
    });

    const publication = scene.publish(withoutFirst);
    const invalidated = await scene.stage(await scene.awaitingLayout(), secondOnly());

    expect(invalidated?.discard).toBe(true);
    expect(scene.host.artifacts).toBe(scene.presented);
    expect(scene.hits()).toEqual(OLD_GEOMETRY);
    invalidated?.complete();

    const replacement = await scene.awaitingLayout();
    expect(scene.retired).toEqual(["2"]);
    const staging = scene.stage(replacement, secondOnly());
    const delivery = await scene.delivery();
    const decision = await staging;
    expect(decision?.discard).toBe(false);
    expect(scene.host.artifacts).toBe(scene.presented);
    expect(scene.hits()).toEqual(OLD_GEOMETRY);

    delivery.present();
    decision?.complete();
    expect(await publication).toBeNull();

    expect(scene.deliveries).toEqual(["3"]);
    expect(scene.hits()).toEqual(NEW_GEOMETRY);
    expect(scene.host.artifacts?.targets.map((entry) => entry.nodeId)).toEqual([2n]);
  });
});

describe("a staged native layout that does not belong to its render", () => {
  type Staging = (
    scene: Scene,
    source: InputInteractionArtifactSnapshot,
  ) => Promise<NativeRenderLayoutDecision | undefined>;
  const mismatches: readonly (readonly [string, Staging])[] = [
    [
      "a hit region of a node outside the scene",
      (scene, source) => scene.stage(source, hitRegionOf(9n)),
    ],
    [
      "a hit region of a retired node generation",
      (scene, source) => scene.stage(source, hitRegionOf(2n, 2n)),
    ],
    [
      "another session generation",
      (scene, source) =>
        scene.stage(source, stamped({ sessionGeneration: "2" }, { sessionGeneration: "2" })),
    ],
    [
      "another scene revision",
      (scene, source) =>
        scene.stage(source, stamped({ sceneRevision: "2" }, { sceneRevision: "2" })),
    ],
    ["another root epoch", (scene, source) => scene.stage(source, evidence(), { rootEpoch: "2" })],
    [
      "another viewport width",
      (scene, source) => scene.stage(source, stamped({ viewport: { columns: 81, rows: 24 } })),
    ],
    [
      "another viewport height",
      (scene, source) => scene.stage(source, stamped({ viewport: { columns: 80, rows: 25 } })),
    ],
    ["another frame", (scene, source) => scene.stage(source, evidence(), { frame: "9" })],
    ["another scene snapshot", (scene) => scene.stage(artifacts())],
  ];

  it.each(mismatches)(
    "fails the render once and keeps the presented geometry: %s",
    async (_name, stage) => {
      const scene = presentedScene();
      const publication = scene.publish();
      const source = await scene.awaitingLayout();

      const refusal = await stage(scene, source).then(
        () => null,
        (cause: unknown) => {
          // The facade reports a layout it could not stage to the render waiting on it.
          failNativeRenderLayout(scene.host, cause);
          return cause;
        },
      );

      expect(refusal).toBeInstanceOf(Error);
      expect(await publication).toBe(refusal);
      expect(scene.deliveries).toEqual([]);
      expect(scene.rendered).toBe(1);
      expect(scene.retired).toEqual(["2"]);
      expectPresentedGeometry(scene);

      await presentNext(scene);
      expect(scene.hits()).toEqual(NEW_GEOMETRY);
    },
  );
});
