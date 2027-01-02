import { attachNativeDispatchGuard } from "./interaction-native-dispatch.ts";
import type { InteractionResult } from "../core/interaction-shared.ts";
import type { InputInteractionHost, InputInteractionReceipt } from "./interaction-host.ts";
import type { InputMouseEvent, InputEvent } from "./input-types.ts";
import type { NativeInputRecord } from "./native.ts";
import type { SemanticEventTarget } from "./event-decoder.ts";
import {
  validateNativeTarget,
  type NativeIdentityIndex,
  type NativeInputAdmission,
  routeError,
  staleError,
} from "./native-interaction-evidence.ts";
import {
  markNativeRecordSuperseded,
  nativeRecordHitTest,
  nativeRecordRouteCancellation,
  nativeRecordSuperseded,
} from "./native-input-private.ts";
import type { NativeHitTestReceipt } from "./native-public-types.ts";
import {
  attachNativeHitTest as attachValidatedHitTest,
  copyNativeHitTest,
  detachNativeHitTest,
  nativeHitTestFor,
  type ValidatedNativeHitTest,
} from "./interaction-native-hit-test.ts";
import { createWheelBurst, type WheelAuthorization, type WheelBurst } from "./interaction-wheel.ts";
import {
  releaseRoutedWheelBurst,
  routeWheelBurst,
  wheelBurstPrefix,
} from "./interaction-wheel-receipts.ts";
import { success, failure } from "../runtime/result.ts";
import { compareReceiptTarget } from "./native-interaction-events.ts";
import { append } from "../runtime/append.ts";

export function parsePositiveUint64(value: string, label: string): bigint {
  if (!/^[1-9][0-9]*$/u.test(value)) throw new TypeError(`${label} must be positive decimal`);
  const parsed = BigInt(value);
  if (parsed > (1n << 64n) - 1n) throw new RangeError(`${label} exceeds the unsigned 64-bit bound`);
  return parsed;
}

function nativeInputRecordEvent(record: NativeInputRecord, routeGeneration: string): InputEvent {
  if (record.routeGeneration === routeGeneration) return record.event;
  return Object.freeze({ ...record.event, routeGeneration });
}

function nativeInputRecordTarget(record: NativeInputRecord): SemanticEventTarget | null {
  const target = record.target;
  if (target === null) return null;
  return Object.freeze({
    session: parsePositiveUint64(target.session, "native input target session"),
    node: parsePositiveUint64(target.node, "native input target node"),
    generation: parsePositiveUint64(target.generation, "native input target generation"),
  });
}

function validateInputRecordSequence(
  record: NativeInputRecord,
  previous: bigint,
): InteractionResult<bigint> {
  try {
    const sequence = parsePositiveUint64(record.sequence, "native input sequence");
    if (sequence <= previous)
      return staleError(
        "interaction.native.route",
        `an input sequence after ${previous.toString(10)}`,
        sequence.toString(10),
      );
    return success(sequence);
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a positive monotonic native input sequence",
      cause instanceof Error ? cause.message : "malformed input sequence",
    );
  }
}

function validateInputRecordAdmission(
  admission: NativeInputAdmission,
  evidence: NativeIdentityIndex,
  record: NativeInputRecord,
  admitsEarlierCommit: (commit: NativeCommitKey) => boolean = () => false,
): InteractionResult</* admitted under an earlier commit than the evidence */ boolean> {
  try {
    const sequence = parsePositiveUint64(record.sequence, "native input sequence").toString(10);
    if (admission.sequence === undefined) {
      return staleError(
        "interaction.native.route",
        `input admission sequence ${sequence}`,
        "missing",
      );
    }
    const admittedSequence = canonicalDecimal(admission.sequence, "input admission sequence");
    if (admittedSequence !== sequence) {
      return staleError(
        "interaction.native.route",
        `input admission sequence ${sequence}`,
        admittedSequence,
      );
    }
    const transaction = canonicalDecimal(admission.transaction, "input admission transaction");
    const sceneRevision = canonicalDecimal(
      admission.sceneRevision,
      "input admission scene revision",
    );
    const rootEpoch = canonicalDecimal(admission.rootEpoch, "input admission root epoch");
    const earlier =
      transaction !== evidence.commit.transaction ||
      sceneRevision !== evidence.commit.sceneRevision ||
      rootEpoch !== evidence.commit.rootEpoch;
    if (earlier && !admitsEarlierCommit({ transaction, sceneRevision, rootEpoch })) {
      return staleError(
        "interaction.native.route",
        `input admitted for native commit ${evidence.commit.transaction}/${evidence.commit.sceneRevision}/${evidence.commit.rootEpoch}`,
        `${transaction}/${sceneRevision}/${rootEpoch}`,
      );
    }
    return success(earlier);
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a canonical native input admission watermark",
      cause instanceof Error ? cause.message : "malformed input admission watermark",
    );
  }
}

