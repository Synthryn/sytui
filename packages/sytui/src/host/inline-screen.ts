import type { TerminalAppFacade } from "./facade.ts";
import type { TerminalSession } from "./session.ts";
import type { StdioTerminal } from "./stdio.ts";
import type { NativeSessionHandle } from "./native-public-types.ts";

type NativeInlineSession = Pick<
  NativeSessionHandle,
  "setFooterRows" | "writeAbove" | "clearScrollback"
>;

/** Screens whose terminal is owned by a native session, which prints on their behalf. */
const nativeBindings = new WeakMap<InlineScreen, (session: NativeInlineSession) => void>();

/** Route an inline screen's terminal output through the native session that now owns the terminal. */
export function bindNativeInlineScreen(inline: InlineScreen, session: NativeInlineSession): void {
  nativeBindings.get(inline)?.(session);
}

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
  let native: NativeInlineSession | null = null;
  const nativeMethod = <Name extends keyof NativeInlineSession>(
    name: Name,
  ): NonNullable<NativeInlineSession[Name]> => {
    const method = native?.[name];
    if (method === undefined) throw new TypeError(`native session does not support ${name}`);
    return method;
  };
  const inline: InlineScreen = Object.freeze({
    async setFooterRows(rows: number): Promise<void> {
      if (native === null) {
        const terminal = handle();
        session.setFooterHeight(rows);
        await terminal.setFooterHeight(rows);
      } else {
        session.setFooterHeight(rows);
        await nativeMethod("setFooterRows")(session.snapshot.requestedFooterHeight);
      }
      app.repaintInFull();
    },
    writeAbove: (rows: readonly string[]): Promise<void> =>
      native === null ? handle().writeAbove(rows) : nativeMethod("writeAbove")(rows),
    async clearScrollback(): Promise<void> {
      await (native === null ? handle().clearScrollback() : nativeMethod("clearScrollback")());
      session.invalidateBaseline();
      app.repaintInFull();
    },
  });
  nativeBindings.set(inline, (bound) => {
    native = bound;
  });
  return inline;
}
