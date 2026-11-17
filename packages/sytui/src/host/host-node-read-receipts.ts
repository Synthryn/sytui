import type { InputParserEvent } from "./input-parser-types.ts";
import type { NodeHostReadReceipt, NodeTerminalNativeInputResult } from "./host-node-contracts.ts";

export function eventsReceipt(events: readonly InputParserEvent[]): NodeHostReadReceipt {
  return Object.freeze({ outcome: "events" as const, events, error: null });
}

export function mergeNativeInputResults(
  first: NodeTerminalNativeInputResult | undefined,
  second: NodeTerminalNativeInputResult | void,
): NodeTerminalNativeInputResult | null {
  if (first === undefined && second === undefined) return null;
  return Object.freeze({
    events: Object.freeze([...(first?.events ?? []), ...(second?.events ?? [])]),
    receipts: Object.freeze([...(first?.receipts ?? []), ...(second?.receipts ?? [])]),
  });
}

export function nativeEventsReceipt(result: NodeTerminalNativeInputResult): NodeHostReadReceipt {
  return Object.freeze({
    outcome: "events" as const,
    events: Object.freeze([...result.events]),
    error: null,
    nativeRouted: true as const,
    routedReceipts: Object.freeze([...result.receipts]),
  });
}
