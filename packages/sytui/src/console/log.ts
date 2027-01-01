import type { Timer } from "../runtime/timers.ts";
import type { ConsoleClock } from "./log-clock.ts";
import { cleanText, cutToBytes, LONGEST_READ, withoutMasked } from "./log-text.ts";
import {
  CONSOLE_LIMITS,
  CONSOLE_VERSION,
  type ConsoleLevel,
  type ConsoleQuery,
  type ConsoleRecord,
  type ConsoleSource,
} from "./schema.ts";

/**
 * How long a record waits before anyone can read it. A handler prints a typed password before the
 * frame that puts it into the field; the frames drawn meanwhile tell what has to be taken out.
 */
const HELD_MS = 100;

const SEVERITY: Readonly<Record<ConsoleLevel, number>> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  trace: 4,
};

interface Held {
  readonly seq: number;
  readonly time: string;
  readonly level: ConsoleLevel;
  readonly source: ConsoleSource;
  message: string;
  stack: string | null;
  readonly long: boolean;
  /** What it counts for until it is settled. */
  readonly length: number;
}

type Wanted = Pick<ConsoleQuery, "level" | "source">;

/** Runs `work` for a viewer; the app, which is on the stack below, never sees it fail. */
export function quietly(work: () => void): void {
  try {
    work();
  } catch {
    // The viewer misses something; the app goes on.
  }
}

/** The newest console records of one app, within `CONSOLE_LIMITS`. */
export class ConsoleLog {
  readonly #clock: ConsoleClock;
  readonly #maskedValues: () => readonly string[];
  readonly #followers = new Set<(record: ConsoleRecord) => void>();
  readonly #waiting: { readonly seq: number; readonly ready: () => void }[] = [];
  readonly #held: Held[] = [];
  readonly #kept: ConsoleRecord[] = [];
  /** What masked fields held at the last frame. */
  #framed: readonly string[] = [];
  #keptBytes = 0;
  #heldLength = 0;
  #asking = false;
  #seq = 0;
  #timer: Timer | null = null;

  constructor(clock: ConsoleClock, maskedValues: () => readonly string[]) {
    this.#clock = clock;
    this.#maskedValues = maskedValues;
  }

  add(level: ConsoleLevel, source: ConsoleSource, message: string, stack: string | null): void {
    this.#hold(level, source, [message], stack);
  }

  /** One record for each line. */
  addLines(level: ConsoleLevel, source: ConsoleSource, lines: readonly string[]): void {
    if (lines.length > 0) this.#hold(level, source, lines, null);
  }

  /** The text of a part of a message, ready to be written inside quotes. */
  clean(text: string): string {
    return cleanText(text, this.masked());
  }

  /** Records went missing before they were read. */
  skipped(): void {
    this.#seq += 1;
  }

