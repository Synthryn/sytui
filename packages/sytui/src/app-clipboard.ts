import type { SytuiClipboard, SytuiClipboardWriteReceipt } from "./facade-types.ts";
import type { NativeFacadeBridge } from "./native-facade.ts";

/** Clipboard for an app without a physical native terminal. */
export const UNAVAILABLE_CLIPBOARD: SytuiClipboard = Object.freeze({
  write: (): Promise<SytuiClipboardWriteReceipt> =>
    Promise.resolve(
      Object.freeze({
        ok: false as const,
        code: "SYTUI_CLIPBOARD_UNAVAILABLE" as const,
        message: "clipboard writes need a native physical terminal",
      }),
    ),
});

/** Write through the bridge's current native session, serialized with frames. */
export function nativeClipboard<State>(bridge: NativeFacadeBridge<State>): SytuiClipboard {
  return Object.freeze({
    write: async (text: string): Promise<SytuiClipboardWriteReceipt> => {
      const write = bridge.session?.writeClipboardText;
      if (write === undefined) {
        return Object.freeze({
          ok: false,
          code: "SYTUI_CLIPBOARD_UNAVAILABLE",
          message: "clipboard writes need a native physical terminal",
        });
      }
      try {
        // The route is read before the write: the native session fences the
        // write to the same route generation and wraps it for tmux.
        const tmux =
          bridge.session?.terminalObservation?.call(bridge.session)?.hostRoute === "tmux";
        await write.call(bridge.session, text);
        return Object.freeze({
          ok: true,
          transport: tmux ? "osc52-tmux" : "osc52",
          acceptance: "unconfirmed",
        });
      } catch (cause: unknown) {
        return Object.freeze({
          ok: false,
          code: "SYTUI_CLIPBOARD_WRITE_FAILED",
          message: cause instanceof Error ? cause.message : "native clipboard write failed",
        });
      }
    },
  });
}
