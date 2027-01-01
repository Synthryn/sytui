import { describe, expect, it, vi } from "vitest";
import type { InputArrivalRange } from "../../src/host/host-node-contracts.ts";
import { feedNativeInputInParts } from "../../src/host/native-input-parts.ts";
import { loadNativeBinding } from "../../src/host/native-loader.ts";

/** A parser that accepts at most `limit` bytes per feed and records what it took. */
function boundedIngress(limit: number): {
  readonly ingress: Parameters<typeof feedNativeInputInParts>[0];
  readonly fed: Uint8Array[];
  readonly ranges: (readonly InputArrivalRange[] | undefined)[];
} {
  const fed: Uint8Array[] = [];
  const ranges: (readonly InputArrivalRange[] | undefined)[] = [];
  return {
    fed,
    ranges,
    ingress: {
      feedInput: (bytes, arrivalRanges) => {
        if (bytes.byteLength > limit) throw new Error("terminal input exceeds the event budget");
        fed.push(Uint8Array.from(bytes));
        ranges.push(arrivalRanges);
      },
      resize: () => undefined,
    },
  };
}

function recovering(): never {
  throw new Error("SYTUI_NAPI_OUTPUT_RECOVERING: native terminal output is desynchronized");
}

const bytesOf = (parts: readonly Uint8Array[]): number[] => parts.flatMap((part) => [...part]);

describe("feeding terminal input in parts", () => {
  it("delivers every byte in order when the whole read is refused", async () => {
    const input = Uint8Array.from({ length: 5000 }, (_, index) => index % 251);
    const { ingress, fed } = boundedIngress(512);
    await feedNativeInputInParts(ingress, input, undefined, () => true);
    expect(fed.length).toBeGreaterThan(1);
    expect(fed.every((part) => part.byteLength <= 512)).toBe(true);
    expect(bytesOf(fed)).toEqual([...input]);
  });

  it("keeps the order of a read that arrives while a damaged screen is repaired", async () => {
    const input = Uint8Array.from({ length: 1000 }, (_, index) => index % 251);
    const { ingress, fed } = boundedIngress(512);
    const feedInput = vi.fn<typeof ingress.feedInput>(ingress.feedInput);
    for (let refusals = 0; refusals < 6; refusals += 1)
      feedInput.mockImplementationOnce(recovering);
    await feedNativeInputInParts({ ...ingress, feedInput }, input, undefined, () => true);
    expect(bytesOf(fed)).toEqual([...input]);
  });

  it("feeds an accepted read once, untouched", async () => {
    const input = Uint8Array.from({ length: 300 }, () => 120);
    const { ingress, fed } = boundedIngress(512);
    await feedNativeInputInParts(ingress, input, undefined, () => true);
    expect(fed).toHaveLength(1);
  });

  it("keeps each part's arrival range, measured from the part's own start", async () => {
    const input = new Uint8Array(1000);
    const whole: readonly InputArrivalRange[] = [
      { start: 0, end: 600, sequenceStartArrival: 7n },
      { start: 600, end: 1000, sequenceStartArrival: 9n },
    ];
    const { ingress, ranges } = boundedIngress(512);
    await feedNativeInputInParts(ingress, input, whole, () => true);
    expect(ranges).toEqual([
      [{ start: 0, end: 500, sequenceStartArrival: 7n }],
      [
        { start: 0, end: 100, sequenceStartArrival: 7n },
        { start: 100, end: 500, sequenceStartArrival: 9n },
      ],
    ]);
  });

  it("reports the refusal when even a small part is refused", async () => {
    const { ingress } = boundedIngress(10);
    await expect(
      feedNativeInputInParts(ingress, new Uint8Array(2000), undefined, () => true),
    ).rejects.toThrow("event budget");
  });

  it("stops offering parts once the route is no longer current", async () => {
    const { ingress, fed } = boundedIngress(512);
    let current = true;
    const watched = {
      ...ingress,
      feedInput: (bytes: Uint8Array, arrival?: readonly InputArrivalRange[]): void => {
        void ingress.feedInput(bytes, arrival);
        current = false;
      },
    };
    await feedNativeInputInParts(watched, new Uint8Array(4000), undefined, () => current);
    expect(fed).toHaveLength(1);
  });
});

/** An ingress that refuses any part over 1000 bytes with the native queue's full error. */
function bounded(fed: Uint8Array[], full: Error) {
  return {
    feedInput: (bytes: Uint8Array): void => {
      if (bytes.byteLength > 1000) throw full;
      fed.push(Uint8Array.from(bytes));
    },
    resize: () => undefined,
  };
}

describe("a read the native queue cannot hold", () => {
  it("is split at once instead of waiting out the backpressure window", async () => {
    const { messages } = loadNativeBinding();
    const full = new Error(`SYTUI_NAPI_INVALID_STATE: ${messages.queueFull} (300 > 256)`);
    const fed: Uint8Array[] = [];
    const ingress = bounded(fed, full);
    const input = Uint8Array.from({ length: 6000 }, (_, index) => index % 251);
    vi.useFakeTimers();
    try {
      const fedAll = feedNativeInputInParts(ingress, input, undefined, () => true);
      await vi.advanceTimersByTimeAsync(0);
      // A backpressure wait would sit on a timer.
      expect(vi.getTimerCount()).toBe(0);
      await fedAll;
    } finally {
      vi.useRealTimers();
    }
    expect(bytesOf(fed)).toEqual([...input]);
  });
});
