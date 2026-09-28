import type {
  InputInteractionReceipt,
  InputParserEvent,
  NativeInputAdmission,
  NativeInputFeedAcknowledgement,
  NativeInputRecord,
  NativeInteractionRouteBridge,
  NativeSessionHandle,
  SemanticEventBatch,
  NativeCommitEvidence,
  NodeTerminalNativeInputResult,
  SemanticEvent,
} from "@sytui/host-node";
import type { UIElement } from "./public-types.ts";
import { isCtrlCInterruptKey } from "./interrupt-key.ts";

export interface NativeInputAdmissionContext {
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
  readonly events: InputParserEvent[];
  readonly receipts: InputInteractionReceipt[];
  readonly resolve: (result: NodeTerminalNativeInputResult) => void;
  readonly reject: (error: unknown) => void;
  /** Prevents a late drain from settling a physical read twice. */
  settled: boolean;
  /** Number of events from the current native admission id. */
  matched: number;
  received: number;
  readonly queued: PendingNativeInputEntry[];
}

interface PendingNativeInputEntry {
  readonly sourceIndex: number;
  readonly event: InputParserEvent | null;
  readonly admissionId: string | null;
  readonly contextMatch: boolean;
  receipt: InputInteractionReceipt | null;
}

interface NativeInputRouteWork {
  readonly consumed: readonly boolean[];
  readonly belongsToRead: readonly boolean[];
  readonly pendingEntries: readonly PendingNativeInputEntry[];
}

type NativeRouteResults = Awaited<ReturnType<NativeInteractionRouteBridge["dispatchBatchAsync"]>>;
type NativeRecordRouteResults = Awaited<
  ReturnType<NativeInteractionRouteBridge["dispatchInputRecordsBatchAsync"]>
>;

export interface NativeInputRouteState {
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly pending: PendingNativeInput | null;
  readonly inputAdmissions: NativeInputAdmission[];
  readonly consumeInterrupts: boolean;
  readonly admitPointerRecord?: ((offset: string | null | undefined) => boolean) | null;
  readonly suppressNativeResize: ((operation: () => Promise<void>) => Promise<void>) | undefined;
  readonly setPending: (pending: PendingNativeInput | null) => void;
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
      pendingAtStart.queued.push(...work.pendingEntries.map((entry) => Object.freeze(entry)));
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

/** Route lossless parser records emitted by the native session worker. */
export async function routeNativeInputRecords(
  state: NativeInputRouteState,
  records: readonly NativeInputRecord[],
  admissions?: readonly NativeInputAdmission[],
): Promise<void> {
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
          state.consumeInterrupts,
          record,
          pendingAtStart,
          belongsToRead,
          state.admitPointerRecord,
        ),
      );
      recordBelongsToRead.push(belongsToRead);
    }
    const work = {
      consumed: Object.freeze(consumed),
      belongsToRead: Object.freeze(recordBelongsToRead),
      pendingEntries,
    };
    await routeNativeInputRecordsInOrder(state, routeBridge, records, resolvedAdmissions, work);
    if (pendingAtStart !== null && !pendingAtStart.settled) {
      pendingAtStart.queued.push(...pendingEntries.map((entry) => Object.freeze(entry)));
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

function consumeNativeRecord(
  routeBridge: NativeInteractionRouteBridge,
  record: NativeInputRecord,
  admission: NativeInputAdmission | undefined,
): void {
  const result = routeBridge.dispatchInputRecordConsumed(record, admission);
  if (!result.ok && result.error.code !== "interaction-target-invalid") {
    throw new Error(result.error.remedy);
  }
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
        shouldConsumeNativeEvent(state.consumeInterrupts, event, pending, belongsToRead),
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
    let results: NativeRouteResults = Object.freeze([]);
    const route = async (): Promise<void> => {
      results = await routeBridge.dispatchBatchAsync(routeBatch, routeAdmissions);
    };
    await route();
    recordNativeRouteReceipts(
      routeBatch.events,
      routableIndexes,
      routableBelongsToRead,
      work.pendingEntries,
      results,
    );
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
      if (consumed) {
        await routeRoutable();
        consumeNativeEvent(routeBridge, event, admission);
        continue;
      }
      routableEvents.push(event);
      routableAdmissions.push(admission);
      routableIndexes.push(index);
      const belongsToRead = work.belongsToRead[index];
      if (belongsToRead === undefined) throw new Error("native input route work is incomplete");
      routableBelongsToRead.push(belongsToRead);
    }
    await routeRoutable();
  };
  if (state.suppressNativeResize === undefined) await route();
  else await state.suppressNativeResize(route);
}

