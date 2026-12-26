import type { InputArrivalRange } from "./host-node-contracts.ts";

/** Reads held at once: enough for every report still waiting to be routed. */
const MAX_READS = 256;

/** When each byte of the native input stream arrived, so clicks are timed by arrival. */
export interface InputArrivalLog {
  /** Adds the bytes of a feed; call the result if the parser refuses them. */
  readonly record: (
    byteLength: number,
    ranges: readonly InputArrivalRange[] | undefined,
  ) => () => void;
  /** Arrival time of the byte at `offset`, the parser's decimal stream offset. */
  readonly at: (offset: string | null | undefined) => number | undefined;
}

export function createInputArrivalLog(): InputArrivalLog {
  const reads: { readonly start: number; readonly end: number; readonly at: number }[] = [];
  let fed = 0;
  return {
    record: (byteLength, ranges) => {
      const from = fed;
      for (const range of ranges ?? []) {
        if (range.arrivedAtMs === undefined) continue;
        reads.push({ start: from + range.start, end: from + range.end, at: range.arrivedAtMs });
      }
      reads.splice(0, reads.length - MAX_READS);
      fed += byteLength;
      return () => {
        fed = from;
        while ((reads.at(-1)?.start ?? -1) >= from) reads.pop();
      };
    },
    at: (offset) => {
      if (typeof offset !== "string") return undefined;
      const byte = Number(offset);
      return reads.find((read) => byte >= read.start && byte < read.end)?.at;
    },
  };
}
