import type {
  InputArrivalRange,
  NodeTerminalNativeInputIngress,
  NodeTerminalNativeInputResult,
} from "./host-node-contracts.ts";
import { mergeNativeInputResults } from "./host-node-read-receipts.ts";
import { isNativeBackpressure, retryWhileNativeBackpressured } from "./native-backpressure.ts";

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
      if (!isNativeBackpressure(cause)) throw cause;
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
