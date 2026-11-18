import { createElement } from "react";
import { createTestFrameSource } from "../support/host-source.ts";
import { NativeFacadeRuntime } from "../../src/native-facade-construction.ts";
import { NativeFacadeCapabilities } from "../../src/native-facade-capabilities.ts";
import { SelectionPaintCoordinator } from "../../src/selection-paint.ts";
import {
  publishAcknowledgedNativeCommit,
  flushPendingNativePublicationsForEpoch,
} from "../../src/native-facade-publication.ts";
import type { RootPublicationContext } from "../../src/native-facade-root-apply.ts";
import type { NativeRootCommit } from "../../src/native-root.ts";
import { directSource } from "../native-facade-fixtures.ts";
import { FramedFakeNativeSession, element } from "../native-facade-fake-session.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { type InteractionResult } from "../../src/core/interaction-shared.ts";
import {
  TerminalInputDecoder,
  ModeLeaseManager,
  SerializedWriter,
  TerminalSession,
  NodeTerminalHost,
  CapabilityLedger,
  ProbeBroker,
  POSIX_TTY_ADAPTER,
  createFacadeInteractionHost,
  createTerminalApp,
  type NativeAppliedCommit,
  type NativeCommitContext,
  NativeInteractionRouteBridge,
  type NativeInteractionEvidence,
  type InputInteractionHost,
  type InputInteractionPublicationLease,
  type InputInteractionHostOptions,
  type InputInteractionReceipt,
  type InputEvent,
} from "../../src/host/index.ts";
import {
  type NativeRootProjectionReceipt,
  shouldRenderTerminalInput,
  markTerminalPresentationAttempt,
  retireTerminalPresentationLease,
  type RenderPublicationAttempt,
} from "../../src/host/render-publication-private.ts";
import { artifacts, evidence, identity } from "./native-interaction-fixtures.ts";

import { createNativeOutputTransaction } from "../../src/host/native-frame-transaction.ts";
import { acceptedPlatformRoute, resource } from "./app-fixture.ts";

export function sessionFixture(): Readonly<{ session: TerminalSession; writes: number[] }> {
  const writes: number[] = [];
  const session = new TerminalSession({
    parser: new TerminalInputDecoder({ routeGeneration: "1" }),
    writer: new SerializedWriter({
      write: (bytes, offset) => {
        writes.push(...bytes.subarray(offset));
        return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
      },
    }),
    modes: new ModeLeaseManager({ read: () => "disabled", set: () => undefined }),
    routeGeneration: "1",
    surfaceId: "selection-presentation-test",
  });
  return { session, writes };
}

export const watermark = (transaction: string) => ({ transaction, frame: "1", rootEpoch: "1" });

export function currentRoute(owner: Readonly<{ active: boolean }>): () => string {
  return () => {
    if (!owner.active) throw new Error("paint owner revoked");
    return "1";
  };
}

export function modalEvidence(transaction: string): NativeInteractionEvidence {
  const value = evidence();
  const placements = ["1", "2"].map((node, index) => {
    const rect = { column: index * 9 + 1, row: 1, width: 5, height: 3 };
    return {
      node,
      generation: "1",
      owner: null,
      nativeNode: node,
      nativeOwner: null,
      rect,
      contentRect: rect,
      clippedRect: null,
      scrollExtent: { width: 5, height: 3 },
      scrollOffset: { columns: 0, rows: 0 },
      visible: true,
      isOverlay: index === 1,
      zIndex: index,
      sourceOrder: index,
      modalScope: index === 1 ? { node: "2", generation: "1", nativeNode: "2" } : null,
    };
  });
  return {
    ...value,
    hitRegions: [
      {
        target: identity(1n),
        owner: identity(1n),
        rect: placements[0]?.rect ?? { column: 1, row: 1, width: 5, height: 3 },
        layer: "content",
        visible: true,
      },
      {
        target: identity(2n),
        owner: identity(2n),
        rect: placements[1]?.rect ?? { column: 10, row: 1, width: 5, height: 3 },
        layer: "modal",
        visible: true,
      },
    ],
    commit: {
      ...value.commit,
      transaction,
      geometry: {
        geometryHash: "same-geometry",
        witness: {
          transaction,
          sessionGeneration: "1",
          sceneRevision: "1",
          rootEpoch: "1",
          columns: 80,
          rows: 24,
        },
        placements,
        hitRegions: placements.map((placement, index) => ({
          target: { node: placement.node, nativeNode: placement.node, generation: "1" },
          owner: { node: placement.node, nativeNode: placement.node, generation: "1" },
          rect: placement.rect,
          clipRect: null,
          ownerSpan: null,
          scrollOffset: { columns: 0, rows: 0 },
          visible: true,
          paintOrder: index,
          modalScope: placement.modalScope,
        })),
      },
    },
  };
}

