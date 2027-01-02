import { unreachable } from "./runtime/unreachable.ts";
import { observeRejection } from "./runtime/promise-observation.ts";
import type {
  InputInteractionReceipt,
  InputEvent,
  NativeInputAdmission,
  NativeInputFeedAcknowledgement,
  NativeInputRecord,
  NativeInteractionRouteBridge,
  NativeSessionHandle,
  SemanticEventBatch,
  NativeCommitEvidence,
  NodeTerminalNativeInputResult,
  SemanticEvent,
} from "./host/index.ts";
import type { DirectInputHooks } from "./direct-event-types.ts";
import { isCtrlCInterruptKey } from "./host/interrupt-key.ts";
import { lastAppliedWitness } from "./host/native-applied-witness-reader.ts";
import { withArrival } from "./host/native-input-private.ts";
import { pointerSign } from "./runtime/sign.ts";
import {
  routeNativeInputRecordsInOrder,
  tolerateNativeRouteRejection,
} from "./native-facade-input-records.ts";
import { append } from "./runtime/append.ts";

interface NativeInputAdmissionContext {
  readonly transaction: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
}

export interface PendingNativeInput {
  /** Native admission count is learned after the session queues the bytes. */
  expected: number | null;
  /** Native admission identifier is returned atomically with the count. */
  admissionId: string | null;
  readonly admissionContext: NativeInputAdmissionContext | null;
  readonly events: InputEvent[];
  readonly receipts: InputInteractionReceipt[];
  readonly resolve: (result: NodeTerminalNativeInputResult) => void;
  readonly reject: (error: unknown) => void;
  /** Settles once the read was routed or given up. */
  readonly result: Promise<NodeTerminalNativeInputResult>;
  /** Prevents a late drain from settling a physical read twice. */
  settled: boolean;
  /** Events matched to this read's admission id. */
  matched: number;
  received: number;
  readonly queued: PendingNativeInputEntry[];
}

export interface PendingNativeInputEntry {
  readonly sourceIndex: number;
  readonly event: InputEvent | null;
  readonly admissionId: string | null;
  readonly contextMatch: boolean;
  receipt: InputInteractionReceipt | null;
}

export interface NativeInputRouteWork {
  readonly consumed: readonly boolean[];
  readonly belongsToRead: readonly boolean[];
  readonly pendingEntries: readonly PendingNativeInputEntry[];
}

type NativeRouteResults = Awaited<ReturnType<NativeInteractionRouteBridge["dispatchBatchAsync"]>>;

export interface NativeInputRouteState {
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly pending: PendingNativeInput | null;
  readonly inputAdmissions: NativeInputAdmission[];
  readonly consumeInterrupts: boolean;
  readonly admitPointerRecord?: ((offset: string | null | undefined) => boolean) | null;
  readonly arrivedAt?: (offset: string | null | undefined) => number | undefined;
  readonly suppressNativeResize: ((operation: () => Promise<void>) => Promise<void>) | undefined;
  readonly setPending: (pending: PendingNativeInput | null) => void;
  /** The direct React path's event seams; absent (inert) for every other root. */
  readonly directEvents?: DirectInputHooks | null;
  /** Runs as each event's turn comes: the ones before it are handled. */
  readonly onHandling?: () => void;
}

export interface NativeInputFeedState {
  readonly session: NativeSessionHandle;
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly pending: PendingNativeInput | null;
  readonly lastNativeCommit: NativeCommitEvidence | null;
  readonly inputAdmissions: NativeInputAdmission[];
  readonly maxAdmissions: number;
  readonly setPending: (pending: PendingNativeInput | null) => void;
  readonly rejectPending: (error: unknown) => void;
}

type NativeInputAdmissionOperation = () => number | NativeInputFeedAcknowledgement;