  /** A frame was drawn: masked fields may hold what was printed on the way to it. */
  committed(): void {
    this.#framed = [];
    const masked = this.masked();
    if (this.#held.length > 0) this.#takeOut(this.#held, masked);
    this.#framed = masked ?? [];
  }

  read(query: Pick<ConsoleQuery, "level" | "source" | "since" | "limit">): ConsoleRecord[] {
    const { since } = query;
    return this.#kept
      .filter((record) => isWanted(record, query) && (since === null || record.time >= since))
      .slice(-query.limit);
  }

  /** Calls `ready` once everything printed until now can be read. */
  whenReadable(ready: () => void): void {
    if (this.#held.length === 0) ready();
    else this.#waiting.push({ seq: this.#seq, ready });
  }

  follow(query: Wanted, listener: (record: ConsoleRecord) => void): () => void {
    const follower = (record: ConsoleRecord): void => {
      if (isWanted(record, query)) listener(record);
    };
    this.#followers.add(follower);
    return () => void this.#followers.delete(follower);
  }

  close(): void {
    this.#timer?.cancel();
    this.#timer = null;
    this.#settle(this.#held.length);
    this.#framed = [];
  }

  /**
   * What masked fields hold now and what they held at the last frame: an error that took a field
   * away is told after the field is gone. Null where it is not known. Kept for one frame only.
   */
  masked(): readonly string[] | null {
    this.#asking = true;
    try {
      return [...new Set([...this.#framed, ...this.#maskedValues()])];
    } catch {
      return null;
    } finally {
      this.#asking = false;
    }
  }

  #hold(
    level: ConsoleLevel,
    source: ConsoleSource,
    messages: readonly string[],
    stack: string | null,
  ): void {
    // A warning about the masked fields would ask for them again, without end.
    if (this.#asking) return;
    const masked = this.masked();
    const time = this.#clock.now().toISOString();
    for (const text of messages) {
      const message = cleanText(text, masked);
      this.#seq += 1;
      this.#heldLength += message.length;
      this.#held.push({
        seq: this.#seq,
        time,
        level,
        source,
        message,
        stack: stack === null ? null : cleanText(stack, masked),
        long: text.length > LONGEST_READ,
        length: message.length,
      });
      const full =
        this.#held.length > CONSOLE_LIMITS.records || this.#heldLength > CONSOLE_LIMITS.recordBytes;
      if (full) this.#settle(Math.ceil(this.#held.length / 2));
    }
    this.#startTimer();
  }

  #startTimer(): void {
    if (this.#timer !== null || this.#held.length === 0) return;
    const last = this.#seq;
    this.#timer = this.#clock.after(HELD_MS, () => {
      this.#timer = null;
      const newer = this.#held.findIndex((record) => record.seq > last);
      this.#settle(newer < 0 ? this.#held.length : newer);
      this.#startTimer();
    });
  }

  #takeOut(records: readonly Held[], masked: readonly string[] | null): void {
    for (const record of records) {
      if (masked === null) {
        record.message = cleanText(record.message, null);
        record.stack = record.stack === null ? null : cleanText(record.stack, null);
        continue;
      }
      record.message = withoutMasked(record.message, masked);
      if (record.stack !== null) record.stack = withoutMasked(record.stack, masked);
    }
  }

  /** Makes the oldest `count` held records readable. */
  #settle(count: number): void {
    const settled = this.#held.splice(0, count);
    if (settled.length > 0) this.#takeOut(settled, this.masked());
    for (const held of settled) {
      this.#heldLength -= held.length;
      const record = finished(held);
      this.#kept.push(record);
      this.#keptBytes += bytesOf(record);
      for (const follower of this.#followers) quietly(() => follower(record));
    }
    let dropped = 0;
    while (
      this.#kept.length - dropped > CONSOLE_LIMITS.records ||
      this.#keptBytes > CONSOLE_LIMITS.recordBytes
    ) {
      const oldest = this.#kept[dropped];
      if (oldest === undefined) break;
      this.#keptBytes -= bytesOf(oldest);
      dropped += 1;
    }
    if (dropped > 0) this.#kept.splice(0, dropped);
    const next = this.#held[0]?.seq ?? Number.POSITIVE_INFINITY;
    while ((this.#waiting[0]?.seq ?? next) < next) {
      const first = this.#waiting.shift();
      if (first !== undefined) quietly(first.ready);
    }
  }
}

function finished({ seq, time, level, source, message, stack, long }: Held): ConsoleRecord {
  const shown = cutToBytes(message, CONSOLE_LIMITS.messageBytes);
  return {
    v: CONSOLE_VERSION,
    type: "console",
    seq,
    time,
    level,
    source,
    message: shown,
    stack: stack === null ? null : cutToBytes(stack, CONSOLE_LIMITS.messageBytes),
    cut: long || shown.length < message.length,
  };
}

function bytesOf(record: ConsoleRecord): number {
  return Buffer.byteLength(record.message) + Buffer.byteLength(record.stack ?? "");
}

function isWanted(record: ConsoleRecord, { level, source }: Wanted): boolean {
  return SEVERITY[record.level] <= SEVERITY[level] && (source === null || record.source === source);
}