export async function modalBridge(onKeyAsync?: InputInteractionHostOptions["onKeyAsync"]): Promise<
  Readonly<{
    host: InputInteractionHost;
    bridge: NativeInteractionRouteBridge;
    focus: FocusManager;
    modalScopeId: string;
  }>
> {
  const focus = new FocusManager();
  const host = createFacadeInteractionHost({
    focus,
    ...(onKeyAsync === undefined ? {} : { onKeyAsync }),
  });
  let bridge: NativeInteractionRouteBridge | null = null;
  try {
    const semantic = artifacts();
    const modal = {
      ...semantic,
      targets: semantic.targets.map((target) =>
        target.nodeId === 2n ? { ...target, layer: "modal" as const } : target,
      ),
      focusScopes: [
        { id: "root", nodeIds: [1n] },
        { id: "dialog", nodeIds: [2n], modal: true, parentId: "root", invokerId: 1n },
      ],
    };
    const replaced = host.replaceArtifacts(modal);
    if (!replaced.ok) throw new Error(replaced.error.remedy);
    bridge = new NativeInteractionRouteBridge({
      interaction: host,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    const published = bridge.publish(modalEvidence("1"));
    if (!published.ok) throw new Error(published.error.remedy);
    const modalScope = host.artifacts?.focusScopes.find(
      (scope) => scope.modal === true && scope.nodeIds.includes(2n),
    );
    if (
      modalScope === undefined ||
      !focus.state.modalScopeIds.includes(modalScope.id) ||
      focus.state.activeScopeId !== modalScope.id ||
      focus.state.focusedNodeId !== 2n
    )
      throw new Error("native projection did not retain the active modal target");
    return { host, bridge, focus, modalScopeId: modalScope.id };
  } catch (cause: unknown) {
    bridge?.close();
    const results = await Promise.allSettled([bridge?.whenClosed(), host.close()]);
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );
    if (failures.length > 0)
      throw new AggregateError([cause, ...failures], "modal fixture setup and cleanup failed", {
        cause,
      });
    throw cause;
  }
}

export function preparePaintLease(host: InputInteractionHost): Readonly<{
  attempt: RenderPublicationAttempt;
  lease: InputInteractionPublicationLease;
  release: () => void;
}> {
  const acquired = host.acquirePublicationLease();
  if (!acquired.ok) throw new Error(acquired.error.remedy);
  const lease = acquired.value;
  const attempt: RenderPublicationAttempt = {
    attempt: {},
    hostWriteTransactionId: "paint-1",
    targetFrameId: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    viewport: { columns: 80, rows: 24 },
    sourceArtifacts: host.artifacts,
  };
  markTerminalPresentationAttempt(attempt, host, lease, new AbortController().signal);
  return {
    attempt,
    lease,
    release: () => {
      retireTerminalPresentationLease(lease);
      const released = host.releasePublicationLease(lease);
      if (!released.ok) throw new Error(released.error.remedy);
    },
  };
}

export function installedProjectionReceipt(
  receipt: NativeRootProjectionReceipt | undefined,
): NativeRootProjectionReceipt {
  if (receipt === undefined)
    throw new Error("ordinary native projection did not produce an installation receipt");
  return receipt;
}

export function assertOwner(owner: Readonly<{ active: boolean }>): () => void {
  return () => {
    if (!owner.active) throw new Error("paint owner changed");
  };
}

export function queuedHostFixture(): Readonly<{
  host: NodeTerminalHost;
  session: TerminalSession;
  writes: number[];
  entered: PromiseWithResolvers<void>;
  release: PromiseWithResolvers<void>;
}> {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const writes: number[] = [];
  const session = new TerminalSession({
    parser: new TerminalInputDecoder({ routeGeneration: "1" }),
    writer: new SerializedWriter({
      write: async (bytes, offset) => {
        if (bytes[0] === 88) {
          entered.resolve();
          await release.promise;
        }
        writes.push(...bytes.subarray(offset));
        return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
      },
    }),
    modes: new ModeLeaseManager({ read: () => "disabled", set: () => undefined }),
    routeGeneration: "1",
    surfaceId: "queued-selection-presentation-test",
  });
  const route = acceptedPlatformRoute().route;
  const capabilities = new CapabilityLedger({
    route: route.routeId,
    routeGeneration: route.routeGeneration,
  });
  const probes = new ProbeBroker({
    ledger: capabilities,
    parserLeases: { acquire: (context) => ({ ...context, release: () => undefined }) },
    querySink: { send: () => undefined },
  });
  const host = new NodeTerminalHost({
    adapter: POSIX_TTY_ADAPTER,
    route: {
      kind: "posix-tty",
      adapterVersion: "0.1",
      configurationRevision: "0.1",
      route,
      profile: { kind: "posix-tty", revision: "0.1", terminfoProfile: "xterm-256color" },
    },
    capabilities,
    probes,
    session,
    clock: { now: () => 0 },
    teardown: {
      scheduler: {
        schedule: () => ({ expired: new Promise<void>(() => undefined), cancel: () => undefined }),
      },
      timeoutMs: 100,
    },
    handle: {
      open: () => ({ outcome: "opened" }),
      read: () => ({ outcome: "eof" }),
      close: () => ({ outcome: "closed" }),
    },
  });
  host.enableNativeOutputAuthority();
  host.attachNativeOutputAuthority(() => {
    host.markNativeOutputReady();
    host.acknowledgeNativeOutput(watermark("1"));
  });
  return { host, session, writes, entered, release };
}

export function hostTransaction(
  host: NodeTerminalHost,
  transactionId: string,
): ReturnType<typeof createNativeOutputTransaction> {
  const accepted = host.snapshot.acceptedRoute;
  if (accepted === null) throw new Error("test host route was not opened");
  return createNativeOutputTransaction({
    transactionId,
    targetFrameId: "1",
    routeEvidence: accepted.route,
    capabilitySnapshot: host.snapshot.capabilities.capabilities,
    resourceProfile: resource(),
    modeEpoch: host.snapshot.session.mode.epoch,
  });
}

export async function startQueuedHost(host: NodeTerminalHost): Promise<void> {
  await host.open();
  host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "1" });
  await host.writeNativeOnly(hostTransaction(host, "1"));
}

