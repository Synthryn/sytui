import { vi, type MockInstance } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { TestOutputStream } from "../../src/testing-streams.ts";

/** The four registries an interaction publication replaces; each spy calls through. */
export function spyOnRegistryReplacements() {
  return {
    targets: vi.spyOn(EventDispatcher.prototype, "replaceTargets"),
    commands: vi.spyOn(CommandRegistry.prototype, "replace"),
    scopes: vi.spyOn(FocusManager.prototype, "replaceScopes"),
    regions: vi.spyOn(HitTester.prototype, "replace"),
  };
}

const decoder = new TextDecoder();

/**
 * Collects every chunk any `TestOutputStream` receives instead of forwarding it.
 * `take()` returns the text written since the last `take()`.
 */
export function captureTestOutput(): { take: () => string } {
  let written = "";
  vi.spyOn(TestOutputStream.prototype, "write").mockImplementation((...args: unknown[]) => {
    const [bytes] = args;
    if (typeof bytes === "string") written += bytes;
    else if (bytes instanceof Uint8Array) written += decoder.decode(bytes);
    return true;
  });
  return {
    take: () => {
      const text = written;
      written = "";
      return text;
    },
  };
}

type SegmentMethod = (this: Intl.Segmenter, text: string) => Intl.Segments;
const descriptorValue: unknown = Object.getOwnPropertyDescriptor(
  Intl.Segmenter.prototype,
  "segment",
)?.value;
if (!isSegmentMethod(descriptorValue)) throw new Error("Intl.Segmenter.segment is unavailable");
const nativeSegment: SegmentMethod = descriptorValue;

function isSegmentMethod(value: unknown): value is SegmentMethod {
  return typeof value === "function";
}

export interface SegmentationStats {
  calls: number;
  maximumInputLength: number;
}

/** Counts `Intl.Segmenter#segment` calls and the longest text segmented, calling through. */
export function spyOnSegmentation(stats: SegmentationStats): MockInstance {
  return vi.spyOn(Intl.Segmenter.prototype, "segment").mockImplementation(function (
    this: Intl.Segmenter,
    text: string,
  ) {
    stats.calls += 1;
    stats.maximumInputLength = Math.max(stats.maximumInputLength, text.length);
    return Reflect.apply(nativeSegment, this, [text]);
  });
}
