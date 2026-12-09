import type { TerminalAppFacade } from "./facade.ts";
import type { TerminalSession } from "./session.ts";
import type { StdioTerminal } from "./stdio.ts";

/** Inline split-footer controls: a resizable live footer under rows committed to scrollback. */
export interface InlineScreen {
  /**
   * Change the footer height, clamped to the terminal. Growing pushes the bottom rows above into
   * scrollback; shrinking clears the freed rows. The next frame is a complete one at the new size.
   */
  setFooterRows(rows: number): Promise<void>;
  /** Append rows at the bottom of the area above the footer, scrolling older rows into scrollback. */
  writeAbove(rows: readonly string[]): Promise<void>;
  /** Clear the screen and scrollback, then repaint the footer. */
  clearScrollback(): Promise<void>;
}

export function createInlineScreen<State, Root>(
  app: TerminalAppFacade<State, Root>,
  session: TerminalSession,
  stdio: StdioTerminal | null,
): InlineScreen {
  const handle = (): StdioTerminal["handle"] => {
    if (stdio === null) throw new TypeError("inline screen requires a stdio terminal");
    return stdio.handle;
  };
  return Object.freeze({
    async setFooterRows(rows: number): Promise<void> {
      const terminal = handle();
      session.setFooterHeight(rows);
      await terminal.setFooterHeight(rows);
      app.repaintInFull();
    },
    writeAbove: (rows: readonly string[]): Promise<void> => handle().writeAbove(rows),
    async clearScrollback(): Promise<void> {
      await handle().clearScrollback();
      session.invalidateBaseline();
      app.repaintInFull();
    },
  });
}