async function routeNativeInputRecordsInOrder(
  state: NativeInputRouteState,
  routeBridge: NativeInteractionRouteBridge,
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[],
  work: NativeInputRouteWork,
): Promise<void> {
  const routableRecords: NativeInputRecord[] = [];
  const routableAdmissions: NativeInputAdmission[] = [];
  const routableIndexes: number[] = [];
  const routableBelongsToRead: boolean[] = [];
  const routeRoutable = async (): Promise<void> => {
    if (routableRecords.length === 0) return;
    const routeAdmissions =
      routableAdmissions.length === routableRecords.length ? routableAdmissions : [];
    let results: NativeRecordRouteResults = Object.freeze([]);
    const route = async (): Promise<void> => {
      results = await routeBridge.dispatchInputRecordsBatchAsync(routableRecords, routeAdmissions);
    };
    await route();
    recordNativeRecordRouteReceipts(
      routableRecords,
      routableIndexes,
      routableBelongsToRead,
      work.pendingEntries,
      results,
    );
    routableRecords.length = 0;
    routableAdmissions.length = 0;
    routableIndexes.length = 0;
    routableBelongsToRead.length = 0;
  };
  const route = async (): Promise<void> => {
    for (const [index, record] of records.entries()) {
      const consumed = work.consumed[index];
      const admission = admissions[index];
      if (consumed === undefined || admission === undefined)
        throw new Error("native input record route work is incomplete");
      if (consumed) {
        await routeRoutable();
        consumeNativeRecord(routeBridge, record, admission);
        continue;
      }
      routableRecords.push(record);
      routableAdmissions.push(admission);
      routableIndexes.push(index);
      const belongsToRead = work.belongsToRead[index];
      if (belongsToRead === undefined)
        throw new Error("native input record route work is incomplete");
      routableBelongsToRead.push(belongsToRead);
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
  if (!result.ok && result.error.code !== "interaction-target-invalid") {
    throw new Error(result.error.remedy);
  }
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
      if (result.error.code !== "interaction-target-invalid") {
        throw new Error(result.error.remedy);
      }
    } else if (result.value !== null && routableBelongsToRead[index]) {
      const entry = pendingEntries.find((candidate) => candidate.sourceIndex === sourceIndex);
      if (entry !== undefined) entry.receipt = result.value;
    }
  }
}

