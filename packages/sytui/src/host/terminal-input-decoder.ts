import type {
  InputEvent,
  InputFeedOptions,
  InputFeedResult,
  InputLimits,
  InputSignal,
} from "./input-types.ts";
import { nativeInputRecord } from "./native-input.ts";
import { loadNativeBinding } from "./native-loader.ts";
import { invalidNativeArtifact } from "./native-loader-error.ts";
import type { NativeInputParserHandle } from "./native-session-types.ts";
import { ownedBytes } from "../runtime/guards.ts";

const ENCODER = new TextEncoder();

/** An event array that also carries the feed's byte accounting without enumerable extras. */
class FeedResult extends Array<InputEvent> implements InputFeedResult {
  declare readonly events: readonly InputEvent[];
  declare readonly acceptedBytes: number;
  declare readonly remainder: Uint8Array;

  static override get [Symbol.species](): ArrayConstructor {
    return Array;
  }

  constructor(events: readonly InputEvent[], acceptedBytes: number, remainder: Uint8Array) {
    super(...events);
    Object.defineProperties(this, {
      events: { value: this, enumerable: false },
      acceptedBytes: { value: acceptedBytes, enumerable: false },
      remainder: { value: remainder, enumerable: false },
    });
    Object.freeze(this);
  }
}
const ARTIFACT = "NativeInputParser";

export interface TerminalInputDecoderOptions {
  readonly limits?: Readonly<Partial<InputLimits>>;
  readonly routeGeneration?: string;
}

function invalid(message: string): Error {
  return invalidNativeArtifact(message, ARTIFACT);
}

function nativeParserEvents(raw: unknown): readonly InputEvent[] {
  if (!Array.isArray(raw)) throw invalid("the artifact returned non-array parser events");
  return Object.freeze(
    raw.map((record: unknown) => nativeInputRecord(record, ARTIFACT, invalid).event),
  );
}

/**
 * Forwards caller-read terminal bytes to the Rust parser. TypeScript never
 * decodes input: it supplies timestamps and bytes and receives semantic events.
 */
export class TerminalInputDecoder {
  readonly #native: NativeInputParserHandle;
  #lastTimestamp = 0;

  constructor(options: TerminalInputDecoderOptions = {}) {
    const NativeInputParser = loadNativeBinding().NativeInputParser;
    if (NativeInputParser === undefined) {
      throw invalid("the artifact did not expose the NativeInputParser export");
    }
    const { limits, routeGeneration } = options;
    this.#native = new NativeInputParser({
      ...(routeGeneration === undefined ? {} : { routeGeneration }),
      ...(limits?.maxInputBytes === undefined ? {} : { maxInputBytes: limits.maxInputBytes }),
      ...(limits?.maxEventsPerFeed === undefined
        ? {}
        : { maxEventsPerFeed: limits.maxEventsPerFeed }),
      ...(limits?.maxTextBytes === undefined ? {} : { maxTextBytes: limits.maxTextBytes }),
      ...(limits?.sequenceTimeoutMs === undefined
        ? {}
        : { sequenceTimeoutMs: limits.sequenceTimeoutMs }),
      ...(limits?.standaloneEscapeTimeoutMs === undefined
        ? {}
        : { standaloneEscapeTimeoutMs: limits.standaloneEscapeTimeoutMs }),
    });
  }

  get limits(): Readonly<Pick<InputLimits, "maxInputBytes" | "sequenceTimeoutMs">> {
    return Object.freeze({
      maxInputBytes: this.#native.maxInputBytes,
      sequenceTimeoutMs: this.#native.sequenceTimeoutMs,
    });
  }

  get pendingDeadlineAtMs(): number | null {
    return this.#native.pendingDeadlineAtMs() ?? null;
  }

  feed(input: Uint8Array | string, options: InputFeedOptions = {}): InputFeedResult {
    const bytes = typeof input === "string" ? ENCODER.encode(input) : input;
    const batch = this.#native.feed(
      ownedBytes(bytes),
      this.#time(options.atMs),
      options.routeGeneration,
    );
    return new FeedResult(
      nativeParserEvents(batch.events),
      batch.accepted,
      new Uint8Array(batch.remainder),
    );
  }

  advance(atMs: number): readonly InputEvent[] {
    return nativeParserEvents(this.#native.advance(this.#time(atMs)));
  }

  eof(atMs?: number): readonly InputEvent[] {
    return nativeParserEvents(this.#native.eof(this.#time(atMs)));
  }

  resize(columns: number, rows: number, atMs?: number): readonly InputEvent[] {
    return nativeParserEvents(this.#native.resize(columns, rows, this.#time(atMs)));
  }

  signal(signal: InputSignal, atMs?: number): readonly InputEvent[] {
    return nativeParserEvents(this.#native.signal(signal, this.#time(atMs)));
  }

  compositionStart(preedit = "", cursor = 0, atMs?: number): readonly InputEvent[] {
    return this.#composition("start", preedit, cursor, atMs);
  }

  compositionUpdate(preedit: string, cursor = 0, atMs?: number): readonly InputEvent[] {
    return this.#composition("update", preedit, cursor, atMs);
  }

  compositionEnd(text: string, cursor = text.length, atMs?: number): readonly InputEvent[] {
    return this.#composition("end", text, cursor, atMs);
  }

  compositionCancel(atMs?: number): readonly InputEvent[] {
    return this.#composition("cancel", "", 0, atMs);
  }

  beginRoute(
    routeGeneration: string,
    options: Readonly<{ readonly atMs?: number }> = {},
  ): readonly InputEvent[] {
    return nativeParserEvents(this.#native.beginRoute(routeGeneration, this.#time(options.atMs)));
  }

  reset(): void {
    this.#native.reset();
  }

  #composition(
    phase: string,
    preedit: string,
    cursor: number,
    atMs: number | undefined,
  ): readonly InputEvent[] {
    return nativeParserEvents(this.#native.composition(phase, preedit, cursor, this.#time(atMs)));
  }

  /** Timestamps default to the last one seen; a backwards value is the native parser's to reject. */
  #time(atMs: number | undefined): number {
    if (atMs === undefined) return this.#lastTimestamp;
    if (!Number.isFinite(atMs) || atMs < 0) {
      throw new RangeError("input timestamp must be a finite non-negative number");
    }
    const timestamp = Math.trunc(atMs);
    if (timestamp > this.#lastTimestamp) this.#lastTimestamp = timestamp;
    return timestamp;
  }
}
