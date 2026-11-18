import {
  graphemeMetrics,
  incrementalGraphemeMetrics,
  isIndependentAscii,
  spliceIndependentMetrics,
  type GraphemeMetrics,
} from "./text-input-graphemes.ts";
import {
  DEFAULT_UNICODE_PROFILE,
  isUnicodeProfileId,
  type UnicodeProfileId,
} from "../core/unicode-profile.ts";
import { ControllerInputError } from "./shared.ts";

export type { UnicodeProfileId };

/** Keeps grapheme boundaries and terminal-cell widths coherent across edits. */
export class TextInputMetricsCache {
  readonly #profile: UnicodeProfileId;
  #value: string | undefined;
  #metrics: TextInputCachedMetrics | undefined;

  constructor(profile: UnicodeProfileId = DEFAULT_UNICODE_PROFILE) {
    if (!isUnicodeProfileId(profile)) {
      throw new ControllerInputError("unicodeProfile must be a supported Unicode profile");
    }
    this.#profile = profile;
  }

  get(value: string): TextInputCachedMetrics {
    if (this.#value === value && this.#metrics !== undefined) return this.#metrics;
    const metrics = graphemeMetrics(value, this.#profile);
    this.set(value, metrics);
    return this.#metrics ?? cacheMetrics(metrics, value);
  }

  set(value: string, metrics: GraphemeMetrics): void {
    if (
      this.#value === value &&
      this.#metrics !== undefined &&
      this.#metrics.boundaries === metrics.boundaries &&
      this.#metrics.widths === metrics.widths
    ) {
      return;
    }
    this.#value = value;
    this.#metrics = cacheMetrics(metrics, value);
  }

  edit(
    previousValue: string,
    nextValue: string,
    start: number,
    end: number,
    inserted: string,
  ): GraphemeMetrics {
    const previous = this.get(previousValue);
    const next =
      isIndependentAscii(previousValue) && isIndependentAscii(inserted)
        ? spliceIndependentMetrics(previous, start, end, inserted.length)
        : incrementalGraphemeMetrics(
            previous,
            nextValue,
            start,
            end,
            inserted.length,
            this.#profile,
          );
    this.set(nextValue, next);
    return next;
  }
}

export interface TextInputCachedMetrics extends GraphemeMetrics {
  /** Prefix terminal-cell offsets, indexed by grapheme boundary. */
  readonly cellOffsets: readonly number[];
  /** True when every source code unit is an independent printable ASCII cell. */
  readonly independentAscii: boolean;
}

function cacheMetrics(metrics: GraphemeMetrics, value: string): TextInputCachedMetrics {
  const cellOffsets = Array.from<number>({ length: metrics.widths.length + 1 });
  cellOffsets[0] = 0;
  for (let index = 0; index < metrics.widths.length; index += 1) {
    const previous = cellOffsets[index] ?? 0;
    cellOffsets[index + 1] = previous + (metrics.widths[index] ?? 0);
  }
  return Object.freeze({
    boundaries: metrics.boundaries,
    widths: metrics.widths,
    cellOffsets: Object.freeze(cellOffsets),
    independentAscii: isIndependentAscii(value),
  });
}
