import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { logEvent } from "./core/logging.ts";
import { SytuiAppError } from "./errors.ts";
import { MAX_HELD_BYTES } from "./host/held-output.ts";
import { retryWhileNativeBackpressured } from "./host/native-backpressure.ts";
import { isNativePermanentRefusal } from "./host/native-messages.ts";
import { settlesWithin } from "./runtime/settle-within.ts";
import type { HeldOutFrame, InlineScreen, RowsUnderway } from "./host/inline-screen.ts";
import type { NativeAppliedCommit, NativeSessionHandle } from "./host/native-public-types.ts";
import type {
  InlineScrollback,
  ScrollbackEntry,
  ScrollbackMark,
  ScrollbackSource,
} from "./react/index.ts";
import { append } from "./runtime/append.ts";

/** The host side of an inline app: its terminal controls and the native session that paints. */
export interface InlineHostLink {
  readonly screen: InlineScreen;
  readonly session: () => Pick<
    NativeSessionHandle,
    "isDisposed" | "paintDetached" | "writeTerminalSequence"
  > | null;
  /** The app is on another terminal than the process's own, which did not start in this folder. */
  readonly elsewhere?: boolean;
}

/** Items a rebuild keeps and replays when `resizeScrollbackLimit` is not given. */
export const DEFAULT_RESIZE_SCROLLBACK_LIMIT = 500;

/** How long a close waits for the next write: a stalled terminal takes none. */
const WRITE_WAIT_MS = 1000;
/** For how much of that a write may still be held back for an answer of the terminal. */
const ANSWER_WAIT_MS = 500;
/** Waits before each further attempt at a refused write; the last one repeats. */
const RETRY_DELAYS_MS = [0, 20, 100, 500, 1000] as const;
/** Largest rows handed to one write, so that no flush outgrows what the session can queue. */
const BATCH_BYTES = 1024 * 1024;

export interface InlineBridgeOptions {
  /** Stands in for the host's terminal controls, which a headless session cannot drive; for `@synthryn/sytui/testing`. */
  readonly screen?: InlineScreen;
}

/** Captured rows one `writeRows` call handed over, settled when their fate is known. */
interface CapturedEntry {
  readonly rows: readonly string[];
  readonly bytes: number;
  readonly underway: RowsUnderway;
  readonly done: PromiseWithResolvers<void>;
}

/** Captured rows that go out in one write, and how many older ones gave way to the bound. */
interface CapturedBatch {
  readonly entries: CapturedEntry[];
  dropped: number;
}

/** Items of `source` up to `claimed` that go out in one write. */
interface ItemPrint {
  readonly source: ScrollbackSource;
  readonly items: (readonly string[])[];
  claimed: number;
  /** The last commit that mounted one of them. */
  transaction: string;
}

/** `refused`: the session will never take it. `dropped`: it is not wanted any more, or the session is gone. */
type WriteOutcome = "written" | "refused" | "dropped";

/**
 * Connects `<Scrollback>` and `useApp().clearScrollback` to the split-footer host: after each
 * applied commit it writes the finished items above the footer and sizes an auto-height footer.
 */
export class InlineBridge implements InlineScrollback {
  readonly #options: InlineBridgeOptions;
  readonly #sources = new Set<ScrollbackSource>();
  #split = false;
  #shell = false;
  #announced = false;
  #auto = false;
  #link: InlineHostLink | null = null;
  #footerRows = 0;
  #retain = 0;
  #columns: number | null = null;
  /** Rows written for each item a rebuild may replace, and the disturbances already accounted for. */
  readonly #painted = new Map<number, readonly string[]>();
  #undisturbed = 0;
  /** Moves when the scrollback is cleared: refused rows from before are not written after all. */
  #clears = 0;
  #queue: Promise<void> = Promise.resolve();
  /** Operations on the queue that have not settled. */
  #queued = 0;
  /** Captured rows not yet handed to a write, oldest first; only the last one, `#open`, takes more. */
  readonly #batches: CapturedBatch[] = [];
  #open: CapturedBatch | null = null;
  #waitingBytes = 0;
  /** The items at the end of the queue, which take those of later commits until it is their turn. */
  #openPrint: ItemPrint | null = null;
  /** The app closes and the terminal takes no rows, so captured ones are given back. */
  #abandoned = false;
  #badMarkReported = false;
  /** Items of each source that are written, and what the next write settles. */
  readonly #written = new WeakMap<ScrollbackSource, number>();
  #nextWrite = Promise.withResolvers<void>();

  constructor(options: InlineBridgeOptions = {}) {
    this.#options = options;
  }

