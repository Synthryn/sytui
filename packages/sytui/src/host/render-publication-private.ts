import type { FocusManager, InteractionError, InteractionResult } from "../core/index.ts";
import { projectNativeEvidence } from "./native-interaction-projection.ts";
import {
  validateNativeEvidence,
  type NativeIdentityIndex,
  type NativeInteractionEvidence,
} from "./native-interaction-evidence.ts";
import { isDeepStrictEqual } from "node:util";
import { isOwnedNativeLoaderError } from "./native-loader-error.ts";
import { isOwnedNativeCursorCapabilityError } from "./native-cell-opacity-error.ts";
import { describeCause } from "./app-support.ts";
import type { NodeTerminalHost } from "./host-node.ts";
import type {
  TerminalRenderExecutionOptions,
  TerminalAppNativeOnlyRenderOutput,
} from "./app-render-publication.ts";
import type { TerminalTransaction } from "../spec/index.ts";
import type { NodeHostWriteReceipt } from "./host-node-contracts.ts";
import {
  nativeOutputAbortError,
  type NativeOutputWatermarkInput,
  type OwnedNativeOutputReservation,
} from "./native-output.ts";
import type { NativeCommitContext } from "./native-context.ts";

import { getRenderPublicationControl } from "./render-publication-control.ts";
import {
  type RenderPublicationAttempt,
  type InputInteractionPublicationLease,
  type InputInteractionReceipt,
  type InputInteractionHost,
  type InputInteractionArtifactSnapshot,
} from "./interaction-host.ts";
export {
  getPreparingRenderPublication,
  subscribeAcceptedRenderPublication,
} from "./render-publication-control.ts";
export type { RenderPublicationAttempt } from "./interaction-host.ts";

/** The pending render finalization, if a render is finalizing now; publication must wait. */
export function renderPublicationFinalization(host: object): Promise<void> | null {
  return getRenderPublicationControl(host).finalization();
}

export function quarantineAcceptedRenderPublication(
  host: object,
  attempt: RenderPublicationAttempt,
): boolean {
  return getRenderPublicationControl(host).quarantineAccepted(attempt);
}

export interface TerminalPresentation {
  readonly output: TerminalAppNativeOnlyRenderOutput;
  readonly prepare: (
    attempt: RenderPublicationAttempt,
    lease: InputInteractionPublicationLease,
    signal: AbortSignal,
  ) => void;
  readonly deliver: (transaction: TerminalTransaction) => Promise<NodeHostWriteReceipt>;
}

export interface TerminalPresentationWriter {
  readonly cancelCorrelation: (frame: string, rootEpoch: string) => void;
  readonly reserve: (
    transaction: TerminalTransaction,
    rootEpoch: string,
    guard: () => string,
  ) => Promise<
    Readonly<{
      readonly receipt: NodeHostWriteReceipt;
      readonly reservation: OwnedNativeOutputReservation;
    }>
  >;
  readonly write: (
    bytes: Uint8Array,
    watermark: NativeOutputWatermarkInput,
    reservation: OwnedNativeOutputReservation,
    guard: () => string,
  ) => Promise<NodeHostWriteReceipt>;
  readonly settle: (
    watermark: NativeOutputWatermarkInput,
    reservation: OwnedNativeOutputReservation,
    guard: () => string,
  ) => Promise<void>;
}

const PRESENTATION_WRITERS = new WeakMap<object, TerminalPresentationWriter>();
const PRESENTATION_RENDERS = new WeakMap<
  object,
  (presentation: TerminalPresentation) => Promise<NodeHostWriteReceipt | null>
>();
const PRESENTATION_PENDING = new WeakMap<object, Set<Promise<unknown>>>();
const PRESENTATION_ATTEMPTS = new WeakMap<
  RenderPublicationAttempt,
  Readonly<{
    host: object;
    lease: InputInteractionPublicationLease;
    signal: AbortSignal;
  }>
>();
const PRESENTATION_LEASES = new WeakMap<
  InputInteractionPublicationLease,
  RenderPublicationAttempt
>();

export function registerTerminalPresentationWriter(
  host: object,
  writer: TerminalPresentationWriter,
): void {
  if (PRESENTATION_WRITERS.has(host))
    throw new Error("terminal presentation writer already registered");
  PRESENTATION_WRITERS.set(host, writer);
}

