import type {
  SytuiClipboard,
  SytuiClipboardReadOptions,
  SytuiClipboardWriteOptions,
  SytuiClipboardWriteReceipt,
  SytuiEnvironment,
  SytuiPasteOptions,
} from "../capabilities.ts";
import { detectEnvironment } from "./environment.ts";
import { ClipboardReader, registerClipboardReader } from "./clipboard-read.ts";
import { processEnvironment } from "../env/env.ts";
import { tmuxBufferWriter, type TmuxBufferWriter } from "./clipboard-tmux.ts";
import { encodeOsc52Write, passthroughFor, wrapForMultiplexer } from "./sequences.ts";
import { writeSequence, type SequenceSessionSource } from "./send.ts";

const NO_TERMINAL = "clipboard access needs a native physical terminal";
const detached = new ClipboardReader({
  send: () => Promise.resolve({ written: false, available: false, message: NO_TERMINAL }),
  environment: () => detectEnvironment(),
});

/** Clipboard for an app without a physical native terminal; pasted file paths still resolve. */
export const UNAVAILABLE_CLIPBOARD: SytuiClipboard = Object.freeze({
  write: (): Promise<SytuiClipboardWriteReceipt> =>
    Promise.resolve(
      Object.freeze({
        ok: false as const,
        code: "SYTUI_CLIPBOARD_UNAVAILABLE" as const,
        message: "clipboard writes need a native physical terminal",
      }),
    ),
  read: (options?: SytuiClipboardReadOptions) => detached.read(options),
  receivePaste: (text: string, options?: SytuiPasteOptions) => detached.receivePaste(text, options),
});

/**
 * OSC 52 writes through the bridge's current native session, wrapped for the detected route. Inside
 * tmux, a system-clipboard write goes through `tmux load-buffer -w` first, and the DCS passthrough is
 * the fallback when that fails.
 */
export function nativeClipboard(
  bridge: SequenceSessionSource,
  environment: () => SytuiEnvironment,
  tmuxBuffer: TmuxBufferWriter = tmuxBufferWriter(processEnvironment),
): SytuiClipboard {
  const reader = new ClipboardReader({
    send: (sequence) => writeSequence(bridge, sequence),
    environment,
  });
  const clipboard: SytuiClipboard = Object.freeze({
    read: (options?: SytuiClipboardReadOptions) => reader.read(options),
    receivePaste: (text: string, options?: SytuiPasteOptions) => reader.receivePaste(text, options),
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
      if (wrap === "tmux" && options.target !== "primary" && (await tmuxBuffer(text))) {
        return Object.freeze({ ok: true, transport: "tmux-buffer", acceptance: "unconfirmed" });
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
  registerClipboardReader(clipboard, reader);
  return clipboard;
}