export async function routeNativeInput(
  state: NativeInputRouteState,
  batch: SemanticEventBatch,
  admissions?: readonly NativeInputAdmission[],
): Promise<void> {
  const routeBridge = state.routeBridge;
  if (routeBridge === null) throw new Error("native input arrived without an interaction host");
  const pendingAtStart = state.pending;
  try {
    const resolvedAdmissions = resolveNativeInputAdmissions(batch, admissions);
    const work = collectNativeInputRouteWork(
      state,
      routeBridge,
      batch,
      pendingAtStart,
      resolvedAdmissions,
    );
    await routeNativeInputInOrder(state, routeBridge, batch, resolvedAdmissions, work);
    if (pendingAtStart !== null && !pendingAtStart.settled) {
      append(
        pendingAtStart.queued,
        work.pendingEntries.map((entry) => Object.freeze(entry)),
      );
      settleNativeInput(state, pendingAtStart);
    }
  } catch (error: unknown) {
    if (pendingAtStart !== null && pendingAtStart === state.pending && !pendingAtStart.settled) {
      pendingAtStart.settled = true;
      state.setPending(null);
      pendingAtStart.reject(error);
    }
    throw error;
  }
}

export async function routeNativeInputRecords(
  state: NativeInputRouteState,
  received: readonly NativeInputRecord[],
  admissions?: readonly NativeInputAdmission[],
): Promise<void> {
  // A click is timed by when it arrived, not by when a busy app gets to it.
  const records = received.map((record) => {
    if (record.event.type !== "mouse") return record;
    const arrivedAtMs = state.arrivedAt?.(record.inputOffset);
    return arrivedAtMs === undefined ? record : withArrival(record, arrivedAtMs);
  });
  const routeBridge = state.routeBridge;
  if (routeBridge === null) throw new Error("native input arrived without an interaction host");
  const pendingAtStart = state.pending;
  try {
    const resolvedAdmissions = resolveNativeRecordAdmissions(records, admissions);
    const consumed: boolean[] = [];
    const recordBelongsToRead: boolean[] = [];
    const pendingEntries: PendingNativeInputEntry[] = [];
    for (const [index, record] of records.entries()) {
      const admission = resolvedAdmissions[index];
      const belongsToRead = nativeInputBelongsToRead(
        pendingAtStart?.admissionContext ?? null,
        admission,
        pendingAtStart?.admissionId ?? null,
      );
      const admissionId = nativeInputAdmissionId(admission);
      if (pendingAtStart !== null && !pendingAtStart.settled) {
        pendingEntries.push({
          sourceIndex: index,
          event: record.event,
          admissionId,
          contextMatch: belongsToRead,
          receipt: null,
        });
      }
      consumed.push(
        shouldConsumeNativeRecord(
          interruptsConsumed(state),
          record,
          pendingAtStart,
          belongsToRead,
          state.admitPointerRecord,
        ),
      );
      recordBelongsToRead.push(belongsToRead);
    }
    let start = 0;
    while (start < records.length) {
      const first = resolvedAdmissions[start];
      if (first === undefined) throw new Error("native input record admission is incomplete");
      let end = start + 1;
      while (end < records.length) {
        const current = resolvedAdmissions[end];
        if (
          current === undefined ||
          current.transaction !== first.transaction ||
          current.sceneRevision !== first.sceneRevision ||
          current.rootEpoch !== first.rootEpoch
        ) {
          break;
        }
        end += 1;
      }
      const segmentRecords = records.slice(start, end);
      const segmentAdmissions = resolvedAdmissions.slice(start, end);
      const segmentEntries = pendingEntries
        .slice(start, end)
        .map((entry, index) => ({ ...entry, sourceIndex: index }));
      const segmentWork: NativeInputRouteWork = {
        consumed: consumed.slice(start, end),
        belongsToRead: recordBelongsToRead.slice(start, end),
        pendingEntries: segmentEntries,
      };
      await routeNativeInputRecordsInOrder(
        state,
        routeBridge,
        segmentRecords,
        segmentAdmissions,
        segmentWork,
      );
      if (pendingAtStart !== null && !pendingAtStart.settled) {
        append(
          pendingAtStart.queued,
          segmentEntries.map((entry) => Object.freeze(entry)),
        );
        settleNativeInput(state, pendingAtStart);
      }
      start = end;
    }
  } catch (error: unknown) {
    if (pendingAtStart !== null && pendingAtStart === state.pending && !pendingAtStart.settled) {
      pendingAtStart.settled = true;
      state.setPending(null);
      pendingAtStart.reject(error);
    }
    throw error;
  }
}