/**
 * Whether a canonical admission watermark is strictly older than the evidence and never ahead of
 * it in any component. A pointer admitted under such a commit is hit-tested against the current
 * one, as a browser does; an admission ahead of the evidence is never trusted.
 */
export function commitSupersededBy(
  commit: NativeCommitKey,
  evidence: NativeIdentityIndex,
): boolean {
  return (
    BigInt(commit.transaction) < BigInt(evidence.commit.transaction) &&
    BigInt(commit.sceneRevision) <= BigInt(evidence.commit.sceneRevision) &&
    BigInt(commit.rootEpoch) <= BigInt(evidence.commit.rootEpoch)
  );
}

export function canonicalDecimal(value: string, label: string): string {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) throw new TypeError(`${label} must be decimal`);
  const parsed = BigInt(value);
  if (parsed > (1n << 64n) - 1n) throw new RangeError(`${label} exceeds the unsigned 64-bit bound`);
  return parsed.toString(10);
}

function validateHitTestFence(
  context: NativeInputRecordRouteContext,
  evidence: NativeIdentityIndex,
  record: NativeInputRecord,
  event: Extract<InputEvent, { readonly type: "mouse" }>,
  receipt: NativeHitTestReceipt,
  admission: NativeInputAdmission | undefined,
  admitsEarlierCommit: (commit: NativeCommitKey) => boolean = () => false,
): InteractionResult<bigint> {
  try {
    const sequence = canonicalDecimal(receipt.sequence, "hit-test sequence");
    if (sequence !== record.sequence)
      return staleError(
        "interaction.native.route",
        `hit-test sequence ${record.sequence}`,
        sequence,
      );
    const sessionGeneration = canonicalDecimal(
      receipt.sessionGeneration,
      "hit-test session generation",
    );
    const transaction = canonicalDecimal(receipt.transaction, "hit-test transaction");
    const sceneRevision = canonicalDecimal(receipt.sceneRevision, "hit-test scene revision");
    const rootEpoch = canonicalDecimal(receipt.rootEpoch, "hit-test root epoch");
    if (
      sessionGeneration !== context.sessionGeneration ||
      ((transaction !== evidence.commit.transaction ||
        sceneRevision !== evidence.commit.sceneRevision ||
        rootEpoch !== evidence.commit.rootEpoch) &&
        !admitsEarlierCommit({ transaction, sceneRevision, rootEpoch }))
    )
      return staleError(
        "interaction.native.route",
        `hit-test receipt for ${context.sessionGeneration}/${evidence.commit.transaction}/${evidence.commit.sceneRevision}/${evidence.commit.rootEpoch}`,
        `${sessionGeneration}/${transaction}/${sceneRevision}/${rootEpoch}`,
      );
    if (admission?.admissionId === undefined || receipt.admissionId !== admission.admissionId)
      return staleError(
        "interaction.native.route",
        `hit-test admission ${admission?.admissionId ?? "missing"}`,
        receipt.admissionId ?? "missing",
      );
    const pointerId = parsePositiveUint64(receipt.pointerId, "hit-test pointer id");
    if (pointerId !== BigInt(event.pointerId ?? 0))
      return staleError(
        "interaction.native.route",
        `hit-test pointer id ${String(event.pointerId ?? 0)}`,
        pointerId.toString(10),
      );
    if (receipt.column !== event.column || receipt.row !== event.row)
      return staleError(
        "interaction.native.route",
        `hit-test coordinates ${event.column}/${event.row}`,
        `${receipt.column}/${receipt.row}`,
      );
    return success(pointerId);
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a canonical generation-bound Rust hit receipt",
      cause instanceof Error ? cause.message : "malformed hit receipt",
    );
  }
}

