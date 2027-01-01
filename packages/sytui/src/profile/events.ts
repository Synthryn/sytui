import type { InputInteractionReceipt, NativeInputRecord, SemanticEvent } from "../host/index.ts";
import type { DirectInputHooks } from "../direct-event-types.ts";
import type { FrameTrigger } from "./options.ts";
import type { FrameProfiler } from "./profiler.ts";

/** What an event is as the cause of a frame; null when it is none. */
type InputTrigger = Exclude<FrameTrigger, "state"> | null;

function semanticTrigger(event: SemanticEvent): InputTrigger {
  return event.kind === "key" || event.kind === "pointer" || event.kind === "resize"
    ? event.kind
    : null;
}

function recordTrigger(record: NativeInputRecord): InputTrigger {
  const { type } = record.event;
  if (type === "key" || type === "text" || type === "paste") return "key";
  if (type === "mouse") return "pointer";
  return type === "resize" ? "resize" : null;
}

/**
 * Whether the host draws a frame for a routed input though nothing asked for one. An input it only
 * calls handled can be a text selection's, which gets none.
 */
function draws(receipt: InputInteractionReceipt | null): boolean {
  if (receipt === null || !receipt.handled) return false;
  const { command, keyboard, pointer } = receipt;
  return (
    command !== null ||
    keyboard?.handled === true ||
    pointer?.activated === true ||
    pointer?.cancelled === true ||
    pointer?.captured === true ||
    pointer?.event?.event.defaultPrevented === true
  );
}

/**
 * The input hooks with the profiler on the outside: every input that asks for a frame names
 * it, and the overlay chord is consumed before the application sees it.
 */
export function profileEvents(events: DirectInputHooks, profiler: FrameProfiler): DirectInputHooks {
  const inspector = profiler.options.inspector?.input;
  /** An event a handler took is not routed, so no later hook reports its end. */
  const taken = (consumed: boolean): boolean => {
    if (consumed) profiler.handled(false);
    return consumed;
  };
  const handling = (
    trigger: InputTrigger,
    target: { readonly node: bigint | string } | null,
    arrivedAt?: number,
  ): void => {
    if (trigger === "resize") profiler.resized();
    const named = trigger === "resize" ? null : trigger;
    const pointed = target === null ? null : BigInt(target.node);
    profiler.handling(
      named,
      arrivedAt,
      named === "key" ? (events.styleNodes().focused ?? null) : pointed,
    );
  };
  return {
    ...(events.fields === undefined ? {} : { fields: events.fields }),
    acceptCommit: (commit, published) => events.acceptCommit(commit, published),
    announceLayouts: () => events.announceLayouts(),
    preRouteEvent: (event) => {
      if (inspector?.preRouteEvent(event) === true) return true;
      handling(semanticTrigger(event), "target" in event ? event.target : null);
      if (event.kind === "key" && event.phase === "press") {
        if (profiler.handleKey(event.key, event.modifiers)) return taken(true);
      }
      return taken(events.preRouteEvent(event));
    },
    preRouteRecord: (record, run) => {
      if (inspector?.preRouteRecord(record, run) === true) return true;
      handling(recordTrigger(record), record.target, record.arrivedAtMs);
      const { event } = record;
      if (event.type === "key" && (event.eventType ?? "press") === "press") {
        if (profiler.handleKey(event.key, event.modifiers)) return taken(true);
      }
      return taken(events.preRouteRecord(record, run));
    },
    capturesInterrupt: () => events.capturesInterrupt(),
    pressReceiver: (column, row) => events.pressReceiver(column, row),
    preRouteKey: (event) => {
      if (inspector?.preRouteKey(event) === true) return true;
      handling("key", null);
      if (event.eventType !== "release" && profiler.handleKey(event.key, event.modifiers)) {
        return taken(true);
      }
      return taken(events.preRouteKey(event));
    },
    watchSuspendKey: (listener) => events.watchSuspendKey(listener),
    revealByText: () => events.revealByText(),
    postRouteKey: (event, receipt) => {
      events.postRouteKey(event, receipt);
      profiler.handled(draws(receipt));
    },
    postRouteEvent: (event, receipt) => {
      events.postRouteEvent(event, receipt);
      profiler.handled(draws(receipt));
    },
    postRouteRecord: (record, receipt) => {
      events.postRouteRecord(record, receipt);
      profiler.handled(draws(receipt));
    },
    focusedNode: (published) => events.focusedNode(published),
    keyboardContext: (published) => events.keyboardContext(published),
    syncFocus: () => events.syncFocus(),
    cancelPointers: () => {
      // The one hook a resize of the terminal calls: it is no input record, and the surface changes
      // under the pointers for no other reason.
      profiler.resized();
      events.cancelPointers();
    },
    releasePointers: () => events.releasePointers(),
    focusAhead: (node) => events.focusAhead(node),
    blurCovered: () => events.blurCovered(),
    styleNodes: () => events.styleNodes(),
    takeScroll: () => events.takeScroll(),
    returnScroll: (scroll) => events.returnScroll(scroll),
    get selectionScroller() {
      return events.selectionScroller;
    },
    pressKeepsText: (node) => events.pressKeepsText(node),
    selectableBoxes: (node) => events.selectableBoxes(node),
    selectionStarted: () => events.selectionStarted(),
    pointerHeld: () => events.pointerHeld(),
    focusStaysPut: (node) => events.focusStaysPut(node),
  };
}