function resolveNativeRecordAdmissions(
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[] | undefined,
): readonly NativeInputAdmission[] {
  return requireCompleteNativeAdmissions(
    records,
    admissions,
    (record) => record.sequence,
    "native input records",
  );
}

/** Ctrl+C closes the app instead of being routed, unless the focused element takes it. */
function interruptsConsumed(state: NativeInputRouteState): boolean {
  return state.consumeInterrupts && state.directEvents?.capturesInterrupt() !== true;
}

function shouldConsumeNativeRecord(
  consumeInterrupts: boolean,
  record: NativeInputRecord,
  pending: PendingNativeInput | null,
  belongsToRead: boolean,
  admitPointerRecord: ((offset: string | null | undefined) => boolean) | null | undefined,
): boolean {
  if (
    record.event.type === "mouse" &&
    admitPointerRecord !== null &&
    admitPointerRecord !== undefined &&
    !admitPointerRecord(record.inputOffset)
  )
    return true;
  if (consumeInterrupts && isNativeInputRecordInterrupt(record)) return true;
  return record.event.type === "resize" && (pending === null || !belongsToRead);
}

function isNativeInputRecordInterrupt(record: NativeInputRecord): boolean {
  const event = record.event;
  return event.type === "key" && isCtrlCInterruptKey(event);
}

function collectNativeInputRouteWork(
  state: NativeInputRouteState,
  routeBridge: NativeInteractionRouteBridge,
  batch: SemanticEventBatch,
  pending: PendingNativeInput | null,
  admissions: readonly (NativeInputAdmission | undefined)[],
): NativeInputRouteWork {
  const consumed: boolean[] = [];
  const eventBelongsToRead: boolean[] = [];
  const pendingEntries: PendingNativeInputEntry[] = [];
  for (const [index, event] of batch.events.entries()) {
    const admission = admissions[index];
    const belongsToRead = nativeInputBelongsToRead(
      pending?.admissionContext ?? null,
      admission,
      pending?.admissionId ?? null,
    );
    const admissionId = nativeInputAdmissionId(admission);
    const input = nativeReadEvent(event, routeBridge.routeGeneration);
    if (pending !== null && !pending.settled) {
      // Count stale admissions too. They are still the native event count
      // returned for this physical read and must not strand the reader.
      pendingEntries.push({
        sourceIndex: index,
        event: input,
        admissionId,
        contextMatch: belongsToRead,
        receipt: null,
      });
    }
    consumed.push(
      (event.kind === "pointer" &&
        state.admitPointerRecord !== null &&
        state.admitPointerRecord !== undefined) ||
        shouldConsumeNativeEvent(interruptsConsumed(state), event, pending, belongsToRead),
    );
    eventBelongsToRead.push(belongsToRead);
  }
  return {
    consumed: Object.freeze(consumed),
    belongsToRead: Object.freeze(eventBelongsToRead),
    pendingEntries,
  };
}

