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
  expected: number;
  readonly admissionContext: NativeInputAdmissionContext | null;
  readonly events: InputParserEvent[];
  readonly receipts: InputInteractionReceipt[];
  readonly resolve: (result: NodeTerminalNativeInputResult) => void;
  readonly reject: (error: unknown) => void;
  received: number;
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
  const pending = state.pending;
  try {
    const resolvedAdmissions =
      admissions === undefined ? state.inputAdmissions.splice(0, batch.events.length) : admissions;
    if (resolvedAdmissions.length !== 0 && resolvedAdmissions.length !== batch.events.length) {
      throw new Error("native input arrived without a complete admission watermark");
    }
    const routedEvents: InputParserEvent[] = [];
    const routedReceipts: InputInteractionReceipt[] = [];
    const routableEvents: SemanticEvent[] = [];
    const routableAdmissions: NativeInputAdmission[] = [];
    const routableBelongsToRead: boolean[] = [];
    let eventsForRead = 0;
    for (const [index, event] of batch.events.entries()) {
      const admission = resolvedAdmissions[index];
      const belongsToRead = nativeInputBelongsToRead(pending?.admissionContext ?? null, admission);
      const input = nativeReadEvent(event, routeBridge.routeGeneration);
      if (belongsToRead) {
        eventsForRead += 1;
        if (input !== null) routedEvents.push(input);
      }
      if (state.consumeInterrupts && isNativeInterrupt(event)) {
        const result = routeBridge.dispatchConsumed(event, admission);
        if (!result.ok && result.error.code !== "interaction-target-invalid") {
          throw new Error(result.error.remedy);
        }
        continue;
      }
      routableEvents.push(event);
      if (admission !== undefined) routableAdmissions.push(admission);
      routableBelongsToRead.push(belongsToRead);
    }
    const routableBatch: SemanticEventBatch = Object.freeze({
      revision: batch.revision,
      events: Object.freeze(routableEvents),
    });
    let results: NativeRouteResults = Object.freeze([]);
    const route = async (): Promise<void> => {
      results = await routeBridge.dispatchBatchAsync(routableBatch, routableAdmissions);
    };
    if (state.suppressNativeResize === undefined) await route();
    else await state.suppressNativeResize(route);
    for (const [index, result] of results.entries()) {
      const event = routableEvents[index];
      if (event === undefined) throw new Error("native input route result has no source event");
      if (!result.ok) {
        if (result.error.code !== "interaction-target-invalid") {
          throw new Error(result.error.remedy);
        }
      } else if (result.value !== null && routableBelongsToRead[index]) {
        routedReceipts.push(result.value);
      }
    }
    if (pending !== null) {
      pending.received += eventsForRead;
      pending.events.push(...routedEvents);
      pending.receipts.push(...routedReceipts);
      if (pending.received >= pending.expected) {
        if (pending.received !== pending.expected) {
          throw new Error("native input route produced more events than its physical read");
        }
        state.setPending(null);
        pending.resolve(
          Object.freeze({
            events: Object.freeze([...pending.events]),
            receipts: Object.freeze([...pending.receipts]),
          }),
        );
      }
    }
  } catch (error: unknown) {
    if (pending === state.pending) {
      state.setPending(null);
      pending?.reject(error);
    }
    throw error;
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
  const admissionContext =
    state.lastNativeCommit === null
      ? null
      : Object.freeze({
          transaction: state.lastNativeCommit.transaction,
          sceneRevision: String(state.lastNativeCommit.sceneRevision),
          rootEpoch: String(state.lastNativeCommit.rootEpoch),
        });
  let pending: PendingNativeInput | undefined;
  const result = new Promise<NodeTerminalNativeInputResult>((resolve, reject) => {
    pending = {
      expected: 0,
      admissionContext,
      events: [],
      receipts: [],
      received: 0,
      resolve,
      reject,
    };
    state.setPending(pending);
  });
  void result.catch(() => undefined);
  let eventCount: number;
  try {
    eventCount = state.session.feedInput(new Uint8Array(bytes));
  } catch (error: unknown) {
    state.rejectPending(error);
    throw error;
  }
  if (eventCount === 0) {
    state.setPending(null);
    return;
  }
  const activePending = pending;
  if (activePending === undefined) {
    const error = new Error("native input admission was not initialized");
    state.rejectPending(error);
    throw error;
  }
  activePending.expected = eventCount;
  if (state.session.drainInputEventsWithProvenance === undefined) {
    const commit = state.lastNativeCommit;
    if (commit === null) {
      const error = new Error("native input arrived before a native commit witness");
      state.rejectPending(error);
      throw error;
    }
    if (state.inputAdmissions.length + eventCount > state.maxAdmissions) {
      const error = new Error("native input admission watermark queue is full");
      state.rejectPending(error);
      throw error;
    }
    const admission: NativeInputAdmission = Object.freeze({
      transaction: commit.transaction,
      sceneRevision: String(commit.sceneRevision),
      rootEpoch: String(commit.rootEpoch),
    });
    for (let index = 0; index < eventCount; index += 1) state.inputAdmissions.push(admission);
  }
  return result;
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
): boolean {
  if (admissionContext === null) return true;
  if (admission === undefined) return false;
  return (
    admission.transaction === admissionContext.transaction &&
    admission.sceneRevision === admissionContext.sceneRevision &&
    admission.rootEpoch === admissionContext.rootEpoch
  );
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

  if (
    children.every(
      (child) =>
        child.kind === "text" &&
        child.children.length === 0 &&
        Object.keys(child.props).every((name) => name === "text"),
    )
  ) {
    const ownText = typeof element.props.text === "string" ? element.props.text : "";
    const childText = children
      .map((child) => (typeof child.props.text === "string" ? child.props.text : ""))
      .join("");
    return Object.freeze({
      ...element,
      props: Object.freeze({ ...element.props, text: `${ownText}${childText}` }),
      children: Object.freeze([]),
    });
  }

  const ownText = typeof element.props.text === "string" ? element.props.text : "";
  const nativeChildren =
    ownText.length === 0
      ? children
      : [
          Object.freeze({
            kind: "text" as const,
            key: null,
            props: Object.freeze({ text: ownText }),
            children: Object.freeze([]),
          }),
          ...children,
        ];
  const { text: _text, ...viewProps } = element.props;
  return Object.freeze({
    ...element,
    kind: "view",
    props: Object.freeze(viewProps),
    children: Object.freeze(nativeChildren),
  });
}
