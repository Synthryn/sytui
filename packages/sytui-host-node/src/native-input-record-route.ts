import type { InteractionError, InteractionResult } from "@sytui/core";
import type { InputInteractionHost, InputInteractionReceipt } from "./interaction-host.ts";
import type { InputParserEvent } from "./input-parser-types.ts";
import type { NativeInputRecord } from "./native.ts";
import type { SemanticEventTarget } from "./event-decoder.ts";
import {
  validateNativeTarget,
  type NativeIdentityIndex,
  type NativeInputAdmission,
} from "./native-interaction-evidence.ts";

function routeError(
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

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function staleError(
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
      "discard stale native evidence or input and wait for the next committed sequence",
    ),
  );
}

function parsePositiveUint64(value: string, label: string): bigint {
  if (!/^[1-9][0-9]*$/u.test(value)) throw new TypeError(`${label} must be positive decimal`);
  const parsed = BigInt(value);
  if (parsed > (1n << 64n) - 1n) throw new RangeError(`${label} exceeds the unsigned 64-bit bound`);
  return parsed;
}

function nativeInputRecordEvent(
  record: NativeInputRecord,
  routeGeneration: string,
): InputParserEvent {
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
): InteractionResult<boolean> {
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
    if (
      transaction !== evidence.commit.transaction ||
      sceneRevision !== evidence.commit.sceneRevision ||
      rootEpoch !== evidence.commit.rootEpoch
    ) {
      return staleError(
        "interaction.native.route",
        `input admitted for native commit ${evidence.commit.transaction}/${evidence.commit.sceneRevision}/${evidence.commit.rootEpoch}`,
        `${transaction}/${sceneRevision}/${rootEpoch}`,
      );
    }
    return success(true);
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a canonical native input admission watermark",
      cause instanceof Error ? cause.message : "malformed input admission watermark",
    );
  }
}

function canonicalDecimal(value: string, label: string): string {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) throw new TypeError(`${label} must be decimal`);
  const parsed = BigInt(value);
  if (parsed > (1n << 64n) - 1n) throw new RangeError(`${label} exceeds the unsigned 64-bit bound`);
  return parsed.toString(10);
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
}

export function prepareNativeInputRecord(
  context: NativeInputRecordRouteContext,
  record: NativeInputRecord,
  admission?: NativeInputAdmission,
): InteractionResult<{
  readonly event: InputParserEvent;
  readonly target: SemanticEventTarget | null;
  readonly sequence: bigint;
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
  const sequence = validateInputRecordSequence(record, context.previousSequence());
  if (!sequence.ok) return sequence;
  if (admission !== undefined) {
    const admitted = validateInputRecordAdmission(admission, evidence, record);
    if (!admitted.ok) return admitted;
  }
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
  if (target !== null) {
    const checked = validateNativeTarget(target, context.sessionGeneration, artifacts, evidence);
    if (!checked.ok) return checked;
  }
  const event = nativeInputRecordEvent(record, context.routeGeneration);
  if (event.type === "mouse" && event.nativeHitTest !== undefined) {
    const receipt = event.nativeHitTest;
    if (receipt !== null) {
      const receiptTarget = {
        session: receipt.targetSession,
        node: receipt.targetId,
        generation: receipt.targetGeneration,
      } satisfies SemanticEventTarget;
      const receiptOwner = {
        session: receipt.ownerSession,
        node: receipt.ownerId,
        generation: receipt.ownerGeneration,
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
      if (target !== null && target.node !== receipt.targetId) {
        return staleError(
          "interaction.native.route",
          "a Rust hit receipt matching the admitted target witness",
          receipt.targetId.toString(10),
        );
      }
    }
  }
  return success({
    event,
    target,
    sequence: sequence.value,
  });
}

function compareReceiptTarget(
  receipt: InputInteractionReceipt,
  target: SemanticEventTarget | null,
): InteractionResult<InputInteractionReceipt> {
  // Pointer capture intentionally keeps dispatching to the captured target
  // even when current native geometry reports another target.
  if (target === null || receipt.targetId === target.node || receipt.pointer?.captured === true)
    return success(receipt);
  return failure(
    routeError(
      "interaction-target-invalid",
      "interaction.native.route",
      `TypeScript route target ${target.node.toString(10)}`,
      receipt.targetId?.toString(10) ?? "none",
      "discard stale native target evidence and publish the current geometry",
    ),
  );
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

async function dispatchNativeInputRecordAsync(
  context: NativeInputRecordRouteContext,
  record: NativeInputRecord,
  admission?: NativeInputAdmission,
): Promise<InteractionResult<InputInteractionReceipt>> {
  const route = prepareNativeInputRecord(context, record, admission);
  if (!route.ok) return route;
  context.setLastEventSequence(route.value.sequence);
  try {
    const result = await context.interaction.dispatchAsync(route.value.event);
    if (!result.ok) return result;
    return compareReceiptTarget(result.value, route.value.target);
  } catch (cause: unknown) {
    return nativeInputRecordRouteFailure(cause);
  }
}

export async function dispatchNativeInputRecordsBatchAsync(
  context: NativeInputRecordRouteContext,
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[] = [],
): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
  if (records.length > context.maxEvents) {
    const rejected = inputRecordLimitFailure(context.maxEvents, records.length);
    return Object.freeze(records.map(() => rejected));
  }
  if (admissions.length !== 0 && admissions.length !== records.length) {
    const rejected = inputRecordAdmissionFailure(admissions.length, records.length);
    return Object.freeze(records.map(() => rejected));
  }
  const results: InteractionResult<InputInteractionReceipt>[] = [];
  for (const [index, record] of records.entries())
    results.push(await dispatchNativeInputRecordAsync(context, record, admissions[index]));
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
  return success(null);
}

export function nativeInputRecordRouteFailure(cause: unknown): InteractionResult<never> {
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