function recordNativeRecordRouteReceipts(
  records: readonly NativeInputRecord[],
  routableIndexes: readonly number[],
  routableBelongsToRead: readonly boolean[],
  pendingEntries: readonly PendingNativeInputEntry[],
  results: NativeRecordRouteResults,
): void {
  if (results.length !== records.length)
    throw new Error("native input record route returned an incomplete result set");
  for (const [index, result] of results.entries()) {
    const sourceIndex = routableIndexes[index];
    if (sourceIndex === undefined) throw new Error("native input record route has no source index");
    if (!result.ok) {
      if (result.error.code !== "interaction-target-invalid") {
        throw new Error(result.error.remedy);
      }
    } else if (routableBelongsToRead[index]) {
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
    if (eventCount === 0) return;
    return;
  }
  const nativeCommit = state.session.lastAppliedCommit?.() ?? state.lastNativeCommit;
  const admissionContext =
    nativeCommit === null
      ? null
      : Object.freeze({
          transaction: nativeCommit.transaction,
          sceneRevision: String(nativeCommit.sceneRevision),
          rootEpoch: String(nativeCommit.rootEpoch),
        });
  let pending: PendingNativeInput | undefined;
  const result = new Promise<NodeTerminalNativeInputResult>((resolve, reject) => {
    pending = {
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
      queued: [],
    };
    state.setPending(pending);
  });
  void result.catch(() => undefined);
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
  } catch (error: unknown) {
    if (pending !== undefined) pending.settled = true;
    state.rejectPending(error);
    throw error;
  }
  const activePending = pending;
  if (activePending === undefined) {
    const error = new Error("native input admission was not initialized");
    state.rejectPending(error);
    throw error;
  }
  try {
    validateNativeAdmissionCount(eventCount, state.maxAdmissions);
  } catch (error: unknown) {
    activePending.settled = true;
    state.rejectPending(error);
    throw error;
  }
  if (eventCount === 0) {
    if (admissionId !== null) {
      const error = new Error("native input admission returned an identifier for an empty feed");
      activePending.settled = true;
      state.rejectPending(error);
      throw error;
    }
    activePending.settled = true;
    state.setPending(null);
    return;
  }
  if (admissionId === null || admissionId.length === 0) {
    const error = new Error("native input admission returned no admission identifier");
    activePending.settled = true;
    state.rejectPending(error);
    throw error;
  }
  activePending.admissionId = admissionId;
  activePending.expected = eventCount;
  settleNativeInput(state, activePending);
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
  if (pending.admissionId === null) return entry.contextMatch;
  if (entry.admissionId === null) return entry.contextMatch;
  return entry.admissionId === pending.admissionId;
}

export function nativeReadEvent(
  event: SemanticEvent,
  routeGeneration: string,
): InputParserEvent | null {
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
        delta: signedNativeDelta(event.deltaRow),
        deltaColumn: signedNativeDelta(event.deltaColumn),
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
  }
}

export function isNativeInterrupt(event: SemanticEvent): boolean {
  return event.kind === "key" && isCtrlCInterruptKey(event);
}

export function nativeInputBelongsToRead(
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
      ...event.modifiers
        .filter((modifier) => modifier !== "control")
        .map((modifier) => (modifier === "shift" ? "shift" : modifier)),
    ]),
  });
}

function signedNativeDelta(value: number): -1 | 0 | 1 {
  return value < 0 ? -1 : value > 0 ? 1 : 0;
}

function nativePointerId(value: bigint): number {
  if (value < 0n || value > 0x7fffffffn)
    throw new RangeError("native pointer identifier exceeds the TypeScript route bound");
  return Number(value);
}

/**
 * The public renderer accepts text primitives with child content, while the
 * retained native tree represents text as a leaf. Lower the compatible form
 * without changing the public render tree or its interaction artifacts.
 */
export function lowerNativeElement(element: UIElement): UIElement {
  const children = element.children.map((child) => lowerNativeElement(child));
  if (element.children.length === 0 && element.kind !== "text") return element;

  const childrenChanged = children.some((child, index) => child !== element.children[index]);
  if (element.kind !== "text") {
    return childrenChanged
      ? Object.freeze({ ...element, children: Object.freeze(children) })
      : element;
  }

  const { text: _text, ...viewProps } = element.props;
  const ownText = typeof element.props.text === "string" ? element.props.text : "";
  const firstChild = children[0];
  const firstChildText =
    firstChild !== undefined &&
    firstChild.kind === "text" &&
    firstChild.children.length === 0 &&
    Object.keys(firstChild.props).every((name) => name === "text") &&
    typeof firstChild.props.text === "string"
      ? firstChild.props.text
      : null;
  const nativeChildren =
    ownText.length === 0 || firstChildText === null
      ? children
      : Object.freeze([
          Object.freeze({
            ...firstChild,
            props: Object.freeze({ ...firstChild.props, text: `${ownText}${firstChildText}` }),
          }),
          ...children.slice(1),
        ]);
  const nativeProps =
    ownText.length === 0 || firstChildText !== null
      ? viewProps
      : Object.freeze({ ...viewProps, text: ownText });
  return Object.freeze({
    ...element,
    kind: "view",
    props: nativeProps,
    children: Object.freeze(nativeChildren),
  });
}
