import { stripVTControlCharacters } from "node:util";

import { logEvent } from "../core/logging.ts";
import type { TerminalAppFacade } from "./facade.ts";
import type { TerminalSessionSnapshot } from "./session-receipt.ts";
import type { TerminalSession } from "./session.ts";
import type { StdioTerminal } from "./stdio.ts";
import type { NativeSessionHandle } from "./native-public-types.ts";

type NativeInlineSession = Pick<
  NativeSessionHandle,
  | "setFooterRows"
  | "writeAbove"
  | "wroteAbove"
  | "endFooterAnswers"
  | "rewriteAbove"
  | "clearScrollback"
  | "writeTerminalSequence"
>;

/** Screens whose terminal is owned by a native session, which prints on their behalf. */
const nativeBindings = new WeakMap<InlineScreen, (session: NativeInlineSession) => void>();

export function bindNativeInlineScreen(inline: InlineScreen, session: NativeInlineSession): void {
  nativeBindings.get(inline)?.(session);
}

/** Rows on their way to the terminal. */
export interface RowsUnderway {
  /** Whether they are on the terminal, for a process that exits and hears no promise any more. */
  onTerminal?: () => boolean;
}

/** The frame that held out the views some rows are painted from. */
export interface HeldOutFrame {
  readonly footerRows: number;
  readonly transaction: string;
}

/** Inline split-footer controls: a resizable live footer under rows committed to scrollback. */
export interface InlineScreen {
  /**
   * Where the footer starts and what it leaves behind, for a terminal the host writes itself. A
   * native session takes the same from its own settings.
   */
  placeFooter(options: { readonly anchorCursor: boolean; readonly clearOnExit: boolean }): void;
  /**
   * Change the footer height, clamped to the terminal. Growing pushes the bottom rows above into
   * scrollback; shrinking clears the freed rows. The next frame is a complete one at the new size.
   */
  setFooterRows(rows: number): Promise<void>;
  /**
   * How many calls so far moved the rows above the footer: every `writeAbove`, and every
   * `setFooterRows` that shrank the footer and so left blank rows above it.
   */
  disturbances(): number;
  /** Send a sequence that draws nothing, such as a working directory report. */
  report(sequence: string): Promise<void>;
  /**
   * Append rows at the bottom of the area above the footer, scrolling older rows into scrollback.
   * `underway` learns how to ask for them. With `frame` the footer gets that height in the same
   * write: what moves from the footer to these rows is never on neither side.
   */
  writeAbove(rows: readonly string[], underway?: RowsUnderway, frame?: HeldOutFrame): Promise<void>;
  /** The app is closing: what is still to be written no longer waits for the terminal's answers. */
  endFooterAnswers?(): void;
  /**
   * Lay rows written above out again after a width change: `replaced` (on screen) become `rows`
   * from `kept` on. A terminal that cannot reach them, or is given `null` for them, is cleared
   * and given all of `rows`.
   */
  rewriteAbove(
    replaced: readonly string[] | null,
    rows: readonly string[],
    kept: number,
  ): Promise<void>;
  /** Clear the screen and scrollback, then repaint the footer. */
  clearScrollback(): Promise<void>;
}

function unsupported(name: string): never {
  throw new TypeError(`native session does not support ${name}`);
}

/**
 * Whether `row` can wrap to more than `room` screen rows. It is then printed over the footer, which
 * has to be drawn again, as is one that fills the screen. A character takes two columns at most, and
 * a wide one leaves the last column free where it does not fit.
 */
function canOutgrow(row: string, room: number, columns: number): boolean {
  const characters = (room * (columns - 1)) / 2;
  return row.length > characters && stripVTControlCharacters(row).length > characters;
}