export function terminalPresentationWriter(host: object): TerminalPresentationWriter {
  const writer = PRESENTATION_WRITERS.get(host);
  if (writer === undefined) throw new Error("terminal presentation writer is unavailable");
  return writer;
}

export function registerTerminalPresentationRender(
  app: object,
  render: (presentation: TerminalPresentation) => Promise<NodeHostWriteReceipt | null>,
): void {
  if (PRESENTATION_RENDERS.has(app))
    throw new Error("terminal presentation render already registered");
  const pending = new Set<Promise<unknown>>();
  PRESENTATION_PENDING.set(app, pending);
  PRESENTATION_RENDERS.set(app, (presentation) => {
    const operation = render(presentation);
    pending.add(operation);
    void operation.then(
      () => {
        pending.delete(operation);
        return undefined;
      },
      () => {
        pending.delete(operation);
        return undefined;
      },
    );
    return operation;
  });
}

export function requestTerminalPresentationRender(
  app: object,
  presentation: TerminalPresentation,
): Promise<NodeHostWriteReceipt | null> {
  const render = PRESENTATION_RENDERS.get(app);
  if (render === undefined) throw new Error("terminal presentation render is unavailable");
  return render(presentation);
}

export function markTerminalPresentationAttempt(
  attempt: RenderPublicationAttempt,
  host: object,
  lease: InputInteractionPublicationLease,
  signal: AbortSignal,
): void {
  PRESENTATION_ATTEMPTS.set(attempt, { host, lease, signal });
  PRESENTATION_LEASES.set(lease, attempt);
}

export function assertTerminalPresentationLease(
  attempt: RenderPublicationAttempt,
  lease: InputInteractionPublicationLease,
  host: object,
): void {
  const live = PRESENTATION_ATTEMPTS.get(attempt);
  if (live === undefined || live.host !== host || live.lease !== lease || live.signal.aborted)
    throw new Error("native presentation lease is no longer current");
}

export function retireTerminalPresentationLease(lease: InputInteractionPublicationLease): void {
  const attempt = PRESENTATION_LEASES.get(lease);
  if (attempt !== undefined) PRESENTATION_ATTEMPTS.delete(attempt);
  PRESENTATION_LEASES.delete(lease);
}

export function isTerminalPresentationAttempt(attempt: RenderPublicationAttempt): boolean {
  return PRESENTATION_ATTEMPTS.has(attempt);
}

export async function waitForTerminalPresentations(app: object): Promise<void> {
  const pending = PRESENTATION_PENDING.get(app);
  if (pending === undefined) throw new Error("terminal presentation owner is unavailable");
  while (pending.size > 0) await Promise.all(pending);
}

export async function writeTerminalNativeOnly(
  host: NodeTerminalHost,
  transaction: TerminalTransaction,
  createError: TerminalRenderExecutionOptions["createError"],
): Promise<NodeHostWriteReceipt> {
  try {
    return await host.writeNativeOnly(transaction);
  } catch (cause: unknown) {
    if (isOwnedNativeLoaderError(cause) || isOwnedNativeCursorCapabilityError(cause)) throw cause;
    const error = createError(
      "SYTUI_APP_WRITE_FAILURE",
      "a terminal host that accepts the native output transaction",
      describeCause(cause),
      "repair the native terminal output boundary before writing again",
    );
    // Startup inspects the cause to rebuild a first frame cancelled by a resize.
    error.cause = cause;
    throw error;
  }
}

const SELECTION_INPUT_DECISIONS = new WeakMap<object, WeakMap<object, (() => boolean) | null>>();

/** Coverage belongs to one input occurrence, not merely to reusable event bytes. */
export function recordTerminalSelectionInput(
  app: object,
  event: object,
  current: () => boolean,
): void {
  let decisions = SELECTION_INPUT_DECISIONS.get(app);
  if (decisions === undefined) {
    decisions = new WeakMap();
    SELECTION_INPUT_DECISIONS.set(app, decisions);
  }
  decisions.set(event, decisions.has(event) ? null : current);
}