function validateHitTestTargets(
  context: NativeInputRecordRouteContext,
  artifacts: NonNullable<InputInteractionHost["artifacts"]>,
  evidence: NativeIdentityIndex,
  receipt: NativeHitTestReceipt,
  target: SemanticEventTarget | null,
): InteractionResult<
  Readonly<{ readonly target: SemanticEventTarget; readonly owner: SemanticEventTarget }>
> {
  try {
    const receiptTarget = {
      session: parsePositiveUint64(receipt.target.session, "hit-test target session"),
      node: parsePositiveUint64(receipt.target.node, "hit-test target node"),
      generation: parsePositiveUint64(receipt.target.generation, "hit-test target generation"),
    } satisfies SemanticEventTarget;
    const receiptOwner = {
      session: parsePositiveUint64(receipt.owner.session, "hit-test owner session"),
      node: parsePositiveUint64(receipt.owner.node, "hit-test owner node"),
      generation: parsePositiveUint64(receipt.owner.generation, "hit-test owner generation"),
    } satisfies SemanticEventTarget;
    const checkedTarget = validateNativeTarget(
      receiptTarget,
      context.sessionGeneration,
      artifacts,
      evidence,
    );
    if (!checkedTarget.ok) return checkedTarget;
    const checkedOwner = validateNativeTarget(
      receiptOwner,
      context.sessionGeneration,
      artifacts,
      evidence,
    );
    if (!checkedOwner.ok) return checkedOwner;
    if (target === null || target.node !== receiptTarget.node)
      return staleError(
        "interaction.native.route",
        `hit-test target ${target?.node.toString(10) ?? "none"}`,
        receiptTarget.node.toString(10),
      );
    return success({ target: receiptTarget, owner: receiptOwner });
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a generation-bound Rust hit target and owner",
      cause instanceof Error ? cause.message : "malformed hit target",
    );
  }
}

function validatedHitTestReceipt(
  context: NativeInputRecordRouteContext,
  artifacts: NonNullable<InputInteractionHost["artifacts"]>,
  evidence: NativeIdentityIndex,
  record: NativeInputRecord,
  event: InputEvent,
  receipt: NativeHitTestReceipt | null | undefined,
  admission: NativeInputAdmission | undefined,
  target: SemanticEventTarget | null,
  admitsEarlierCommit?: (commit: NativeCommitKey) => boolean,
): InteractionResult<ValidatedNativeHitTest | null | undefined> {
  if (receipt === undefined) return success(undefined);
  if (receipt === null) {
    if (target !== null || admission === undefined) {
      return staleError(
        "interaction.native.route",
        "an admitted native miss without a target witness",
        target === null ? "missing input admission" : "target present",
      );
    }
    return success(null);
  }
  if (event.type !== "mouse") {
    return staleError(
      "interaction.native.route",
      "a pointer event for the native hit receipt",
      event.type,
    );
  }
  const fence = validateHitTestFence(
    context,
    evidence,
    record,
    event,
    receipt,
    admission,
    admitsEarlierCommit,
  );
  if (!fence.ok) return fence;
  const targets = validateHitTestTargets(context, artifacts, evidence, receipt, target);
  if (!targets.ok) return targets;
  return success({
    targetId: targets.value.target.node,
    ownerId: targets.value.owner.node,
    column: receipt.column,
    row: receipt.row,
    visibleRect: receipt.visibleRect,
    layer: receipt.layer,
    paintOrder: receipt.paintOrder,
    captured: receipt.captured,
    selectionStartAllowed: receipt.selectionStartAllowed,
    pointerId: Number(fence.value),
  });
}

/** A native commit watermark in canonical decimal form. */
export interface NativeCommitKey {
  readonly transaction: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
}