export function selectedReceipt(event: InputEvent): InputInteractionReceipt {
  return {
    event,
    command: null,
    handled: true,
    keyboard: null,
    pointer: null,
    route: "keyboard",
    targetId: null,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  };
}

export const currentSelectionOwner = (): boolean => true;

export function requiredReceipt(
  result: InteractionResult<InputInteractionReceipt>,
): InputInteractionReceipt {
  if (!result.ok) throw new Error(result.error.remedy);
  return result.value;
}

export const noReentry = (): void => undefined;

export type SelectionFixtureCleanup = () => void | Promise<void>;

export async function disposeSelectionFixture(cleanup: SelectionFixtureCleanup[]): Promise<void> {
  const failures: unknown[] = [];
  let dispose = cleanup.pop();
  while (dispose !== undefined) {
    try {
      await dispose();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    dispose = cleanup.pop();
  }
  if (failures.length > 0) throw new AggregateError(failures, "selection fixture cleanup failed");
}

export async function projectedSelectionFixture(
  order: "accepted-first" | "projected-first" | "ack-before-accept",
  onFrame?: () => void,
  onLifecycle?: (interaction: InputInteractionHost, focus: FocusManager) => void,
) {
  const state = queuedHostFixture();
  const cleanup: SelectionFixtureCleanup[] = [
    async () => {
      await state.host.close();
    },
  ];
  try {
    await state.host.open();
    const focus = new FocusManager();
    const interaction = createFacadeInteractionHost({ focus }, { columns: 80, rows: 24 });
    cleanup.push(() => interaction.close());
    const semantic = artifacts();
    let lifecycleActive = false;
    const installed = interaction.replaceArtifacts({
      ...semantic,
      lifecycleTargets: [
        {
          nodeId: 2n,
          metadata: {
            onFocus: () => {
              if (lifecycleActive) onLifecycle?.(interaction, focus);
            },
          },
        },
      ],
      targets: semantic.targets.map((target) =>
        target.nodeId === 2n ? { ...target, layer: "modal" as const } : target,
      ),
      focusScopes: [
        { id: "root", nodeIds: [1n] },
        { id: "dialog", nodeIds: [2n], modal: true, parentId: "root", invokerId: 1n },
      ],
    });
    if (!installed.ok || interaction.artifacts === null)
      throw new Error("semantic model installation failed");
    const original = interaction.artifacts;
    const context: NativeCommitContext = {
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      frame: "1",
      columns: 80,
      rows: 24,
      targetBindings: [],
    };
    const session = new FramedFakeNativeSession(true);
    cleanup.push(() => session.dispose());
    session.appliedCommitFactory = (transaction) => {
      const geometry = modalEvidence(transaction).commit.geometry;
      if (geometry === undefined) throw new Error("full modal geometry is missing");
      return { ...context, transaction, geometry };
    };
    session.commitWithContext(directSource({ current: null }).source.direct.emptyCommit(), context);
    const applied = session.lastAppliedCommit();
    if (applied === null) throw new Error("native model did not apply its ordinary root");
    const app = createTerminalApp({
      host: state.host,
      interaction,
      resourceProfile: resource(),
      profile: { kind: "plain" },
      render: () => ({
        nativeOnly: true as const,
        nativeFrameId: "1",
        reuseArtifacts: true as const,
      }),
    });
    const source = createTestFrameSource({
      initialState: { version: 0 },
      render: () => createElement("text", null, "ready"),
    });
    const runtime = new NativeFacadeRuntime({
      source,
      rootCommitSource: directSource({ current: null }).rootCommitSource,
      selectionFrame: () => onFrame?.(),
      interaction,
      viewport: { columns: 80, rows: 24 },
      nativeOutputOwnership: "host",
      nativeOutputAuthority: true,
      selectionPaintHost: { app, host: state.host, interaction },
    });
    const capabilities = new NativeFacadeCapabilities(runtime, {});
    capabilities.setSessionLease(() => undefined, session);
    cleanup.push(() => capabilities.releaseSessionLease());
    runtime.started = true;
    const bridge = new NativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "1",
    });
    cleanup.push(async () => {
      bridge.close();
      await bridge.whenClosed();
    });
    runtime.nativeRouteBridge = bridge;
    const root: NativeRootCommit = {
      root: element,
      epoch: 1n,
      phase: "committed",
      artifacts: original,
      frameId: "1",
      viewport: { columns: 80, rows: 24 },
    };
    runtime.committedRootCommit = root;
    let accepted: RootPublicationContext | null = null;
    let waiting: RootPublicationContext | null = null;
    const coordinator = new SelectionPaintCoordinator(
      runtime,
      () => accepted,
      () => capabilities.hasSessionLease(),
    );
    cleanup.push(() => coordinator.retire());
    const attempt: RenderPublicationAttempt = {
      attempt: {},
      hostWriteTransactionId: "root-1",
      targetFrameId: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      sourceArtifacts: original,
      viewport: root.viewport,
    };
    const options = {
      acknowledgement: { accepted: true, transaction: applied.transaction },
      applied,
      currentArtifacts: () => interaction.artifacts,
      interaction,
      routeBridge: bridge,
      pendingCommits: runtime.pendingCommits,
      pendingPublications: runtime.pendingNativePublications,
      onPublished: (commit: NativeInteractionEvidence["commit"] | null) =>
        capabilities.setLastNativeCommit(commit),
      onAcceptedAppliedCommit: (witness: NativeAppliedCommit) => {
        waiting = {
          attempt,
          root,
          fact: { context, applied: witness, nativeMutationTransactionId: witness.transaction },
        };
        if (order === "accepted-first") {
          accepted = waiting;
          coordinator.acceptedRoot();
        }
      },
    };
    const publish = (): void => {
      runtime.pendingCommits.set(applied.transaction, {
        bytes: new Uint8Array(),
        context,
        artifacts: original,
      });
      publishAcknowledgedNativeCommit(options);
    };
    const accept = (): void => {
      accepted = waiting;
      coordinator.acceptedRoot();
    };
    const covered = (): boolean => {
      const event: InputEvent = {
        type: "key",
        key: "ArrowLeft",
        modifiers: [],
        routeGeneration: "1",
      };
      coordinator.request({ event, handled: true, changed: false });
      return !shouldRenderTerminalInput(app, [selectedReceipt(event)], false);
    };
    return {
      ...state,
      runtime,
      interaction,
      focus,
      original,
      context,
      applied,
      bridge,
      options,
      publish,
      accept,
      covered,
      updateSource: () => source.setState({ version: 1 }),
      prepareLifecycle: () => {
        focus.focus(null);
        lifecycleActive = true;
      },
      flush: () =>
        flushPendingNativePublicationsForEpoch(
          bridge,
          interaction,
          runtime.pendingNativePublications,
          options.onPublished,
          "1",
        ),
      close: () => disposeSelectionFixture(cleanup),
    };
  } catch (cause: unknown) {
    try {
      await disposeSelectionFixture(cleanup);
    } catch (disposal: unknown) {
      throw new AggregateError([cause, disposal], "selection fixture setup and cleanup failed", {
        cause: disposal,
      });
    }
    throw cause;
  }
}