export function consumeTerminalSelectionInputs(
  app: object,
  receipts: readonly InputInteractionReceipt[],
): boolean {
  const decisions = SELECTION_INPUT_DECISIONS.get(app);
  let pure = true,
    handled = false;
  for (const receipt of receipts) {
    const current = decisions?.get(receipt.event);
    decisions?.set(receipt.event, null);
    if (!receipt.handled) continue;
    handled = true;
    if (
      current === undefined ||
      current === null ||
      !current() ||
      receipt.command !== null ||
      receipt.keyboard?.handled === true ||
      receipt.pointer?.activated === true ||
      receipt.pointer?.cancelled === true ||
      receipt.pointer?.captured === true ||
      receipt.pointer?.event?.event.defaultPrevented === true
    )
      pure = false;
  }
  return handled && pure;
}

export function shouldRenderTerminalInput(
  app: object,
  receipts: readonly InputInteractionReceipt[],
  deferred: boolean,
): boolean {
  const covered = consumeTerminalSelectionInputs(app, receipts);
  return deferred || (!covered && receipts.some((receipt) => receipt.handled));
}

export interface NativePresentationReceipt {
  readonly assertCurrent: () => void;
  readonly commit: () => void;
}

export interface NativePresentationRequest {
  readonly attempt: RenderPublicationAttempt;
  readonly lease: InputInteractionPublicationLease;
  readonly baselineTransaction: string;
  readonly transaction: string;
  readonly current: () => void;
  readonly evidence: NativeInteractionEvidence;
}

const NATIVE_PRESENTATIONS = new WeakMap<
  object,
  (request: NativePresentationRequest) => NativePresentationReceipt
>();

export function registerNativePresentationBridge(
  bridge: object,
  prepare: (request: NativePresentationRequest) => NativePresentationReceipt,
): void {
  if (NATIVE_PRESENTATIONS.has(bridge))
    throw new Error("native presentation bridge already registered");
  NATIVE_PRESENTATIONS.set(bridge, prepare);
}

export function prepareNativePresentationBridge(
  bridge: object,
  request: NativePresentationRequest,
): NativePresentationReceipt {
  const prepare = NATIVE_PRESENTATIONS.get(bridge);
  if (prepare === undefined) throw new Error("native presentation bridge is unavailable");
  return prepare(request);
}

export function samePresentationArtifacts(
  left: InputInteractionArtifactSnapshot,
  right: InputInteractionArtifactSnapshot,
): boolean {
  const a = left.lifecycleTargets ?? [],
    b = right.lifecycleTargets ?? [];
  return (
    a.length === b.length &&
    a.every((value, index) => value.metadata === b[index]?.metadata) &&
    isDeepStrictEqual(left, right)
  );
}

interface NativePresentationBridgeBaseline {
  readonly index: NativeIdentityIndex | null;
  readonly transaction: bigint;
  readonly scene: bigint;
  readonly root: bigint;
  readonly route: string;
  readonly sequence: bigint;
  readonly closed: boolean;
  readonly inFlight: number;
}

