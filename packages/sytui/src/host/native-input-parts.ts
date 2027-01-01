import type {
  InputArrivalRange,
  NodeTerminalNativeInputIngress,
  NodeTerminalNativeInputResult,
} from "./host-node-contracts.ts";
import { mergeNativeInputResults } from "./host-node-read-receipts.ts";
import { isNativeRefusedForNow, retryWhileNativeBackpressured } from "./native-backpressure.ts";
import {
  nativeInputDeadlineExpired,
  refreshNativeInputDeadline,
  type NativeInputDeadlineState,
} from "./native-input-deadline.ts";

/** Below this size a refused feed is not split further: it cannot hold more events than a feed takes. */
const SMALLEST_INPUT_PART_BYTES = 256;

/** The part of `ranges` inside `[from, to)`, measured from `from`. */
function arrivalRangesWithin(
  ranges: readonly InputArrivalRange[] | undefined,
  from: number,
  to: number,
): readonly InputArrivalRange[] | undefined {
  if (ranges === undefined) return undefined;
  return Object.freeze(
    ranges
      .filter((range) => range.start < to && range.end > from)
      .map((range) =>
        Object.freeze({
          start: Math.max(range.start, from) - from,
          end: Math.min(range.end, to) - from,
          sequenceStartArrival: range.sequenceStartArrival,
          ...(range.arrivedAtMs === undefined ? {} : { arrivedAtMs: range.arrivedAtMs }),
        }),
      ),
  );
}

/**
 * Feed terminal input, in halves when the native parser refuses the whole. One read can hold more
 * events than a feed accepts (a large paste from a terminal without bracketed paste, or a trackpad
 * flick of wheel reports), and a refused feed changes nothing, so each half is offered again on its
 * own. Only a part too small to split waits for the worker to drain: waiting on a feed that holds
 * more events than the queue can ever take would stall the whole read for the wait limit.
 */
export async function feedNativeInputInParts(
  ingress: NodeTerminalNativeInputIngress,
  input: Uint8Array,
  ranges: readonly InputArrivalRange[] | undefined,
  canContinue: () => boolean,
): Promise<NodeTerminalNativeInputResult | void> {
  try {
    return await ingress.feedInput(input, ranges);
  } catch (cause: unknown) {
    if (!canContinue()) throw cause;
    if (input.byteLength <= SMALLEST_INPUT_PART_BYTES) {
      if (!isNativeRefusedForNow(cause)) throw cause;
      return await retryWhileNativeBackpressured(
        () => ingress.feedInput(input, ranges),
        canContinue,
      );
    }
    const middle = input.byteLength >> 1;
    const first = await feedNativeInputInParts(
      ingress,
      input.subarray(0, middle),
      arrivalRangesWithin(ranges, 0, middle),
      canContinue,
    );
    if (!canContinue()) return first;
    const second = await feedNativeInputInParts(
      ingress,
      input.subarray(middle),
      arrivalRangesWithin(ranges, middle, input.byteLength),
      canContinue,
    );
    return mergeNativeInputResults(first ?? undefined, second) ?? undefined;
  }
}

/** Bytes fed to the native parser together, and when the first of them arrived. */
interface NativeInputSegment {
  readonly input: Uint8Array;
  readonly ranges: readonly InputArrivalRange[] | undefined;
  readonly arrivedAtMs: number;
}

/** Whether `input[0, end)` ends in a lone ESC or ESC O, which the parser holds for the Escape window. */
function endsInHeldEscape(input: Uint8Array, end: number): boolean {
  return input[end - 1] === 0x1b || (input[end - 2] === 0x1b && input[end - 1] === 0x4f);
}

function segmentAt(
  input: Uint8Array,
  ranges: readonly InputArrivalRange[],
  from: number,
  to: number,
  readAtMs: number,
): NativeInputSegment {
  const first = ranges.find((range) => range.start <= from && range.end > from);
  return Object.freeze({
    input: input.subarray(from, to),
    ranges: arrivalRangesWithin(ranges, from, to),
    arrivedAtMs: first?.arrivedAtMs ?? readAtMs,
  });
}

/**
 * Split a read after every arrival chunk that ends in a held Escape. Chunks that queue while the
 * app is busy are read as one, yet an Escape followed by Ctrl+C a key-press later is two keys, not
 * Alt+Ctrl+C: the bytes after the Escape must be timed by when they arrived, so they are fed
 * apart. A read holding no such boundary stays one feed; unstamped bytes count as read at `readAtMs`.
 */
function escapeWindowSegments(
  input: Uint8Array,
  ranges: readonly InputArrivalRange[] | undefined,
  readAtMs: number,
): readonly NativeInputSegment[] {
  if (ranges === undefined || ranges.length === 0) {
    return [Object.freeze({ input, ranges, arrivedAtMs: readAtMs })];
  }
  const segments: NativeInputSegment[] = [];
  let from = 0;
  for (const range of ranges) {
    if (range.start > from && endsInHeldEscape(input, range.start)) {
      segments.push(segmentAt(input, ranges, from, range.start, readAtMs));
      from = range.start;
    }
  }
  segments.push(segmentAt(input, ranges, from, input.byteLength, readAtMs));
  return segments;
}

/** What feeding a read needs from the host reader that owns the native ingress. */
export interface EscapeWindowFeeder {
  readonly admit: <Value>(feed: () => Promise<Value>) => Promise<Value>;
  readonly advance: (atMs: number) => Promise<NodeTerminalNativeInputResult | undefined>;
  readonly canContinue: () => boolean;
  readonly deadline: NativeInputDeadlineState;
  readonly ingress: NodeTerminalNativeInputIngress;
}

/** Feed one segment, first timing out a held Escape whose window it arrived after. */
async function feedSegment(
  feeder: EscapeWindowFeeder,
  segment: NativeInputSegment,
): Promise<NodeTerminalNativeInputResult | null | false> {
  const { canContinue, deadline, ingress } = feeder;
  // Bytes that may be the rest of a pending ESC's sequence are fed, not timed out first.
  const expired = nativeInputDeadlineExpired(
    deadline,
    ingress,
    segment.arrivedAtMs,
    canContinue,
    segment.input,
  );
  const timeoutResult = expired ? await feeder.advance(segment.arrivedAtMs) : undefined;
  if (!canContinue()) return false;
  const nativeResult = await feeder.admit(() =>
    feedNativeInputInParts(ingress, segment.input, segment.ranges, canContinue),
  );
  if (!canContinue()) return false;
  refreshNativeInputDeadline(deadline, ingress, segment.arrivedAtMs);
  if (!canContinue()) return false;
  return mergeNativeInputResults(timeoutResult, nativeResult);
}

/** Feed each Escape-window segment in order; `false` means the ingress went away mid-read. */
export async function feedEscapeWindowSegments(
  input: Uint8Array,
  ranges: readonly InputArrivalRange[] | undefined,
  readAtMs: number,
  feeder: EscapeWindowFeeder,
): Promise<NodeTerminalNativeInputResult | null | false> {
  let merged: NodeTerminalNativeInputResult | null = null;
  for (const segment of escapeWindowSegments(input, ranges, readAtMs)) {
    // Each segment waits for the previous one: its deadline check needs the parser's new state.
    const fed = await feedSegment(feeder, segment);
    if (fed === false) return false;
    merged = mergeNativeInputResults(merged ?? undefined, fed ?? undefined);
  }
  return merged;
}