export interface NativeInputRecordRouteContext {
  readonly interaction: InputInteractionHost;
  readonly artifacts: NonNullable<InputInteractionHost["artifacts"]> | null;
  readonly evidence: NativeIdentityIndex | null;
  readonly closed: boolean;
  readonly sessionGeneration: string;
  readonly routeGeneration: string;
  readonly previousSequence: () => bigint;
  readonly maxEvents: number;
  readonly setLastEventSequence: (sequence: bigint) => void;
  /**
   * Whether an input admitted for an earlier, already superseded commit of the current root
   * still meets the focus it was typed against. Frames publish continuously while content
   * streams, so the terminal read and the routing of one keystroke can straddle a commit.
   */
  readonly focusUnchangedSince?: (commit: NativeCommitKey, insertion: boolean) => boolean;
  /**
   * Whether the nodes a record resolved to under an earlier commit of the current root (a
   * pointer hit's target and owner, or a keyboard record's target) are still the same controls
   * with the same commands.
   */
  readonly targetsUnchangedSince?: (commit: NativeCommitKey, nodes: readonly bigint[]) => boolean;
  /**
   * Whether an input admitted for `commit` follows keyboard input already routed from that same
   * (or a later) admission. Such a key was typed after the earlier one, so the focus the earlier
   * key moved (a Calendar month change remounts its cells) is the focus it targets.
   */
  readonly followsRoutedInput?: (commit: NativeCommitKey) => boolean;
  /** Records that a focus-routed record admitted under `admission` reached its handler. */
  readonly noteInputRouted?: (admission: string) => void;
}

/**
 * The earlier-commit allowance for a record that resolved to native targets: a pointer hit's
 * target and owner, or a keyboard record's target. Misses and untargeted pointers have none.
 */
function resolvedTargetAllowance(
  context: NativeInputRecordRouteContext,
  receipt: NativeHitTestReceipt | null | undefined,
  target: SemanticEventTarget | null,
): ((commit: NativeCommitKey) => boolean) | undefined {
  const unchanged = context.targetsUnchangedSince;
  if (unchanged === undefined) return undefined;
  let nodes: readonly bigint[];
  try {
    if (receipt !== null && receipt !== undefined) {
      nodes = [
        parsePositiveUint64(receipt.target.node, "hit-test target node"),
        parsePositiveUint64(receipt.owner.node, "hit-test owner node"),
      ];
    } else if (target !== null && receipt === undefined) {
      nodes = [target.node];
    } else {
      return undefined;
    }
  } catch {
    // An unparseable node id grants no earlier-commit allowance; the record fails closed.
    return undefined;
  }
  return (commit) => unchanged(commit, nodes);
}

// Keyboard text and keys route by focus, not position: they may cross commits while the
// focused target is unchanged. Pointer hits and targeted records may cross commits while the
// controls they resolved to are unchanged; misses stay commit-exact.
function routesByFocus(record: NativeInputRecord): boolean {
  const type = record.event.type;
  return record.target === null && (type === "key" || type === "text" || type === "paste");
}

// Wheel runs are coalesced and authorized member by member against the commit they were read
// under, so they keep the exact-commit rule; every other pointer record is hit-tested at dispatch.
function isNativePointerButtonRecord(record: NativeInputRecord): boolean {
  return record.event.type === "mouse" && record.event.action !== "wheel";
}