export function createNativePresentationPreparer(
  host: InputInteractionHost,
  session: string,
  read: () => NativePresentationBridgeBaseline,
  commit: (
    baseline: NativePresentationBridgeBaseline,
    candidate: NativeIdentityIndex,
    transaction: bigint,
  ) => void,
): (request: NativePresentationRequest) => NativePresentationReceipt {
  return (request) => {
    const baseline = read(),
      artifacts = host.artifacts,
      focus = host.snapshot;
    request.current();
    assertTerminalPresentationLease(request.attempt, request.lease, host);
    if (
      baseline.index === null ||
      artifacts === null ||
      baseline.index.commit?.transaction !== request.baselineTransaction ||
      baseline.closed ||
      baseline.inFlight !== 0
    )
      throw new Error("native presentation has no settled input authority");
    const checked = validateNativeEvidence(artifacts, request.evidence, session);
    if (!checked.ok) throw new Error(checked.error.remedy);
    const candidate = checked.value,
      next = candidate.commit;
    if (
      next === undefined ||
      next.transaction !== request.transaction ||
      BigInt(next.transaction) <= baseline.transaction ||
      BigInt(next.sceneRevision) !== baseline.scene ||
      BigInt(next.rootEpoch) !== baseline.root
    )
      throw new Error("native presentation changed its accepted scene or transaction");
    const projected = projectNativeEvidence(artifacts, request.evidence, session, candidate);
    if (!samePresentationArtifacts(artifacts, projected))
      throw new Error("native presentation changed interaction artifacts");
    let used = false,
      checking = false,
      consuming = false;
    const assertCurrent = (): void => {
      if (checking) throw new Error("native presentation receipt guard reentered");
      checking = true;
      try {
        request.current();
        assertTerminalPresentationLease(request.attempt, request.lease, host);
        const currentArtifacts = host.artifacts,
          currentFocus = host.snapshot,
          current = read();
        if (
          used ||
          current.closed ||
          current.index !== baseline.index ||
          current.transaction !== baseline.transaction ||
          current.route !== baseline.route ||
          current.sequence !== baseline.sequence ||
          current.inFlight !== 0 ||
          currentArtifacts !== artifacts ||
          currentFocus.focusedNodeId !== focus.focusedNodeId ||
          currentFocus.terminalFocused !== focus.terminalFocused ||
          currentFocus.viewport?.columns !== focus.viewport?.columns ||
          currentFocus.viewport?.rows !== focus.viewport?.rows
        )
          throw new Error("native presentation input custody changed");
      } catch (cause: unknown) {
        used = true;
        throw cause;
      } finally {
        checking = false;
      }
    };
    assertCurrent();
    const transaction = BigInt(next.transaction);
    return Object.freeze({
      assertCurrent,
      commit: (): void => {
        if (checking || consuming || used)
          throw new Error("native presentation receipt custody is consumed or reentered");
        consuming = true;
        try {
          assertCurrent();
          used = true;
          commit(baseline, candidate, transaction);
        } finally {
          used = true;
          consuming = false;
        }
      },
    });
  };
}

export function hasNativeModalGeometry(
  geometry: NativeInteractionEvidence["commit"]["geometry"],
): boolean {
  return (
    geometry?.placements.some(
      (placement) => placement.modalScope !== undefined && placement.modalScope !== null,
    ) === true ||
    geometry?.hitRegions?.some(
      (region) =>
        (region.modalScope !== undefined && region.modalScope !== null) || region.backdrop === true,
    ) === true
  );
}