async function routeNativeInputInOrder(
  state: NativeInputRouteState,
  routeBridge: NativeInteractionRouteBridge,
  batch: SemanticEventBatch,
  admissions: readonly NativeInputAdmission[],
  work: NativeInputRouteWork,
): Promise<void> {
  const hooks = state.directEvents ?? null;
  const routableEvents: SemanticEvent[] = [];
  const routableAdmissions: NativeInputAdmission[] = [];
  const routableIndexes: number[] = [];
  const routableBelongsToRead: boolean[] = [];
  const routeRoutable = async (): Promise<void> => {
    if (routableEvents.length === 0) return;
    const routeBatch = Object.freeze({
      revision: batch.revision,
      events: Object.freeze([...routableEvents]),
    });
    const routeAdmissions =
      routableAdmissions.length === routeBatch.events.length ? routableAdmissions : [];
    const results = await routeBridge.dispatchBatchAsync(routeBatch, routeAdmissions);
    recordNativeRouteReceipts(
      routeBatch.events,
      routableIndexes,
      routableBelongsToRead,
      work.pendingEntries,
      results,
    );
    if (hooks !== null) {
      for (const [index, event] of routeBatch.events.entries()) {
        const result = results[index];
        hooks.postRouteEvent(event, result !== undefined && result.ok ? result.value : null);
      }
    }
    routableEvents.length = 0;
    routableAdmissions.length = 0;
    routableIndexes.length = 0;
    routableBelongsToRead.length = 0;
  };
  const route = async (): Promise<void> => {
    for (const [index, event] of batch.events.entries()) {
      const consumed = work.consumed[index];
      const admission = admissions[index];
      if (consumed === undefined || admission === undefined)
        throw new Error("native input route work is incomplete");
      state.onHandling?.();
      if (consumed) {
        await routeRoutable();
        consumeNativeEvent(routeBridge, event, admission);
        continue;
      }
      if (hooks !== null) {
        // Handlers read the focus and hover the previous event left behind.
        await routeRoutable();
        if (hooks.preRouteEvent(event)) {
          consumeNativeEvent(routeBridge, event, admission);
          continue;
        }
      }
      routableEvents.push(event);
      routableAdmissions.push(admission);
      routableIndexes.push(index);
      const belongsToRead = work.belongsToRead[index];
      if (belongsToRead === undefined) throw new Error("native input route work is incomplete");
      routableBelongsToRead.push(belongsToRead);
      if (hooks !== null) await routeRoutable();
    }
    await routeRoutable();
  };
  if (state.suppressNativeResize === undefined) await route();
  else await state.suppressNativeResize(route);
}

function shouldConsumeNativeEvent(
  consumeInterrupts: boolean,
  event: SemanticEvent,
  pending: PendingNativeInput | null,
  belongsToRead: boolean,
): boolean {
  if (consumeInterrupts && isNativeInterrupt(event)) return true;
  return event.kind === "resize" && (pending === null || !belongsToRead);
}

function consumeNativeEvent(
  routeBridge: NativeInteractionRouteBridge,
  event: SemanticEvent,
  admission: NativeInputAdmission | undefined,
): void {
  const result = routeBridge.dispatchConsumed(event, admission);
  if (!result.ok) tolerateNativeRouteRejection(result.error, event.kind);
}

function recordNativeRouteReceipts(
  events: readonly SemanticEvent[],
  routableIndexes: readonly number[],
  routableBelongsToRead: readonly boolean[],
  pendingEntries: readonly PendingNativeInputEntry[],
  results: NativeRouteResults,
): void {
  if (results.length !== events.length) {
    throw new Error("native input route returned an incomplete result set");
  }
  for (const [index, result] of results.entries()) {
    const event = events[index];
    if (event === undefined) throw new Error("native input route result has no source event");
    const sourceIndex = routableIndexes[index];
    if (sourceIndex === undefined) throw new Error("native input route result has no source index");
    if (!result.ok) {
      tolerateNativeRouteRejection(result.error, event.kind);
    } else if (result.value !== null && routableBelongsToRead[index]) {
      const entry = pendingEntries.find((candidate) => candidate.sourceIndex === sourceIndex);
      if (entry !== undefined) entry.receipt = result.value;
    }
  }
}

export function feedNativeInput(
  state: NativeInputFeedState,
  bytes: Uint8Array,
): void | Promise<NodeTerminalNativeInputResult> {
  return admitNativeInput(state, () => {
    if (state.session.feedInputWithAdmission === undefined) {
      return state.session.feedInput(new Uint8Array(bytes));
    }
    return state.session.feedInputWithAdmission(new Uint8Array(bytes));
  });
}

