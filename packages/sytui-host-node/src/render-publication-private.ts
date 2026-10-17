import type { InteractionError, InteractionResult } from "@sytui/core";
import {
  validateNativeEvidence,
  projectNativeEvidence,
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
import type { TerminalTransaction } from "@sytui/spec";
import type { NodeHostWriteReceipt } from "./host-node-contracts.ts";
import type { NativeOutputWatermarkInput, OwnedNativeOutputReservation } from "./native-output.ts";

import {
  getRenderPublicationControl,
  type RenderPublicationAttempt,
  type InputInteractionPublicationLease,
  type InputInteractionReceipt,
  type InputInteractionHost,
  type InputInteractionArtifactSnapshot,
} from "./interaction-host.ts";
export {
  getPreparingRenderPublication,
  subscribeAcceptedRenderPublication,
  type RenderPublicationAttempt,
} from "./interaction-host.ts";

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
    throw createError(
      "SYTUI_APP_WRITE_FAILURE",
      "a terminal host that accepts the native output transaction",
      describeCause(cause),
      "repair the native terminal output boundary before writing again",
    );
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
