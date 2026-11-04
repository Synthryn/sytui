import type { SytuiClipboard, SytuiClipboardWriteReceipt } from "./capabilities.ts";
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

/**
 * Whether the native terminal wrapped the write for tmux. The native session
 * classifies its terminal once from the process environment, with this rule:
 * tmux marks the route unless Mosh does.
 */
function behindTmux(): boolean {
  return !["MOSH_CONNECTION", "MOSH_IP", "MOSH_PORT"].some(isSet) && isSet("TMUX");
}

function isSet(name: string): boolean {
  return (process.env[name] ?? "") !== "";
}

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
        await write.call(bridge.session, text);
        return Object.freeze({
          ok: true,
          transport: behindTmux() ? "osc52-tmux" : "osc52",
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
