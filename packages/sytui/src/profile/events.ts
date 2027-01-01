import type { NativeInputRecord, SemanticEvent } from "../host/index.ts";
import type { DirectInputHooks } from "../direct-event-types.ts";
import type { FrameTrigger, FrameProfiler } from "./profiler.ts";

function semanticTrigger(event: SemanticEvent): FrameTrigger | null {
  return event.kind === "key" || event.kind === "pointer" || event.kind === "resize"
    ? event.kind
    : null;
}

function recordTrigger(record: NativeInputRecord): FrameTrigger | null {
  const { type } = record.event;
  if (type === "key" || type === "text" || type === "paste") return "key";
  if (type === "mouse") return "pointer";
  return type === "resize" ? "resize" : null;
}

/**
 * The input hooks with the profiler on the outside: every input names its frame's trigger, and the
 * overlay chord is consumed before the application sees it.
 */
export function profileEvents(events: DirectInputHooks, profiler: FrameProfiler): DirectInputHooks {
  return {
    ...(events.fields === undefined ? {} : { fields: events.fields }),
    acceptCommit: (commit, published) => events.acceptCommit(commit, published),
    announceLayouts: () => events.announceLayouts(),
    preRouteEvent: (event) => {
      const trigger = semanticTrigger(event);
      if (trigger !== null) profiler.input(trigger);
      if (event.kind === "key" && event.phase === "press") {
        if (profiler.handleKey(event.key, event.modifiers)) return true;
      }
      return events.preRouteEvent(event);
    },
    preRouteRecord: (record, run) => {
      const trigger = recordTrigger(record);
      if (trigger !== null) profiler.input(trigger);
      const { event } = record;
      if (event.type === "key" && (event.eventType ?? "press") === "press") {
        if (profiler.handleKey(event.key, event.modifiers)) return true;
      }
      return events.preRouteRecord(record, run);
    },
    capturesInterrupt: () => events.capturesInterrupt(),
    pressReceiver: (column, row) => events.pressReceiver(column, row),
    preRouteKey: (event) => {
      profiler.input("key");
      if (event.eventType !== "release" && profiler.handleKey(event.key, event.modifiers)) {
        return true;
      }
      return events.preRouteKey(event);
    },
    watchSuspendKey: (listener) => events.watchSuspendKey(listener),
    revealByText: () => events.revealByText(),
    postRouteKey: (event, receipt) => events.postRouteKey(event, receipt),
    postRouteEvent: (event, receipt) => events.postRouteEvent(event, receipt),
    postRouteRecord: (record, receipt) => events.postRouteRecord(record, receipt),
    focusedNode: (published) => events.focusedNode(published),
    keyboardContext: (published) => events.keyboardContext(published),
    syncFocus: () => events.syncFocus(),
    cancelPointers: () => events.cancelPointers(),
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