export function routeError(
  code: InteractionError["code"],
  operation: string,
  expected: string,
  received: string,
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

export function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

export function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function targetError(
  operation: string,
  expected: string,
  received: string,
): InteractionResult<never> {
  return failure(
    routeError(
      "interaction-target-invalid",
      operation,
      expected,
      received,
      "publish current native target evidence before routing the event",
    ),
  );
}

interface RootProjectionBridge {
  readonly closed: boolean;
  readonly routeGeneration: string;
}

export interface NativeRootProjectionReceipt {
  readonly before: InputInteractionArtifactSnapshot;
  readonly candidate: InputInteractionArtifactSnapshot;
  readonly installed: InputInteractionArtifactSnapshot;
  readonly focusedNodeId: bigint | null;
  readonly beforeFocus: FocusManager["state"];
  readonly installedFocus: FocusManager["state"];
  readonly current: () => boolean;
}
interface RootProjectionObservation {
  readonly bridge: RootProjectionBridge;
  readonly route: string;
  readonly focusedNodeId: bigint | null;
  readonly terminalFocused: boolean;
  readonly host: InputInteractionHost;
  readonly evidence: NativeInteractionEvidence;
  installation: object | null;
  receipt: NativeRootProjectionReceipt | null;
  valid: boolean;
}
interface RootProjectionInstallation {
  readonly observation: RootProjectionObservation;
  readonly before: InputInteractionArtifactSnapshot;
  readonly candidate: InputInteractionArtifactSnapshot;
  receipt: NativeRootProjectionReceipt | null;
}
const ROOT_PROJECTION_RECEIPTS = new WeakMap<
  NativeRootProjectionReceipt,
  Readonly<{ bridge: RootProjectionBridge; evidence: NativeInteractionEvidence }>
>();

export function consumeNativeRootProjectionReceipt(
  bridge: object,
  evidence: NativeInteractionEvidence,
  receipt: NativeRootProjectionReceipt,
): boolean {
  const authority = ROOT_PROJECTION_RECEIPTS.get(receipt);
  ROOT_PROJECTION_RECEIPTS.delete(receipt);
  return authority?.bridge === bridge && authority.evidence === evidence && receipt.current();
}

const ROOT_PROJECTION_HOSTS = new WeakMap<object, InputInteractionHost>();
const ROOT_PROJECTION_OBSERVATIONS = new WeakMap<object, RootProjectionObservation>();
const ROOT_PROJECTION_ACTIVE = new WeakMap<InputInteractionHost, RootProjectionObservation>();
const ROOT_PROJECTION_INSTALLATIONS = new WeakMap<object, RootProjectionInstallation>();
const ROOT_PROJECTION_CANDIDATES = new WeakMap<object, RootProjectionInstallation>();

interface NativeRenderLayout {
  readonly attempt: RenderPublicationAttempt;
  readonly resolve: (artifacts: InputInteractionArtifactSnapshot) => void;
  readonly reject: (cause: unknown) => void;
  readonly wait: () => Promise<void>;
  readonly resume: () => void;
  readonly settled: () => Promise<void>;
  readonly settle: () => void;
  claimed: boolean;
  discard: boolean;
  rootEpoch: string | null;
}
const NATIVE_RENDER_BRIDGES = new WeakMap<InputInteractionHost, RootProjectionBridge>();
const NATIVE_RENDER_LAYOUTS = new WeakMap<object, NativeRenderLayout>();

export interface NativeRenderLayoutDecision {
  readonly discard: boolean;
  readonly complete: () => void;
}

export function failNativeRenderLayout(
  host: InputInteractionHost | undefined,
  cause: unknown,
): void {
  const layout = host === undefined ? undefined : NATIVE_RENDER_LAYOUTS.get(host);
  if (layout === undefined) return;
  layout.discard = true;
  layout.reject(cause);
  layout.resume();
  layout.settle();
}

/** Release a render still waiting for geometry when its exact prepared root is aborted. */
export function abortNativeRenderLayout(
  artifacts: InputInteractionArtifactSnapshot | undefined,
  frame: string | undefined,
  rootEpoch: bigint,
): void {
  const layout = artifacts === undefined ? undefined : NATIVE_RENDER_LAYOUTS.get(artifacts);
  if (
    layout === undefined ||
    layout.attempt.targetFrameId !== frame ||
    (layout.rootEpoch !== null && layout.rootEpoch !== String(rootEpoch))
  )
    return;
  layout.discard = true;
  layout.reject(nativeOutputAbortError(layout.attempt.targetFrameId, String(rootEpoch)));
  layout.resume();
  layout.settle();
}

export { requestInteractionClose } from "./interaction-handlers.ts";

export function beginNativeRenderLayout(
  host: InputInteractionHost,
  attempt: RenderPublicationAttempt,
): Readonly<{
  projected: Promise<InputInteractionArtifactSnapshot>;
  finish: (discard: boolean) => Promise<void>;
  retire: () => void;
}> | null {
  const bridge = NATIVE_RENDER_BRIDGES.get(host);
  if (bridge === undefined || bridge.closed) return null;
  if (NATIVE_RENDER_LAYOUTS.has(host)) throw new Error("native render layout already pending");
  let resume: (() => void) | undefined;
  const resumed = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let settle: (() => void) | undefined;
  const completed = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const resumeLayout = resume;
  const settleLayout = settle;
  if (resumeLayout === undefined || settleLayout === undefined)
    throw new Error("native render layout signals were not initialized");
  const projected = new Promise<InputInteractionArtifactSnapshot>((resolve, reject) => {
    NATIVE_RENDER_LAYOUTS.set(host, {
      attempt,
      resolve,
      reject,
      resume: resumeLayout,
      settle: settleLayout,
      claimed: false,
      discard: false,
      rootEpoch: null,
      wait: () => resumed,
      settled: () => completed,
    });
  });
  const layout = NATIVE_RENDER_LAYOUTS.get(host);
  if (layout === undefined) throw new Error("native render layout was not initialized");
  if (attempt.sourceArtifacts !== null) NATIVE_RENDER_LAYOUTS.set(attempt.sourceArtifacts, layout);
  return {
    projected,
    finish: async (discard) => {
      layout.discard ||= discard;
      layout.resume();
      if (layout.claimed) await layout.settled();
    },
    retire: () => {
      if (NATIVE_RENDER_LAYOUTS.get(host) === layout) NATIVE_RENDER_LAYOUTS.delete(host);
      if (attempt.sourceArtifacts !== null) NATIVE_RENDER_LAYOUTS.delete(attempt.sourceArtifacts);
    },
  };
}

export function defersNativeRenderRollback(
  host: InputInteractionArtifactSnapshot | undefined,
  frame: string | undefined,
  rootEpoch: bigint,
): boolean {
  const layout = host === undefined ? undefined : NATIVE_RENDER_LAYOUTS.get(host);
  return (
    layout?.discard === true &&
    layout.attempt.targetFrameId === frame &&
    layout.rootEpoch === String(rootEpoch)
  );
}

/** Hold native output until capture is checked against this exact Rust layout. */
export async function stageNativeRenderLayout(
  host: InputInteractionHost,
  context: NativeCommitContext,
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
): Promise<NativeRenderLayoutDecision | undefined> {
  const layout = NATIVE_RENDER_LAYOUTS.get(host);
  if (layout === undefined) return;
  layout.claimed = true;
  try {
    const attempt = layout.attempt;
    if (
      attempt.sourceArtifacts !== artifacts ||
      attempt.targetFrameId !== context.frame ||
      attempt.sessionGeneration !== evidence.commit.sessionGeneration ||
      attempt.sceneRevision !== evidence.commit.sceneRevision ||
      context.rootEpoch !== evidence.commit.rootEpoch ||
      attempt.viewport?.columns !== evidence.commit.viewport.columns ||
      attempt.viewport?.rows !== evidence.commit.viewport.rows
    )
      throw new Error("native render layout does not match its host publication");
    const checked = validateNativeEvidence(artifacts, evidence, artifacts.sessionGeneration);
    if (!checked.ok) throw new Error(checked.error.remedy);
    layout.rootEpoch = context.rootEpoch;
    layout.resolve(
      projectNativeEvidence(artifacts, evidence, artifacts.sessionGeneration, checked.value),
    );
  } catch (cause: unknown) {
    layout.reject(cause);
    layout.settle();
    throw cause;
  }
  await layout.wait();
  return { discard: layout.discard, complete: layout.settle };
}

export function registerNativeRootProjectionBridge(
  bridge: RootProjectionBridge,
  host: InputInteractionHost,
): void {
  if (ROOT_PROJECTION_HOSTS.has(bridge))
    throw new Error("native root projection bridge already registered");
  ROOT_PROJECTION_HOSTS.set(bridge, host);
  NATIVE_RENDER_BRIDGES.set(host, bridge);
}

export function observeNativeRootProjection(
  bridge: RootProjectionBridge,
  evidence: NativeInteractionEvidence,
): Readonly<{
  finish: () => NativeRootProjectionReceipt | undefined;
  cancel: () => void;
}> {
  const host = ROOT_PROJECTION_HOSTS.get(bridge);
  if (host === undefined) throw new Error("native root projection bridge is unavailable");
  const active = ROOT_PROJECTION_ACTIVE.get(host);
  if (active !== undefined) {
    active.valid = false;
    return { finish: () => undefined, cancel: () => undefined };
  }
  const observation: RootProjectionObservation = {
    bridge,
    route: bridge.routeGeneration,
    focusedNodeId: host.snapshot.focusedNodeId,
    terminalFocused: host.snapshot.terminalFocused,
    host,
    evidence,
    installation: null,
    receipt: null,
    valid: true,
  };
  ROOT_PROJECTION_OBSERVATIONS.set(bridge, observation);
  ROOT_PROJECTION_ACTIVE.set(host, observation);
  let used = false;
  const cancel = (): void => {
    used = true;
    observation.valid = false;
    if (ROOT_PROJECTION_OBSERVATIONS.get(bridge) === observation)
      ROOT_PROJECTION_OBSERVATIONS.delete(bridge);
    if (ROOT_PROJECTION_ACTIVE.get(host) === observation) ROOT_PROJECTION_ACTIVE.delete(host);
  };
  return {
    cancel,
    finish: () => {
      if (used) return undefined;
      const receipt = observation.valid ? observation.receipt : null;
      cancel();
      if (receipt === null || !receipt.current()) return undefined;
      ROOT_PROJECTION_RECEIPTS.set(receipt, { bridge, evidence });
      return receipt;
    },
  };
}

function beginNativeRootProjectionInstallation(
  bridge: object,
  evidence: NativeInteractionEvidence,
  before: InputInteractionArtifactSnapshot,
  candidate: InputInteractionArtifactSnapshot,
): object | undefined {
  const observation = ROOT_PROJECTION_OBSERVATIONS.get(bridge);
  if (observation === undefined) return undefined;
  if (
    !observation.valid ||
    observation.evidence !== evidence ||
    observation.host.artifacts !== before ||
    observation.installation !== null ||
    ROOT_PROJECTION_CANDIDATES.has(candidate)
  ) {
    observation.valid = false;
    return undefined;
  }
  const token = {};
  const installation: RootProjectionInstallation = {
    observation,
    before,
    candidate,
    receipt: null,
  };
  observation.installation = token;
  ROOT_PROJECTION_INSTALLATIONS.set(token, installation);
  ROOT_PROJECTION_CANDIDATES.set(candidate, installation);
  return token;
}

/** Records the actual committed clone before element lifecycle callbacks can replace it. */
export function recordNativeRootProjectionInstallation(
  candidate: object,
  before: InputInteractionArtifactSnapshot | null,
  installed: InputInteractionArtifactSnapshot,
  focus: FocusManager,
  beforeFocus: FocusManager["state"],
  currentArtifacts: () => InputInteractionArtifactSnapshot | null,
): void {
  const installation = ROOT_PROJECTION_CANDIDATES.get(candidate);
  if (installation === undefined) return;
  const observation = installation.observation;
  ROOT_PROJECTION_CANDIDATES.delete(candidate);
  if (
    !observation.valid ||
    installation.before !== before ||
    observation.focusedNodeId !== beforeFocus.focusedNodeId ||
    observation.host.snapshot.terminalFocused !== observation.terminalFocused ||
    observation.host.artifacts !== installed ||
    installation.receipt !== null
  ) {
    observation.valid = false;
    return;
  }
  const installedFocus = focus.state,
    installedHost = observation.host.snapshot;
  installation.receipt = Object.freeze({
    before: installation.before,
    candidate: installation.candidate,
    installed,
    focusedNodeId: installedFocus.focusedNodeId,
    beforeFocus,
    installedFocus,
    current: () =>
      !observation.bridge.closed &&
      observation.bridge.routeGeneration === observation.route &&
      currentArtifacts() === installed &&
      observation.host.artifacts === installed &&
      observation.host.snapshot.terminalFocused === installedHost.terminalFocused &&
      observation.host.snapshot.viewport?.columns === installedHost.viewport?.columns &&
      observation.host.snapshot.viewport?.rows === installedHost.viewport?.rows &&
      isDeepStrictEqual(focus.state, installedFocus),
  });
}

function finishNativeRootProjectionInstallation(
  token: object | undefined,
  succeeded: boolean,
): void {
  if (token === undefined) return;
  const installation = ROOT_PROJECTION_INSTALLATIONS.get(token);
  ROOT_PROJECTION_INSTALLATIONS.delete(token);
  if (installation === undefined) return;
  ROOT_PROJECTION_CANDIDATES.delete(installation.candidate);
  const observation = installation.observation,
    receipt = installation.receipt;
  if (!succeeded || !observation.valid || receipt === null || !receipt.current()) {
    observation.valid = false;
    return;
  }
  observation.receipt = receipt;
}

export function publishNativeRootProjection(
  bridge: object,
  host: InputInteractionHost,
  evidence: NativeInteractionEvidence,
  before: InputInteractionArtifactSnapshot,
  candidate: InputInteractionArtifactSnapshot,
): InteractionResult<boolean> {
  if (ROOT_PROJECTION_HOSTS.get(bridge) !== host)
    throw new Error("native root projection host does not match its bridge");
  const installation = beginNativeRootProjectionInstallation(bridge, evidence, before, candidate);
  let installed = false;
  try {
    const replaced = host.replaceArtifacts(candidate);
    installed = replaced.ok;
    return replaced;
  } finally {
    finishNativeRootProjectionInstallation(installation, installed);
  }
}