  /** Whether the app runs split-footer, the only mode where scrollback exists. */
  get active(): boolean {
    return this.#split;
  }

  /** Items `<Scrollback>` keeps for a rebuild; 0 when the written scrollback is preserved. */
  get retain(): number {
    return this.#retain;
  }

  /** The host decided the screen mode; `auto` is `footerHeight: "auto"`, `retain` the rebuild limit (0: preserve). */
  configure(
    split: boolean,
    auto: boolean,
    footerRows: number,
    retain = 0,
    shellIntegration = true,
  ): void {
    this.#split = split;
    this.#shell = shellIntegration;
    this.#auto = split && auto;
    this.#footerRows = footerRows;
    this.#retain = split ? retain : 0;
  }

  link(link: InlineHostLink): void {
    this.#link = link;
  }

  register(source: ScrollbackSource): () => void {
    this.#sources.add(source);
    return () => void this.#sources.delete(source);
  }

  clearScrollback(): Promise<void> {
    const link = this.#link;
    if (!this.#split || link === null) {
      return Promise.reject(
        new SytuiAppError({
          code: "SYTUI_APP_INVALID_STATE",
          message: "clearScrollback requires screenMode split-footer",
          remedy: 'run the app with advanced.screenMode "split-footer"',
        }),
      );
    }
    for (const source of this.#sources) source.reset();
    this.#painted.clear();
    this.#clears += 1;
    return this.#enqueue(async () => {
      await retryWhileNativeBackpressured(() => this.#screen(link).clearScrollback());
    });
  }

  /**
   * Write rows that did not come from `<Scrollback>`, such as captured console output, in turn with
   * those, and retried like those. Rows that wait go out in one write. At most `MAX_HELD_BYTES`
   * wait: beyond that the oldest give way to a line saying how many did. Rejects when the terminal
   * will not take them, so that the caller can print them once it has the terminal back. `underway`
   * learns how to ask whether they are there.
   */
  writeRows(rows: readonly string[], underway: RowsUnderway = {}): Promise<void> {
    const link = this.#link;
    if (link === null) return Promise.reject(new Error("the inline host is not linked"));
    let bytes = 0;
    for (const row of rows) bytes += Buffer.byteLength(row) + 2;
    const entry = { rows, bytes, underway, done: Promise.withResolvers<void>() };
    const open = this.#open;
    const batch = open ?? { entries: [], dropped: 0 };
    batch.entries.push(entry);
    this.#waitingBytes += bytes;
    if (open === null) this.#batches.push(batch);
    this.#dropOldest(entry);
    if (open === null) {
      const wanted = this.#untilCleared();
      // With nothing ahead they are handed over before this returns: the process may exit next.
      this.#enqueue(() => this.#writeBatch(link, batch, wanted), this.#queued === 0).catch(
        reportFailure,
      );
      // Later rows join only a batch that is still waiting for its turn.
      if (this.#batches.includes(batch)) this.#open = batch;
    }
    return entry.done.promise;
  }

  /**
   * `ended` settles once the captured rows sent so far have. A terminal that takes none must not
   * hold the close up, so then they are given back instead.
   */
  async finishRows(ended: Promise<void>): Promise<void> {
    if (await this.#writtenInTime(ended)) return;
    this.#abandoned = true;
    await ended;
  }

  #dropOldest(newest: CapturedEntry): void {
    for (const batch of this.#batches) {
      while (this.#waitingBytes > MAX_HELD_BYTES) {
        const oldest = batch.entries[0];
        if (oldest === undefined || oldest === newest) break;
        batch.entries.shift();
        batch.dropped += oldest.rows.length;
        this.#waitingBytes -= oldest.bytes;
        oldest.done.resolve();
      }
    }
  }