function prepareNativeInputRecordAuthority(
  context: NativeInputRecordRouteContext,
  record: NativeInputRecord,
  admission?: NativeInputAdmission,
): InteractionResult<{
  readonly event: InputEvent;
  readonly target: SemanticEventTarget | null;
}> {
  if (context.closed)
    return staleError("interaction.native.route", "an open bridge", "bridge is closed");
  const { artifacts, evidence } = context;
  if (artifacts === null || evidence === null)
    return staleError("interaction.native.route", "current native evidence", "no current evidence");
  if (artifacts.sceneRevision !== evidence.sceneRevision)
    return staleError(
      "interaction.native.route",
      `scene revision ${evidence.sceneRevision}`,
      artifacts.sceneRevision,
    );
  let target: SemanticEventTarget | null;
  try {
    target = nativeInputRecordTarget(record);
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a valid native input target witness",
      cause instanceof Error ? cause.message : "malformed native input target",
    );
  }
  const nativeReceipt = nativeRecordHitTest(record);
  const targetAllowance = resolvedTargetAllowance(context, nativeReceipt, target);
  const pointer = isNativePointerButtonRecord(record);
  let supersededPointer = false;
  if (admission !== undefined) {
    const focusUnchangedSince = context.focusUnchangedSince;
    const admitted = validateInputRecordAdmission(
      admission,
      evidence,
      record,
      pointer
        ? (commit) => commitSupersededBy(commit, evidence)
        : routesByFocus(record)
          ? (commit) =>
              (focusUnchangedSince?.(commit, record.event.type !== "key") ?? false) ||
              (context.followsRoutedInput?.(commit) ?? false)
          : targetAllowance,
    );
    if (!admitted.ok) return admitted;
    supersededPointer = pointer && admitted.value;
  }
  if (supersededPointer) {
    // The Rust hit receipt and target witness describe an older frame: drop them so the host
    // hit-tests the pointer against the current artifacts, like a browser at dispatch time.
    markNativeRecordSuperseded(record);
    const event = nativeInputRecordEvent(record, context.routeGeneration);
    if (event.type === "mouse") detachNativeHitTest(event);
    return success({ event, target: null });
  }
  if (target !== null) {
    const checked = validateNativeTarget(target, context.sessionGeneration, artifacts, evidence);
    if (!checked.ok) return checked;
  }
  const event = nativeInputRecordEvent(record, context.routeGeneration);
  const checkedReceipt = validatedHitTestReceipt(
    context,
    artifacts,
    evidence,
    record,
    event,
    nativeReceipt,
    admission,
    target,
    targetAllowance,
  );
  if (!checkedReceipt.ok) return checkedReceipt;
  if (event.type === "mouse" && checkedReceipt.value !== undefined) {
    attachValidatedHitTest(event, checkedReceipt.value);
  }
  return success({
    event,
    target,
  });
}

function prepareNativeInputRecord(
  context: NativeInputRecordRouteContext,
  record: NativeInputRecord,
  admission?: NativeInputAdmission,
): InteractionResult<{
  readonly event: InputEvent;
  readonly target: SemanticEventTarget | null;
  readonly sequence: bigint;
}> {
  const sequence = validateInputRecordSequence(record, context.previousSequence());
  if (!sequence.ok) return sequence;
  const route = prepareNativeInputRecordAuthority(context, record, admission);
  return route.ok ? success({ ...route.value, sequence: sequence.value }) : route;
}

function inputRecordLimitFailure(
  maxEvents: number,
  received: number,
): InteractionResult<InputInteractionReceipt> {
  return failure(
    routeError(
      "interaction-limit-exceeded",
      "interaction.native.route.records",
      `at most ${maxEvents} native input records`,
      String(received),
      "drain the native input queue in bounded batches",
    ),
  );
}

function inputRecordAdmissionFailure(
  admissions: number,
  records: number,
): InteractionResult<InputInteractionReceipt> {
  return failure(
    routeError(
      "interaction-target-invalid",
      "interaction.native.route.records",
      "one input admission watermark per native record",
      `${admissions} for ${records}`,
      "discard the incomplete native input batch and wait for a fresh admission",
    ),
  );
}

// Keys and pointer records change focus or scenes; the keys admitted behind them follow that.
function noteRoutedInput(
  context: NativeInputRecordRouteContext,
  record: NativeInputRecord,
  admission: NativeInputAdmission | undefined,
): void {
  const { type } = record.event;
  if (admission !== undefined && (type === "key" || type === "mouse"))
    context.noteInputRouted?.(admission.transaction);
}

function nativeInputRecordGuard(
  contextForRecord: () => NativeInputRecordRouteContext,
  context: NativeInputRecordRouteContext,
  record: NativeInputRecord,
  admission: NativeInputAdmission | undefined,
  dispatched: InputEvent,
): () => InteractionResult<boolean> {
  // A pointer is hit-tested when it dispatches, and a focus-routed record is checked against the
  // focus it finds then, so a commit published while either queued does not by itself invalidate
  // it; once the host starts it, the evidence it started under is fenced like any other.
  const pointer = isNativePointerButtonRecord(record);
  const revalidated = admission !== undefined && (pointer || routesByFocus(record));
  let started: NativeIdentityIndex | undefined;
  return () => {
    const current = contextForRecord();
    if (nativeRecordRouteCancellation(record)?.cancelled === true)
      return staleError(
        "interaction.native.route",
        "an uncancelled input route",
        "route cancelled",
      );
    const fenced = revalidated ? started : context.evidence;
    if (
      current.routeGeneration !== context.routeGeneration ||
      (fenced !== undefined && current.evidence !== fenced)
    )
      return staleError(
        "interaction.native.route",
        "the admitted native authority",
        "authority changed before dispatch",
      );
    const checked = prepareNativeInputRecordAuthority(current, record, admission);
    if (!checked.ok) return checked;
    if (revalidated) started ??= current.evidence ?? undefined;
    // The Rust target witness describes the frame the pointer was prepared under.
    if (pointer && current.evidence !== context.evidence) markNativeRecordSuperseded(record);
    if (pointer && dispatched.type === "mouse" && checked.value.event.type === "mouse")
      copyNativeHitTest(checked.value.event, dispatched);
    return success(true);
  };
}

