import type {
  SytuiClipboard,
  SytuiClipboardWriteReceipt,
} from "./capabilities.ts";
import { isStaleGenerationRefusal } from "./host/native-stale-generation.ts";
import type { NativeSessionHandle } from "./host/native-public-types.ts";
import { environmentSet } from "./env/env.ts";

const CLIPBOARD_WRITE_ATTEMPTS = 3;

/** The part of the native bridge a clipboard write needs: whichever session is current. */
export interface ClipboardSessionSource {
  readonly session: Pick<NativeSessionHandle, "writeClipboardText"> | null;
}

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
  return (
    !["MOSH_CONNECTION", "MOSH_IP", "MOSH_PORT"].some(environmentSet) &&
    environmentSet("TMUX")
  );
}

/** Write through the bridge's current native session, serialized with frames. */
export function nativeClipboard(
  bridge: ClipboardSessionSource,
): SytuiClipboard {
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
      // A resize landing while the write waits makes the session refuse it; ask again, a few
      // times at most so a terminal that keeps resizing cannot hold the caller forever.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await write.call(bridge.session, text);
          return Object.freeze({
            ok: true,
            transport: behindTmux() ? "osc52-tmux" : "osc52",
            acceptance: "unconfirmed",
          });
        } catch (cause: unknown) {
          if (
            attempt < CLIPBOARD_WRITE_ATTEMPTS &&
            isStaleGenerationRefusal(cause)
          )
            continue;
          return Object.freeze({
            ok: false,
            code: "SYTUI_CLIPBOARD_WRITE_FAILED",
            message:
              cause instanceof Error
                ? cause.message
                : "native clipboard write failed",
          });
        }
      }
    },
  });
}