export function createInlineScreen(
  app: Pick<TerminalAppFacade<unknown, unknown>, "repaintInFull">,
  session: Pick<TerminalSession, "setFooterHeight" | "invalidateBaseline"> & {
    readonly snapshot: Pick<TerminalSessionSnapshot, "geometry" | "requestedFooterHeight">;
  },
  stdio: StdioTerminal | null,
): InlineScreen {
  const handle = (): StdioTerminal["handle"] => {
    if (stdio === null) throw new TypeError("inline screen requires a stdio terminal");
    return stdio.handle;
  };
  let native: NativeInlineSession | null = null;
  let disturbances = 0;
  let tickets = 0;
  /** The footer has another height than the last complete frame. */
  let resized = false;
  /**
   * The terminal has the rows: whatever fails from here on, the caller must not take the write for
   * a failed one and send them again.
   */
  const afterWrite = (draw: () => void): void => {
    try {
      draw();
    } catch (cause: unknown) {
      logEvent("warn", "sytui.inline.not-redrawn", {
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  };
  const redraw = (): void => {
    session.invalidateBaseline();
    app.repaintInFull();
  };
  const writeNative = async (
    terminal: NativeInlineSession,
    rows: readonly string[],
    underway: RowsUnderway | undefined,
    frame: HeldOutFrame | undefined,
  ): Promise<void> => {
    tickets += 1;
    const ticket = tickets;
    if (underway !== undefined) underway.onTerminal = () => terminal.wroteAbove?.(ticket) === true;
    try {
      await (terminal.writeAbove?.(rows, ticket, frame?.footerRows, frame?.transaction) ??
        unsupported("writeAbove"));
    } catch (cause: unknown) {
      // The session can fail or close between the write and its receipt.
      if (terminal.wroteAbove?.(ticket) !== true) throw cause;
    }
  };
  const inline: InlineScreen = Object.freeze({
    disturbances: (): number => disturbances,
    placeFooter(options: { readonly anchorCursor: boolean; readonly clearOnExit: boolean }): void {
      stdio?.handle.placeFooter(options);
    },
    async setFooterRows(rows: number): Promise<void> {
      if (rows < session.snapshot.requestedFooterHeight) disturbances += 1;
      if (native === null) {
        const terminal = handle();
        session.setFooterHeight(rows);
        await terminal.setFooterHeight(rows);
      } else {
        session.setFooterHeight(rows);
        await (native.setFooterRows?.(session.snapshot.requestedFooterHeight) ??
          unsupported("setFooterRows"));
      }
      app.repaintInFull();
    },
    async report(sequence: string): Promise<void> {
      const bytes = new TextEncoder().encode(sequence);
      if (native === null) handle().report(bytes);
      else await native.writeTerminalSequence?.(bytes);
    },
    async writeAbove(
      rows: readonly string[],
      underway?: RowsUnderway,
      frame?: HeldOutFrame,
    ): Promise<void> {
      const before = session.snapshot.requestedFooterHeight;
      const height = frame?.footerRows ?? before;
      if (native === null) {
        if (height !== before) await inline.setFooterRows(height);
        disturbances += 1;
        if (rows.length > 0) await handle().writeAbove(rows);
      } else {
        // Ahead of the write: a session whose terminal is lent refuses it.
        if (height !== before) {
          session.setFooterHeight(height);
          resized = true;
        }
        disturbances += height < before ? 2 : 1;
        await writeNative(native, rows, underway, frame);
      }
      afterWrite(() => {
        if (resized) app.repaintInFull();
        resized = false;
        const { renderOffset, terminalWidth } = session.snapshot.geometry;
        if (renderOffset <= 1 || rows.some((row) => canOutgrow(row, renderOffset, terminalWidth))) {
          redraw();
        }
      });
    },
    endFooterAnswers: (): void => native?.endFooterAnswers?.(),
    async rewriteAbove(
      replaced: readonly string[] | null,
      rows: readonly string[],
      kept: number,
    ): Promise<void> {
      await (native === null
        ? handle().rewriteAbove(replaced, rows, kept)
        : (native.rewriteAbove?.(replaced, rows, kept) ?? unsupported("rewriteAbove")));
      // Either way the rows under the footer moved, so the next frame must be complete.
      afterWrite(redraw);
    },
    async clearScrollback(): Promise<void> {
      await (native === null
        ? handle().clearScrollback()
        : (native.clearScrollback?.() ?? unsupported("clearScrollback")));
      afterWrite(redraw);
    },
  });
  nativeBindings.set(inline, (bound) => {
    native = bound;
  });
  return inline;
}
