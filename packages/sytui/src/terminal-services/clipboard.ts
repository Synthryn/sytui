import type {
  SytuiClipboard,
  SytuiClipboardWriteOptions,
  SytuiClipboardWriteReceipt,
  SytuiEnvironment,
} from "../capabilities.ts";
import { encodeOsc52Write, wrapForMultiplexer, type PassthroughWrap } from "./sequences.ts";
import { writeSequence, type SequenceSessionSource } from "./send.ts";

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
 * The passthrough a multiplexer needs for a sequence it would otherwise swallow. Mosh drops the
 * sequence either way, so it is never wrapped.
 */
export function passthroughFor(environment: SytuiEnvironment): PassthroughWrap | null {
  if (environment.mosh.value) return null;
  const multiplexer = environment.multiplexer.value;
  return multiplexer === "tmux" || multiplexer === "screen" ? multiplexer : null;
}

/** OSC 52 writes through the bridge's current native session, wrapped for the detected route. */
export function nativeClipboard(
  bridge: SequenceSessionSource,
  environment: () => SytuiEnvironment,
): SytuiClipboard {
  return Object.freeze({
    write: async (
      text: string,
      options: SytuiClipboardWriteOptions = {},
    ): Promise<SytuiClipboardWriteReceipt> => {
      const wrap = passthroughFor(environment());
      let sequence: Uint8Array;
      try {
        sequence = wrapForMultiplexer(encodeOsc52Write(text, options.target ?? "clipboard"), wrap);
      } catch (cause: unknown) {
        return Object.freeze({
          ok: false,
          code: "SYTUI_CLIPBOARD_WRITE_FAILED",
          message: cause instanceof Error ? cause.message : "clipboard text cannot be encoded",
        });
      }
      const outcome = await writeSequence(bridge, sequence);
      if (outcome.written) {
        return Object.freeze({
          ok: true,
          transport: wrap === null ? "osc52" : `osc52-${wrap}`,
          acceptance: "unconfirmed",
        });
      }
      return Object.freeze({
        ok: false,
        code: outcome.available ? "SYTUI_CLIPBOARD_WRITE_FAILED" : "SYTUI_CLIPBOARD_UNAVAILABLE",
        message: outcome.message,
      });
    },
  });
}