export function admitNativeInput(
  state: NativeInputFeedState,
  operation: NativeInputAdmissionOperation,
): void | Promise<NodeTerminalNativeInputResult> {
  if (state.pending !== null)
    throw new Error("native input admission is already awaiting its route");
  const routeBridge = state.routeBridge;
  if (routeBridge === null) {
    const acknowledgement = operation();
    const eventCount =
      typeof acknowledgement === "number" ? acknowledgement : acknowledgement.count;
    validateNativeAdmissionCount(eventCount, state.maxAdmissions);
    return;
  }
  const applied = lastAppliedWitness(state.session) ?? state.lastNativeCommit;
  const admissionContext =
    applied === null
      ? null
      : Object.freeze({
          transaction: applied.transaction,
          sceneRevision: String(applied.sceneRevision),
          rootEpoch: String(applied.rootEpoch),
        });
  const {
    promise: result,
    resolve,
    reject,
  } = Promise.withResolvers<NodeTerminalNativeInputResult>();
  const pending: PendingNativeInput = {
    expected: null,
    admissionId: null,
    admissionContext,
    events: [],
    receipts: [],
    settled: false,
    matched: 0,
    received: 0,
    resolve,
    reject,
    result,
    queued: [],
  };
  state.setPending(pending);
  observeRejection(result);
  let eventCount: number;
  let admissionId: string | null = null;
  try {
    const acknowledgement = operation();
    if (typeof acknowledgement === "number") {
      eventCount = acknowledgement;
    } else {
      eventCount = acknowledgement.count;
      admissionId = acknowledgement.admissionId;
    }
    validateNativeAdmissionCount(eventCount, state.maxAdmissions);
    if (eventCount === 0 && admissionId !== null) {
      throw new Error("native input admission returned an identifier for an empty feed");
    }
    if (eventCount !== 0 && (admissionId === null || admissionId.length === 0)) {
      throw new Error("native input admission returned no admission identifier");
    }
  } catch (error: unknown) {
    pending.settled = true;
    state.rejectPending(error);
    throw error;
  }
  if (eventCount === 0) {
    pending.settled = true;
    state.setPending(null);
    return;
  }
  pending.admissionId = admissionId;
  pending.expected = eventCount;
  settleNativeInput(state, pending);
  return result;
}

function validateNativeAdmissionCount(count: number, maximum: number): void {
  if (
    !Number.isSafeInteger(maximum) ||
    maximum < 0 ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > maximum
  ) {
    throw new Error(`native input admission count must be within 0..${String(maximum)}`);
  }
}

function resolveNativeInputAdmissions(
  batch: SemanticEventBatch,
  admissions: readonly NativeInputAdmission[] | undefined,
): readonly NativeInputAdmission[] {
  return requireCompleteNativeAdmissions(
    batch.events,
    admissions,
    (event) => event.sequence.toString(10),
    "native input",
  );
}

function requireCompleteNativeAdmissions<Event>(
  events: readonly Event[],
  admissions: readonly NativeInputAdmission[] | undefined,
  sequence: (event: Event) => string,
  operation: string,
): readonly NativeInputAdmission[] {
  if (admissions === undefined || admissions.length !== events.length) {
    throw new Error(`${operation} arrived without a complete admission watermark`);
  }
  for (const [index, admission] of admissions.entries()) {
    const event = events[index];
    if (
      admission === undefined ||
      typeof admission.admissionId !== "string" ||
      admission.admissionId.length === 0
    ) {
      throw new Error(`${operation} arrived without an admission identifier`);
    }
    if (event === undefined || admission.sequence !== sequence(event)) {
      throw new Error(`${operation} admission sequence does not match its event`);
    }
  }
  return admissions;
}

function settleNativeInput(
  state: Pick<NativeInputRouteState, "setPending">,
  pending: PendingNativeInput,
): void {
  if (pending.settled || pending.expected === null) return;
  while (pending.queued.length > 0) {
    const entry = pending.queued.shift();
    if (entry === undefined) break;
    pending.received += 1;
    const stale = pendingEntryIsStale(pending, entry);
    if (stale) continue;
    const belongsToRead = pendingEntryBelongsToRead(pending, entry);
    pending.matched += 1;
    if (belongsToRead && entry.event !== null) pending.events.push(entry.event);
    if (belongsToRead && entry.receipt !== null) pending.receipts.push(entry.receipt);
  }
  const completed =
    pending.admissionId === null
      ? pending.received >= pending.expected
      : pending.matched >= pending.expected;
  if (!completed) return;
  pending.settled = true;
  pending.queued.length = 0;
  state.setPending(null);
  pending.resolve(
    Object.freeze({
      events: Object.freeze([...pending.events]),
      receipts: Object.freeze([...pending.receipts]),
    }),
  );
}