  async #writeBatch(
    link: InlineHostLink,
    batch: CapturedBatch,
    wanted: () => boolean,
  ): Promise<void> {
    this.#batches.splice(this.#batches.indexOf(batch), 1);
    if (this.#open === batch) this.#open = null;
    const { entries, dropped } = batch;
    const notice =
      dropped === 0
        ? []
        : [[`[${dropped} earlier lines dropped: more than 1 MiB waited for the terminal]`]];
    for (const entry of entries) this.#waitingBytes -= entry.bytes;
    const screen = this.#screen(link);
    let outcome: WriteOutcome = this.#abandoned ? "dropped" : "written";
    const writes = rowBatches([...notice, ...entries.map((entry) => entry.rows)]);
    // They are all there once the last write is: each waits for the one before.
    const last: RowsUnderway = {};
    for (const { underway } of entries) underway.onTerminal = () => last.onTerminal?.() === true;
    for (const rows of writes) {
      if (outcome !== "written") break;
      outcome = await this.#write(
        link,
        () => wanted() && !this.#abandoned,
        () => screen.writeAbove(rows, rows === writes.at(-1) ? last : undefined),
      );
    }
    // Rows the scrollback was cleared of since are not printed after all.
    const given = outcome === "written" || !wanted();
    for (const { done } of entries) {
      if (given) done.resolve();
      else done.reject(new Error(`captured rows were not written: ${outcome}`));
    }
  }

  setWorkingDirectory(path: string): void {
    // A path ends up inside an escape sequence, where a control byte would end it early.
    if (/\p{Cc}/u.test(path)) {
      throw new TypeError("setWorkingDirectory: the path contains control characters");
    }
    const link = this.#link;
    if (!this.#shell || link === null) return;
    const report = `\u001b]7;file://${hostname()}${pathToFileURL(path).pathname}\u001b\\`;
    this.#enqueue(() => this.#report(link, report)).catch(reportFailure);
  }

  /** A split footer's writes are the host's; on a whole screen the native session takes them between frames. */
  async #report(link: InlineHostLink, sequence: string): Promise<void> {
    const screen = this.#options.screen ?? (this.#split ? link.screen : undefined);
    const bytes = new TextEncoder().encode(sequence);
    await retryWhileNativeBackpressured(() =>
      screen === undefined
        ? link.session()?.writeTerminalSequence?.(bytes)
        : screen.report(sequence),
    );
  }

  /** The start folder is reported unasked, so one that cannot be named is left out. */
  #announceDirectory(): void {
    try {
      this.setWorkingDirectory(process.cwd());
    } catch (cause: unknown) {
      reportFailure(cause);
    }
  }

  /**
   * Settles once every item rendered by now is written, or the terminal stopped taking them. `draw`
   * renders the state React still holds; without it only what was handed over is waited for.
   */
  async finishOutput(draw?: () => Promise<unknown>): Promise<void> {
    if (!this.#split) return;
    if (draw !== undefined && this.#sources.size > 0) {
      try {
        await settlesWithin(draw(), WRITE_WAIT_MS);
      } catch (cause: unknown) {
        reportFailure(cause);
      }
      const wanted = Array.from(this.#sources, (source) => [source, source.rendered()] as const);
      // Items are written in batches, each after the commit that mounts it. Later ones do not count.
      const missing = (): boolean =>
        wanted.some(
          ([source, count]) =>
            this.#sources.has(source) && (this.#written.get(source) ?? 0) < count,
        );
      while (missing()) {
        if (!(await this.#writtenInTime(this.#nextWrite.promise))) return;
      }
    }
    await this.#writtenInTime(this.#queue);
  }

  /** Whether the closing app's `writes` settle while it waits for them. */
  async #writtenInTime(writes: Promise<void>): Promise<boolean> {
    if (await settlesWithin(writes, ANSWER_WAIT_MS)) return true;
    if (this.#link !== null) this.#screen(this.#link).endFooterAnswers?.();
    return settlesWithin(writes, WRITE_WAIT_MS - ANSWER_WAIT_MS);
  }

  onApplied(commit: NativeAppliedCommit | null): void {
    const link = this.#link;
    if (commit === null || !this.#split || link === null) return;
    const rows = Math.max(1, commit.contentRows ?? this.#footerRows);
    const resizes = this.#auto && rows !== this.#footerRows;
    if (resizes) this.#footerRows = rows;
    // Items go out in one write with the new height: what they have from the footer is always shown.
    const together =
      (this.#columns ?? commit.columns) === commit.columns &&
      Array.from(this.#sources).some((source) => source.pending().length > 0);
    if (resizes && !together) this.#resize(link, rows);
    if (!this.#announced) {
      this.#announced = true;
      if (link.elsewhere !== true) this.#announceDirectory();
    }
    this.#rebuild(link, commit.columns);
    const printed = this.#flush(link, commit);
    if (resizes && together && !printed) this.#resize(link, rows);
  }

  #resize(link: InlineHostLink, rows: number): void {
    const wanted = (): boolean => this.#footerRows === rows;
    this.#enqueue(async () => {
      const resize = () => this.#screen(link).setFooterRows(rows);
      if (wanted()) await this.#write(link, wanted, resize);
    }).catch(reportFailure);
  }

  /** A width change in rebuild mode: wipe the scrollback and replay the retained items at the new width. */
  #rebuild(link: InlineHostLink, columns: number): void {
    const previous = this.#columns;
    if (this.#retain === 0 || previous === null || previous === columns) {
      this.#columns = columns;
      return;
    }
    const session = link.session();
    if (session?.paintDetached === undefined) return;
    const items: (readonly string[])[] = [];
    const replaced: string[] = [];
    const painted: (readonly [number, readonly string[]])[] = [];
    try {
      for (const source of this.#sources) {
        for (const entry of source.retained()) {
          if (entry.target === null) continue;
          const lines = this.#marked(entry, session.paintDetached(entry.target, columns));
          append(replaced, this.#painted.get(entry.index) ?? []);
          items.push(lines);
          painted.push([entry.index, lines]);
        }
      }
    } catch (cause) {
      // The old width stays recorded, so the next applied commit retries the rebuild.
      reportFailure(cause);
      return;
    }
    this.#columns = columns;
    for (const [index, lines] of painted) this.#painted.set(index, lines);
    const [head = [], ...tail] = rowBatches(items);
    const wanted = this.#untilCleared();
    this.#enqueue(async () => {
      const screen = this.#screen(link);
      let cleared = false;
      // One operation clears and writes, so nothing is erased unless the rows to follow are taken.
      const outcome = await this.#write(link, wanted, () => {
        // Only one history's items can be swapped in place, and only while nothing else moved them.
        const swap =
          tail.length === 0 &&
          this.#sources.size === 1 &&
          screen.disturbances() === this.#undisturbed;
        cleared = !swap;
        if (swap) return screen.rewriteAbove(replaced, head, 0);
        return head.length === 0 ? screen.clearScrollback() : screen.rewriteAbove(null, head, 0);
      });
      if (outcome !== "written") return;
      let whole = true;
      for (const batch of tail) {
        const next = await this.#write(link, wanted, () => screen.writeAbove(batch));
        if (next === "dropped") return;
        whole &&= next === "written";
      }
      if (cleared && whole) this.#undisturbed = screen.disturbances();
    }).catch(reportFailure);
  }

  /** Whether items of `commit` were handed over to be printed. */
  #flush(link: InlineHostLink, { columns, transaction }: NativeAppliedCommit): boolean {
    const session = link.session();
    if (session?.paintDetached === undefined) return false;
    let printed = false;
    this.#columns ??= columns;
    const paint = session.paintDetached.bind(session);
    for (const source of this.#sources) {
      const items: (readonly string[])[] = [];
      const first = this.#painted.size === 0;
      let claimed = -1;
      for (const entry of source.pending()) {
        if (entry.target === null) break;
        try {
          const lines = this.#marked(entry, paint(entry.target, columns));
          items.push(lines);
          if (this.#retain > 0) this.#remember(entry.index, lines);
        } catch {
          // A view this commit has not carried yet is retried on the next applied commit.
          break;
        }
        claimed = entry.index + 1;
      }
      if (claimed < 0) continue;
      source.claim(claimed);
      this.#print(link, { source, items, claimed, transaction }, first);
      printed = true;
    }
    return printed;
  }

  /**
   * Queue the claimed items' rows: the source offers them no more, so they are kept until written.
   * Those that wait go out in one write: one for each commit would never catch up with an app that
   * prints on, and hold up its close.
   */
  #print(link: InlineHostLink, print: ItemPrint, first: boolean): void {
    const { source, items } = print;
    const open = this.#openPrint;
    if (open?.source === source) {
      append(open.items, items);
      open.claimed = print.claimed;
      open.transaction = print.transaction;
      return;
    }
    const wanted = this.#untilCleared();
    this.#enqueue(async () => {
      if (this.#openPrint === print) this.#openPrint = null;
      const screen = this.#screen(link);
      // Rows written before the first item never sit between items.
      let clean = first || screen.disturbances() === this.#undisturbed;
      let seen = screen.disturbances();
      // Items without rows still change the footer they are not in any more.
      const batches = items.every((rows) => rows.length === 0) ? [[]] : rowBatches(items);
      let outcome: WriteOutcome = "written";
      for (const batch of batches) {
        outcome = await this.#write(link, wanted, () => {
          const before = screen.disturbances();
          clean &&= first || before === seen;
          const writing = screen.writeAbove(
            batch,
            undefined,
            batch === batches.at(-1) ? this.#heldOut(print) : undefined,
          );
          seen = screen.disturbances();
          // A footer that got shorter may have left blank rows between items.
          clean &&= first || seen - before <= 1;
          return writing;
        });
        if (outcome === "dropped") break;
        // Without these rows the screen does not hold every item's.
        clean &&= outcome === "written";
        if (clean) this.#undisturbed = seen;
      }
      // The height that was to come with the rows comes without them.
      if (this.#auto && (outcome === "refused" || !wanted())) this.#resize(link, this.#footerRows);
      this.#written.set(source, print.claimed);
      this.#nextWrite.resolve();
      this.#nextWrite = Promise.withResolvers<void>();
      source.emitted(print.claimed);
    }).catch(reportFailure);
    this.#openPrint = print;
  }

  /** With the last of the items the footer is drawn as it is without them. */
  #heldOut({ transaction }: ItemPrint): HeldOutFrame {
    return { footerRows: this.#footerRows, transaction };
  }

  /** Whether the scrollback has not been cleared since now. */
  #untilCleared(): () => boolean {
    const clears = this.#clears;
    return () => clears === this.#clears;
  }

  /**
   * Run one write until the terminal takes it; later writes wait behind it, which keeps the order.
   * One that would be refused for ever is given up, or nothing after it would ever be written.
   */
  async #write(
    link: InlineHostLink,
    wanted: () => boolean,
    operation: () => Promise<void>,
  ): Promise<WriteOutcome> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await operation();
        return "written";
      } catch (cause: unknown) {
        if (attempt === 0) reportFailure(cause);
        if (isNativePermanentRefusal(cause) || cause instanceof TypeError) return "refused";
        const wait = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] ?? 0;
        // Unreferenced: a terminal that never takes the rows does not keep the process alive.
        await delay(wait, undefined, { ref: false });
        if (!wanted() || (link.session()?.isDisposed() ?? true)) return "dropped";
      }
    }
  }

  #marked(entry: ScrollbackEntry, lines: readonly string[]): readonly string[] {
    const [first, ...rest] = lines;
    if (!this.#shell || entry.mark === undefined || first === undefined) return lines;
    return [`${this.#markSequence(entry.mark)}${first}`, ...rest];
  }

  /** An item with an exit code no terminal reads is written all the same, without the code. */
  #markSequence(mark: ScrollbackMark): string {
    // `redraw=0`: these rows are not a shell's prompt, so a resize must not blank them for one to
    // be drawn again, as Kitty would from this mark down to the cursor.
    if (mark === "prompt") return "\u001b]133;A;redraw=0\u001b\\";
    if (mark === "output") return "\u001b]133;C\u001b\\";
    const { end } = mark;
    if (Number.isInteger(end) && end >= 0 && end <= 255) return `\u001b]133;D;${end}\u001b\\`;
    if (!this.#badMarkReported) {
      this.#badMarkReported = true;
      reportFailure(new TypeError("Scrollback mark end must be an exit code from 0 to 255"));
    }
    return "\u001b]133;D\u001b\\";
  }

  #remember(index: number, lines: readonly string[]): void {
    this.#painted.set(index, lines);
    this.#painted.delete(index - this.#retain);
  }

  #screen(link: InlineHostLink): InlineScreen {
    return this.#options.screen ?? link.screen;
  }

  /** Run `operation` after those queued before it; `now` starts it at once when there are none. */
  #enqueue(operation: () => Promise<void>, now = false): Promise<void> {
    // Rows and items from here on come after this operation.
    this.#open = null;
    this.#openPrint = null;
    this.#queued += 1;
    const next = now
      ? new Promise<void>((resolve) => resolve(operation()))
      : this.#queue.then(operation);
    const settled = (): void => {
      this.#queued -= 1;
    };
    this.#queue = next.then(settled, settled);
    return next;
  }
}

/**
 * Items' rows in writes of at most `BATCH_BYTES`, cut between items; an item larger than that is
 * cut between its rows.
 */
function rowBatches(items: readonly (readonly string[])[]): readonly (readonly string[])[] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let size = 0;
  const close = (): void => {
    batches.push(batch);
    batch = [];
    size = 0;
  };
  for (const rows of items) {
    // Each row is terminated by two bytes on the way out.
    const sizes = rows.map((row) => Buffer.byteLength(row) + 2);
    const total = sizes.reduce((sum, bytes) => sum + bytes, 0);
    if (size > 0 && size + total > BATCH_BYTES) close();
    for (const [index, row] of rows.entries()) {
      const bytes = sizes[index] ?? 0;
      if (size > 0 && size + bytes > BATCH_BYTES) close();
      batch.push(row);
      size += bytes;
    }
  }
  if (batch.length > 0) close();
  return batches;
}

function reportFailure(cause: unknown): void {
  logEvent("warn", "sytui.inline.failed", {
    message: cause instanceof Error ? cause.message : String(cause),
  });
}