export function publishedSelectionCommit(runtime: {
  readonly lastNativeCommit: NativeInteractionEvidence["commit"] | null;
}): NativeInteractionEvidence["commit"] {
  if (runtime.lastNativeCommit === null)
    throw new Error("ordinary native commit was not published");
  return runtime.lastNativeCommit;
}

export const noPublicationReentry = (): void => undefined;

export type ProjectedSelectionFixture = Awaited<ReturnType<typeof projectedSelectionFixture>>;

export const staleProjectionCustody: readonly (readonly [
  string,
  (state: ProjectedSelectionFixture) => void,
])[] = [
  ["source", (state) => state.updateSource()],
  [
    "style",
    (state) => {
      state.runtime.styleEnvironment = { ...state.runtime.styleEnvironment, colorScheme: "dark" };
    },
  ],
  [
    "native route",
    (state) => {
      state.bridge.setRouteGeneration("2");
    },
  ],
  [
    "native close",
    (state) => {
      state.bridge.close();
    },
  ],
  [
    "root",
    (state) => {
      const root = state.runtime.committedRootCommit;
      if (root === null) throw new Error("committed root is unavailable");
      state.runtime.committedRootCommit = { ...root, root: { ...root.root } };
    },
  ],
  [
    "session",
    (state) => {
      state.runtime.session = null;
    },
  ],
  [
    "viewport",
    (state) => {
      state.runtime.viewport.columns = 79;
    },
  ],
  [
    "output owner",
    (state) => {
      state.runtime.outputContext = { ...state.runtime.outputContext };
    },
  ],
  [
    "focus",
    (state) => {
      const before = state.focus.state.focusedNodeId;
      if (before === null)
        throw new Error("focus fixture has no native-projected target to revoke");
      const changed = state.focus.focus(null);
      if (!changed.ok || state.focus.state.focusedNodeId === before)
        throw new Error("focus fixture did not change native-projected focus custody");
    },
  ],
];

export function replaceInstalledProjection(
  interaction: InputInteractionHost,
  installed: InputInteractionHost["artifacts"][],
): void {
  const current = interaction.artifacts;
  if (current === null) throw new Error("installed native projection is missing");
  installed.push(current);
  const replacement = interaction.replaceArtifacts({ ...current });
  if (!replacement.ok) throw new Error(replacement.error.remedy);
}

export const changedInstalledFocus: readonly (readonly [string, (focus: FocusManager) => void])[] =
  [
    [
      "focused target",
      (focus) => {
        focus.focus(null);
      },
    ],
    [
      "selection",
      (focus) => {
        focus.select(2n, true);
      },
    ],
    [
      "modal/active scope",
      (focus) => {
        focus.popModal();
      },
    ],
    [
      "escape actions",
      (focus) => {
        focus.registerEscape({ id: "reentered", kind: "transient" });
      },
    ],
  ];
