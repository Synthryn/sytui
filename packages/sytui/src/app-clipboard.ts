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
        await write.call(bridge.session, text);
        return Object.freeze({ ok: true, transport: "osc52", acceptance: "unconfirmed" });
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
