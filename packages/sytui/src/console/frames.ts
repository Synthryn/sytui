import type { NativeAppliedCommit, NativeSessionHandle } from "../host/index.ts";
import type { PublishedFrame } from "../profile/index.ts";
import { textCleaner } from "./elements-text.ts";
import { maskedValues } from "./elements-tree.ts";
import type { ConsoleAppView } from "./port.ts";
import { CONSOLE_LIMITS, CONSOLE_VERSION, type FrameRecord, type ResizeRecord } from "./schema.ts";

interface Size {
  readonly columns: number;
  readonly rows: number;
}

interface KeptResize extends Size {
  readonly order: number;
  readonly heard: string;
  drawnFrame: number | null;
}

interface KeptFrame {
  readonly order: number;
  readonly frame: number;
  readonly time: string;
  readonly published: PublishedFrame;
  readonly target: FrameRecord["target"];
  /** The newest resize the app had heard of when it made the frame. */
  readonly resize: KeptResize | undefined;
  /** Until the engine drew it, the size the app then knew; null before the first frame is drawn. */
  size: Size | null;
  appliedAt: number | null;
  /** The transaction the engine drew it with. */
  drawnBy: string | null;
  /** What the engine measured was asked for. */
  measured: boolean;
  nativeMs: number | null;
  outputBytes: number | null;
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

/** The newest frames and resizes. Called while a frame is made, so it only notes what it is told. */
export class FrameRecorder {
  readonly #session: () => NativeSessionHandle | null;
  readonly #wall: () => Date;
  readonly #view: () => ConsoleAppView | null;
  readonly #frames: KeptFrame[] = [];
  readonly #resizes: KeptResize[] = [];
  #order = 0;
  #count = 0;
  #size: Size | null = null;
  #armed: NativeSessionHandle | null = null;

  constructor(
    session: () => NativeSessionHandle | null,
    wall: () => Date,
    view: () => ConsoleAppView | null,
  ) {
    this.#session = session;
    this.#wall = wall;
    this.#view = view;
  }

  published(published: PublishedFrame): void {
    const session = this.#session();
    if (session !== null) this.#arm(session);
    this.#count += 1;
    this.#frames.push({
      order: (this.#order += 1),
      frame: this.#count,
      time: this.#now(),
      published,
      target: this.#targetOf(published),
      resize: this.#resizes.at(-1),
      size: this.#size,
      appliedAt: null,
      drawnBy: null,
      measured: false,
      nativeMs: null,
      outputBytes: null,
    });
    if (this.#frames.length > CONSOLE_LIMITS.frames) this.#frames.shift();
  }

  applied(transaction: string, at: number): void {
    const frame = this.#frameOf(transaction);
    if (frame === undefined || frame.appliedAt !== null) return;
    frame.appliedAt = at;
    frame.drawnBy = transaction;
  }

  committed({ transaction, columns, rows }: NativeAppliedCommit): void {
    this.#size = { columns, rows };
    const frame = this.#frameOf(transaction);
    if (frame?.drawnBy !== transaction) return;
    frame.size = this.#size;
    const { resize } = frame;
    if (resize?.drawnFrame === null && resize.columns === columns && resize.rows === rows) {
      resize.drawnFrame = frame.frame;
    }
  }

  resized(columns: number, rows: number): void {
    const last = this.#resizes.at(-1);
    // The terminal may report one size twice.
    if (last?.drawnFrame === null && last.columns === columns && last.rows === rows) return;
    this.#size = { columns, rows };
    this.#resizes.push({
      order: (this.#order += 1),
      heard: this.#now(),
      columns,
      rows,
      drawnFrame: null,
    });
    if (this.#resizes.length > CONSOLE_LIMITS.resizes) this.#resizes.shift();
  }

  /** The newest `limit` frames, with the resizes since the frame before them. */
  read(limit: number): (FrameRecord | ResizeRecord)[] {
    const from = Math.max(0, this.#frames.length - limit);
    const frames = this.#frames.slice(from);
    const after = this.#frames[from - 1]?.order ?? 0;
    const resizes = this.#resizes.filter((resize) => resize.order > after);
    for (const frame of frames) this.#readReceipt(frame);
    return [...frames, ...resizes]
      .toSorted((a, b) => a.order - b.order)
      .flatMap((kept) => {
        if (!("published" in kept)) return resizeRecord(kept);
        const size = kept.size ?? this.#size;
        return size === null ? [] : frameRecord(kept, size);
      });
  }

  /** The frame the engine drew with this transaction: an overlay's has none and closes the one before. */
  #frameOf(transaction: string): KeptFrame | undefined {
    const drawn = BigInt(transaction);
    return this.#frames.findLast(
      ({ published }) => published.transaction !== null && BigInt(published.transaction) <= drawn,
    );
  }

  #arm(session: NativeSessionHandle): void {
    if (this.#armed === session) return;
    this.#armed = session;
    try {
      session.enableCompletionReceipts?.();
    } catch {
      // A session that is closing measures nothing; its frames say null.
    }
  }

  /**
   * Only when asked: the engine keeps more receipts than there are frames here, and reading one
   * right after its frame could make the app wait for the engine.
   */
  #readReceipt(frame: KeptFrame): void {
    const session = this.#session();
    if (frame.drawnBy === null || frame.measured || session === null) return;
    frame.measured = true;
    try {
      const receipt = session.completionReceipt?.(frame.drawnBy) ?? null;
      if (receipt === null) return;
      frame.nativeMs = round(receipt.totalMicros / 1000);
      frame.outputBytes = receipt.outputBytes;
    } catch {
      // Drawn before the engine was asked to measure, or the session is closing.
    }
  }

  /** Named as the page before this frame had it: the frame may have taken the element away. */
  #targetOf({ target }: PublishedFrame): FrameRecord["target"] {
    const view = this.#view();
    if (target === null || view === null) return null;
    const name = view.artifacts()?.accessibility.nodes.find(({ id }) => id === target)?.name;
    return {
      id: target,
      name: name === undefined || name === null ? null : textCleaner(maskedValues(view))(name),
    };
  }

  #now(): string {
    return this.#wall().toISOString();
  }
}

function frameRecord(kept: KeptFrame, { columns, rows }: Size): FrameRecord {
  const { startedAt, publishedAt, trigger, ops } = kept.published;
  return {
    v: CONSOLE_VERSION,
    type: "frame",
    frame: kept.frame,
    time: kept.time,
    cause: trigger,
    target: kept.target,
    totalMs: kept.appliedAt === null ? null : round(kept.appliedAt - startedAt),
    jsMs: round(publishedAt - startedAt),
    nativeMs: kept.nativeMs,
    ops,
    outputBytes: kept.outputBytes,
    columns,
    rows,
  };
}

function resizeRecord({ heard, columns, rows, drawnFrame }: KeptResize): ResizeRecord {
  return { v: CONSOLE_VERSION, type: "resize", heard, columns, rows, drawnFrame };
}