async function dispatchNativeInputRecordAsync(
  contextForRecord: () => NativeInputRecordRouteContext,
  record: NativeInputRecord,
  admission?: NativeInputAdmission,
): Promise<InteractionResult<InputInteractionReceipt>> {
  const context = contextForRecord();
  const route = prepareNativeInputRecord(context, record, admission);
  if (!route.ok) return route;
  context.setLastEventSequence(route.value.sequence);
  attachNativeDispatchGuard(
    route.value.event,
    nativeInputRecordGuard(contextForRecord, context, record, admission, route.value.event),
  );
  try {
    const result = await context.interaction.dispatchAsync(route.value.event);
    if (!result.ok) return result;
    noteRoutedInput(context, record, admission);
    return compareReceiptTarget(
      result.value,
      nativeRecordSuperseded(record) ? null : route.value.target,
    );
  } catch (cause: unknown) {
    return nativeInputRecordRouteFailure(cause);
  }
}

interface WheelRecordRoute {
  readonly record: NativeInputRecord;
  readonly admission: NativeInputAdmission | undefined;
  readonly event: InputMouseEvent;
  readonly target: SemanticEventTarget | null;
  readonly sequence: bigint;
}

/**
 * The wheel burst that starts at `start`, every member admitted as it would be routed alone and
 * resolved to the same native target and owner. Null when the record does not start one.
 */
function prepareWheelRecordBurst(
  context: NativeInputRecordRouteContext,
  records: readonly NativeInputRecord[],
  events: readonly InputEvent[],
  admissions: readonly NativeInputAdmission[],
  start: number,
): { readonly burst: WheelBurst; readonly routes: readonly WheelRecordRoute[] } | null {
  // A lone wheel routes like any other record, admitted once.
  const next = events[start + 1];
  if (next?.type !== "mouse" || next.action !== "wheel") return null;
  const routes: WheelRecordRoute[] = [];
  let previous = context.previousSequence();
  // The burst authorizes its members in order and ends at the first refusal, so the member
  // being authorized is always the one after the routes admitted so far.
  const burst = createWheelBurst(events, start, (): WheelAuthorization | null => {
    const index = start + routes.length;
    const record = records[index];
    if (record === undefined || nativeRecordRouteCancellation(record)?.cancelled === true)
      return null;
    const sequence = validateInputRecordSequence(record, previous);
    if (!sequence.ok) return null;
    const admission = admissions[index];
    const route = prepareNativeInputRecordAuthority(context, record, admission);
    if (!route.ok || route.value.event.type !== "mouse") return null;
    const { event, target } = route.value;
    const hit = nativeHitTestFor(event);
    const targetId = hit?.targetId ?? target?.node;
    if (targetId === undefined) return null;
    previous = sequence.value;
    routes.push({ record, admission, event, target, sequence: sequence.value });
    return { targetId, ownerId: hit?.ownerId ?? targetId };
  });
  if (burst === null) return null;
  const members = routes.slice(0, burst.events.length);
  return {
    burst: Object.freeze({ ...burst, events: Object.freeze(members.map((route) => route.event)) }),
    routes: members,
  };
}