function pendingEntryIsStale(pending: PendingNativeInput, entry: PendingNativeInputEntry): boolean {
  return (
    pending.admissionId !== null &&
    entry.admissionId !== null &&
    entry.admissionId !== pending.admissionId
  );
}

function pendingEntryBelongsToRead(
  pending: PendingNativeInput,
  entry: PendingNativeInputEntry,
): boolean {
  if (pending.admissionId === null || entry.admissionId === null) return entry.contextMatch;
  return entry.admissionId === pending.admissionId;
}

function nativeReadEvent(event: SemanticEvent, routeGeneration: string): InputEvent | null {
  switch (event.kind) {
    case "key": {
      const key = nativeKeyParts(event);
      const input = Object.freeze({
        type: "key" as const,
        key: key.key,
        modifiers: Object.freeze(key.modifiers),
        eventType: event.phase,
        ...(event.text === null ? {} : { text: event.text }),
        routeGeneration,
      });
      if (
        event.phase === "press" &&
        event.text !== null &&
        event.modifiers.length === 0 &&
        event.key === event.text
      ) {
        return Object.freeze({
          type: "text" as const,
          text: event.text,
          routeGeneration,
          sourceKeyEvent: input,
        });
      }
      return input;
    }
    case "pointer":
      return Object.freeze({
        type: "mouse" as const,
        action: event.phase,
        button: event.button,
        column: event.column,
        row: event.row,
        delta: pointerSign(event.deltaRow),
        deltaColumn: pointerSign(event.deltaColumn),
        modifiers: Object.freeze(
          event.modifiers.map((modifier) => (modifier === "control" ? "ctrl" : modifier)),
        ),
        pointerId: nativePointerId(event.pointer),
        device: "unknown" as const,
        isPrimary: true,
        contactCount: 1,
        contactPolicy: "single-primary" as const,
        routeGeneration,
      });
    case "focus":
      return Object.freeze({ type: "focus" as const, focused: event.focused, routeGeneration });
    case "resize":
      return Object.freeze({
        type: "resize" as const,
        columns: event.columns,
        rows: event.rows,
        routeGeneration,
      });
    case "command":
    case "diagnostic":
    case "lifecycle":
      return null;
    default:
      return unreachable(event);
  }
}

function isNativeInterrupt(event: SemanticEvent): boolean {
  return event.kind === "key" && isCtrlCInterruptKey(event);
}

function nativeInputBelongsToRead(
  admissionContext: NativeInputAdmissionContext | null,
  admission: NativeInputAdmission | undefined,
  expectedAdmissionId: string | null = null,
): boolean {
  const admissionId = nativeInputAdmissionId(admission);
  if (expectedAdmissionId !== null && admissionId !== null) {
    return admissionId === expectedAdmissionId;
  }
  if (admissionContext === null) return true;
  if (admission === undefined) return false;
  return (
    admission.transaction === admissionContext.transaction &&
    admission.sceneRevision === admissionContext.sceneRevision &&
    admission.rootEpoch === admissionContext.rootEpoch
  );
}

function nativeInputAdmissionId(admission: NativeInputAdmission | undefined): string | null {
  if (admission === undefined) return null;
  return admission.admissionId ?? null;
}

function nativeKeyParts(event: Extract<SemanticEvent, { readonly kind: "key" }>): Readonly<{
  readonly key: string;
  readonly modifiers: readonly ("shift" | "alt" | "ctrl" | "meta" | "super" | "hyper")[];
}> {
  const controlPrefix = "Control-";
  const controlKey =
    event.key.startsWith(controlPrefix) && event.key.length > controlPrefix.length
      ? event.key.slice(controlPrefix.length)
      : null;
  return Object.freeze({
    key: controlKey ?? event.key,
    modifiers: Object.freeze([
      ...(controlKey === null && !event.modifiers.includes("control") ? [] : ["ctrl" as const]),
      ...event.modifiers.filter((modifier) => modifier !== "control"),
    ]),
  });
}

function nativePointerId(value: bigint): number {
  if (value < 0n || value > 0x7fffffffn)
    throw new RangeError("native pointer identifier exceeds the TypeScript route bound");
  return Number(value);
}
