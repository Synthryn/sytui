import type {
  InputInteractionReceipt,
  InputParserEvent,
  NativeInputAdmission,
  NativeInteractionRouteBridge,
  NativeSessionHandle,
  SemanticEventBatch,
  NativeCommitEvidence,
  NodeTerminalNativeInputResult,
  SemanticEvent,
} from "@sytui/host-node";
import type { UIElement } from "./public-types.ts";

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
  readonly routableBatch: SemanticEventBatch;
  readonly routableAdmissions: readonly NativeInputAdmission[];
  readonly routableIndexes: readonly number[];
  readonly routableBelongsToRead: readonly boolean[];
  readonly pendingEntries: readonly PendingNativeInputEntry[];
}

type NativeRouteResults = Awaited<ReturnType<NativeInteractionRouteBridge["dispatchBatchAsync"]>>;

export interface NativeInputRouteState {
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly pending: PendingNativeInput | null;
  readonly inputAdmissions: NativeInputAdmission[];
  readonly consumeInterrupts: boolean;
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

export async function routeNativeInput(
  state: NativeInputRouteState,
  batch: SemanticEventBatch,
  admissions?: readonly NativeInputAdmission[],
): Promise<void> {
  const routeBridge = state.routeBridge;
  if (routeBridge === null) throw new Error("native input arrived without an interaction host");
  const pendingAtStart = state.pending;
  try {
    const resolvedAdmissions = resolveNativeInputAdmissions(
      state,
      batch,
      pendingAtStart,
      admissions,
    );
    const work = collectNativeInputRouteWork(
      state,
      routeBridge,
      batch,
      pendingAtStart,
      resolvedAdmissions,
    );
    let results: NativeRouteResults = Object.freeze([]);
    const route = async (): Promise<void> => {
      const routeAdmissions =
        work.routableAdmissions.length === work.routableBatch.events.length
          ? work.routableAdmissions
          : [];
      results = await routeBridge.dispatchBatchAsync(work.routableBatch, routeAdmissions);
    };
    if (state.suppressNativeResize === undefined) await route();
    else await state.suppressNativeResize(route);
    recordNativeRouteReceipts(work, results);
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

function collectNativeInputRouteWork(
  state: NativeInputRouteState,
  routeBridge: NativeInteractionRouteBridge,
  batch: SemanticEventBatch,
  pending: PendingNativeInput | null,
  admissions: readonly (NativeInputAdmission | undefined)[],
): NativeInputRouteWork {
  const routableEvents: SemanticEvent[] = [];
  const routableAdmissions: NativeInputAdmission[] = [];
  const routableIndexes: number[] = [];
  const routableBelongsToRead: boolean[] = [];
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
    if (shouldConsumeNativeEvent(state.consumeInterrupts, event, pending, belongsToRead)) {
      consumeNativeEvent(routeBridge, event, admission);
      continue;
    }
    routableEvents.push(event);
    routableIndexes.push(index);
    routableBelongsToRead.push(belongsToRead);
    if (admission !== undefined) routableAdmissions.push(admission);
  }
  return {
    routableBatch: Object.freeze({
      revision: batch.revision,
      events: Object.freeze(routableEvents),
    }),
    routableAdmissions: Object.freeze(routableAdmissions),
    routableIndexes: Object.freeze(routableIndexes),
    routableBelongsToRead: Object.freeze(routableBelongsToRead),
    pendingEntries,
  };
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

function recordNativeRouteReceipts(work: NativeInputRouteWork, results: NativeRouteResults): void {
  if (results.length !== work.routableBatch.events.length) {
    throw new Error("native input route returned an incomplete result set");
  }
  for (const [index, result] of results.entries()) {
    const event = work.routableBatch.events[index];
    if (event === undefined) throw new Error("native input route result has no source event");
    const sourceIndex = work.routableIndexes[index];
    if (sourceIndex === undefined) throw new Error("native input route result has no source index");
    if (!result.ok) {
      if (result.error.code !== "interaction-target-invalid") {
        throw new Error(result.error.remedy);
      }
    } else if (result.value !== null && work.routableBelongsToRead[index]) {
      const entry = work.pendingEntries.find((candidate) => candidate.sourceIndex === sourceIndex);
      if (entry !== undefined) entry.receipt = result.value;
    }
  }
}

export function feedNativeInput(
  state: NativeInputFeedState,
  bytes: Uint8Array,
): void | Promise<NodeTerminalNativeInputResult> {
  if (state.pending !== null)
    throw new Error("native input admission is already awaiting its route");
  const routeBridge = state.routeBridge;
  if (routeBridge === null) {
    if (state.session.feedInput(new Uint8Array(bytes)) === 0) return;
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
    if (state.session.feedInputWithAdmission === undefined) {
      eventCount = state.session.feedInput(new Uint8Array(bytes));
    } else {
      const acknowledgement = state.session.feedInputWithAdmission(new Uint8Array(bytes));
      eventCount = acknowledgement.count;
      admissionId = acknowledgement.admissionId;
    }
  } catch (error: unknown) {
    if (pending !== undefined) pending.settled = true;
    state.rejectPending(error);
    throw error;
  }
  const activePending = pending;
  if (eventCount === 0) {
    if (activePending !== undefined) activePending.settled = true;
    state.setPending(null);
    return;
  }
  if (activePending === undefined) {
    const error = new Error("native input admission was not initialized");
    state.rejectPending(error);
    throw error;
  }
  activePending.admissionId = admissionId;
  activePending.expected = eventCount;
  if (state.session.drainInputEventsWithProvenance === undefined) {
    if (activePending.admissionContext === null && admissionId === null) {
      const error = new Error("native input arrived before a native commit witness");
      activePending.settled = true;
      state.rejectPending(error);
      throw error;
    }
  }
  settleNativeInput(state, activePending);
  return result;
}

function resolveNativeInputAdmissions(
  state: NativeInputRouteState,
  batch: SemanticEventBatch,
  pending: PendingNativeInput | null,
  admissions: readonly NativeInputAdmission[] | undefined,
): readonly (NativeInputAdmission | undefined)[] {
  if (admissions !== undefined) {
    if (admissions.length !== 0 && admissions.length !== batch.events.length) {
      throw new Error("native input arrived without a complete admission watermark");
    }
    return admissions;
  }
  const queued = state.inputAdmissions.splice(
    0,
    Math.min(state.inputAdmissions.length, batch.events.length),
  );
  if (queued.length === batch.events.length) return queued;
  return Object.freeze(
    batch.events.map((event, index) => {
      const admission = queued[index];
      if (admission !== undefined) return admission;
      const context = pending?.admissionContext;
      if (context === null || context === undefined) return undefined;
      return Object.freeze({ sequence: event.sequence.toString(10), ...context });
    }),
  );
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
  if (event.kind !== "key" || event.phase === "release") return false;
  const controlPrefix = "Control-";
  const hasControlPrefix = event.key.startsWith(controlPrefix);
  const key = (hasControlPrefix ? event.key.slice(controlPrefix.length) : event.key).toLowerCase();
  return key === "c" && (hasControlPrefix || event.modifiers.includes("control"));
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
  readonly modifiers: readonly ("shift" | "alt" | "ctrl" | "meta")[];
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