async function dispatchNativeWheelBurstAsync(
  contextForRecord: () => NativeInputRecordRouteContext,
  context: NativeInputRecordRouteContext,
  burst: WheelBurst,
  routes: readonly WheelRecordRoute[],
): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
  const first = routes[0];
  if (first === undefined) return [];
  context.setLastEventSequence(first.sequence);
  const guards = routes.map((route) =>
    nativeInputRecordGuard(contextForRecord, context, route.record, route.admission, route.event),
  );
  // The dispatch stands for its first member until the host takes the run. A member that lost
  // its authority while the run was queued ends the run and fails alone; the caller routes the
  // members behind it as a new run.
  const run: { admitted: number; rejected: InteractionResult<never> | null } = {
    admitted: 1,
    rejected: null,
  };
  attachNativeDispatchGuard(first.event, () => {
    for (const guard of guards.slice(0, run.admitted)) {
      const checked = guard();
      if (!checked.ok) return checked;
    }
    return success(true);
  });
  const routed = routeWheelBurst(first.event, () => {
    for (run.admitted = 1; run.admitted < guards.length; run.admitted += 1) {
      const checked = guards[run.admitted]?.();
      if (checked !== undefined && !checked.ok) {
        run.rejected = failure(checked.error);
        break;
      }
    }
    return wheelBurstPrefix(burst, run.admitted);
  });
  let results: InteractionResult<InputInteractionReceipt>[];
  try {
    const result = await context.interaction.dispatchAsync(first.event);
    results = routes.slice(0, run.admitted).map((route, index) => {
      const own = routed.receipts?.[index];
      // A member refused mid-run fails the dispatch; the first, already delivered, keeps its receipt.
      const receipt = index === 0 && (result.ok || own?.ok !== true) ? result : (own ?? result);
      if (!receipt.ok) return receipt;
      noteRoutedInput(context, route.record, route.admission);
      return compareReceiptTarget(receipt.value, route.target);
    });
  } catch (cause: unknown) {
    const failed = nativeInputRecordRouteFailure(cause);
    results = routes.slice(0, run.admitted).map(() => failed);
  } finally {
    releaseRoutedWheelBurst(first.event);
  }
  if (run.rejected !== null) results.push(run.rejected);
  // The rejected member consumed its sequence like any record that fails after admission.
  const settled = routes[results.length - 1];
  if (settled !== undefined && settled.sequence > context.previousSequence())
    context.setLastEventSequence(settled.sequence);
  return results;
}

export async function dispatchNativeInputRecordsBatchAsync(
  contextForRecord: () => NativeInputRecordRouteContext,
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[] = [],
): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
  const initialContext = contextForRecord();
  if (records.length > initialContext.maxEvents) {
    const rejected = inputRecordLimitFailure(initialContext.maxEvents, records.length);
    return Object.freeze(records.map(() => rejected));
  }
  if (admissions.length !== 0 && admissions.length !== records.length) {
    const rejected = inputRecordAdmissionFailure(admissions.length, records.length);
    return Object.freeze(records.map(() => rejected));
  }
  const results: InteractionResult<InputInteractionReceipt>[] = [];
  const events = records.map((record) => record.event);
  let index = 0;
  while (index < records.length) {
    const record = records[index];
    if (record === undefined) break;
    if (nativeRecordRouteCancellation(record)?.cancelled === true) {
      results.push(
        staleError("interaction.native.route", "an uncancelled input route", "route cancelled"),
      );
      index += 1;
      continue;
    }
    const wheel = prepareWheelRecordBurst(contextForRecord(), records, events, admissions, index);
    if (wheel === null) {
      results.push(
        await dispatchNativeInputRecordAsync(contextForRecord, record, admissions[index]),
      );
      index += 1;
      continue;
    }
    const context = contextForRecord();
    const routed = await dispatchNativeWheelBurstAsync(
      contextForRecord,
      context,
      wheel.burst,
      wheel.routes,
    );
    append(results, routed);
    index += routed.length;
  }
  return Object.freeze(results);
}

export function dispatchNativeInputRecordConsumed(
  context: NativeInputRecordRouteContext,
  record: NativeInputRecord,
  admission?: NativeInputAdmission,
): InteractionResult<null> {
  const route = prepareNativeInputRecord(context, record, admission);
  if (!route.ok) return route;
  context.setLastEventSequence(route.value.sequence);
  noteRoutedInput(context, record, admission);
  return success(null);
}

function nativeInputRecordRouteFailure(cause: unknown): InteractionResult<never> {
  return failure(
    routeError(
      "interaction-event-failed",
      "interaction.native.route",
      "a native parser record accepted by the TypeScript interaction host",
      cause instanceof Error ? cause.message : "native parser route failure",
      "discard the native input record and retry after publishing current evidence",
    ),
  );
}
