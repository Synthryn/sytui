import { logEvent } from "./core/logging.ts";
import { SytuiAppError } from "./errors.ts";
import type { InlineScreen } from "./host/inline-screen.ts";
import type { NativeAppliedCommit, NativeSessionHandle } from "./host/native-public-types.ts";
import type { InlineScrollback, ScrollbackSource } from "./react/index.ts";

/** The host side of an inline app: its terminal controls and the native session that paints. */
export interface InlineHostLink {
  readonly screen: InlineScreen;
  readonly session: () => Pick<NativeSessionHandle, "paintDetached"> | null;
}

/** Items a rebuild keeps and replays when `resizeScrollbackLimit` is not given. */
export const DEFAULT_RESIZE_SCROLLBACK_LIMIT = 500;

export interface InlineBridgeOptions {
  /** Stands in for the host's terminal controls, which a headless session cannot drive; for `@synthryn/sytui/testing`. */
  readonly screen?: InlineScreen;
}

/**
 * Connects `<Scrollback>` and `useApp().clearScrollback` to the split-footer host: after each
 * applied commit it writes the finished items above the footer and sizes an auto-height footer.
 */
export class InlineBridge implements InlineScrollback {
  readonly #options: InlineBridgeOptions;
  readonly #sources = new Set<ScrollbackSource>();
  #split = false;
  #auto = false;
  #link: InlineHostLink | null = null;
  #footerRows = 0;
  #retain = 0;
  #columns: number | null = null;
  /** Rows written for each item a rebuild may replace, and the disturbances already accounted for. */
  readonly #painted = new Map<number, readonly string[]>();
  #undisturbed = 0;
  #queue: Promise<void> = Promise.resolve();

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
  configure(split: boolean, auto: boolean, footerRows: number, retain = 0): void {
    this.#split = split;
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
    return this.#enqueue(() => this.#screen(link).clearScrollback());
  }

  onApplied(commit: NativeAppliedCommit | null): void {
    const link = this.#link;
    if (commit === null || !this.#split || link === null) return;
    const rows = commit.contentRows;
    if (this.#auto && rows !== undefined && rows !== this.#footerRows) {
      this.#footerRows = rows;
      this.#enqueue(async () => {
        await this.#screen(link).setFooterRows(Math.max(1, rows));
      }).catch(reportFailure);
    }
    this.#rebuild(link, commit.columns);
    this.#flush(link, commit.columns);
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
    const rows: string[] = [];
    const replaced: string[] = [];
    const painted: (readonly [number, readonly string[]])[] = [];
    try {
      for (const source of this.#sources) {
        for (const entry of source.retained()) {
          if (entry.target === null) continue;
          const lines = session.paintDetached(entry.target, columns);
          replaced.push(...(this.#painted.get(entry.index) ?? []));
          rows.push(...lines);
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
    this.#enqueue(async () => {
      const screen = this.#screen(link);
      // Only one history's items can be swapped in place, and only while nothing else moved them.
      if (this.#sources.size === 1 && screen.disturbances() === this.#undisturbed) {
        await screen.rewriteAbove(replaced, rows, 0);
        return;
      }
      await screen.clearScrollback();
      await screen.writeAbove(rows);
      this.#undisturbed = screen.disturbances();
    }).catch(reportFailure);
  }

  #flush(link: InlineHostLink, columns: number): void {
    const session = link.session();
    if (session?.paintDetached === undefined) return;
    this.#columns ??= columns;
    const paint = session.paintDetached.bind(session);
    for (const source of this.#sources) {
      const rows: string[] = [];
      const first = this.#painted.size === 0;
      let claimed = -1;
      for (const entry of source.pending()) {
        if (entry.target === null) break;
        try {
          const lines = paint(entry.target, columns);
          rows.push(...lines);
          if (this.#retain > 0) this.#remember(entry.index, lines);
        } catch {
          // A view this commit has not carried yet is retried on the next applied commit.
          break;
        }
        claimed = entry.index + 1;
      }
      if (claimed < 0) continue;
      source.claim(claimed);
      this.#enqueue(async () => {
        const screen = this.#screen(link);
        // Rows written before the first item never sit between items.
        const clean = first || screen.disturbances() === this.#undisturbed;
        const writing = screen.writeAbove(rows);
        if (clean) this.#undisturbed = screen.disturbances();
        await writing;
        source.emitted(claimed);
      }).catch(reportFailure);
    }
  }

  #remember(index: number, lines: readonly string[]): void {
    this.#painted.set(index, lines);
    this.#painted.delete(index - this.#retain);
  }

  #screen(link: InlineHostLink): InlineScreen {
    return this.#options.screen ?? link.screen;
  }

  #enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.#queue.then(operation);
    this.#queue = next.catch(() => undefined);
    return next;
  }
}

function reportFailure(cause: unknown): void {
  logEvent("warn", "sytui.inline.failed", {
    message: cause instanceof Error ? cause.message : String(cause),
  });
}
