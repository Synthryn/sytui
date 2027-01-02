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
/** The longest text either escape-sequence form carries through tmux 3.4 and 3.9 (measured). */
const TMUX_MAX_TEXT_BYTES = 786_420;
/** One for each call: reads of several apps in one process must not wait for each other. */
const detached = (): ClipboardReader =>
  new ClipboardReader({
    send: () => Promise.resolve({ written: false, available: false, message: NO_TERMINAL }),
    environment: detectEnvironment,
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
  read: (options?: SytuiClipboardReadOptions) => detached().read(options),
  receivePaste: (text: string, options?: SytuiPasteOptions) =>
    detached().receivePaste(text, options),
});

/**
 * OSC 52 writes through the bridge's current native session, wrapped for the detected route. Inside
 * tmux, a system-clipboard write goes through `tmux load-buffer -w` first. When that fails, the
 * sequence is sent both plain and in the DCS passthrough. An app that is `served` to another
 * terminal than the process's own uses neither the tmux nor the clipboard nor the files of this
 * machine.
 */
export function nativeClipboard(
  bridge: SequenceSessionSource,
  environment: () => SytuiEnvironment,
  tmuxBuffer: TmuxBufferWriter = tmuxBufferWriter(processEnvironment),
  appName?: () => string | undefined,
  served = false,
): SytuiClipboard {
  const reader = new ClipboardReader({
    send: (sequence) => writeSequence(bridge, sequence),
    lent: () => bridge.gate?.lent === true,
    environment,
    served,
    ...(appName === undefined ? {} : { appName }),
  });
  const clipboard: SytuiClipboard = Object.freeze({
    read: (options?: SytuiClipboardReadOptions) => reader.read(options),
    receivePaste: (text: string, options?: SytuiPasteOptions) => reader.receivePaste(text, options),
    write: async (
      text: string,
      options: SytuiClipboardWriteOptions = {},
    ): Promise<SytuiClipboardWriteReceipt> => {
      const wrap = passthroughFor(environment());
      let plain: Uint8Array;
      try {
        plain = encodeOsc52Write(text, options.target ?? "clipboard");
      } catch (cause: unknown) {
        return Object.freeze({
          ok: false,
          code: "SYTUI_CLIPBOARD_WRITE_FAILED",
          message: cause instanceof Error ? cause.message : "clipboard text cannot be encoded",
        });
      }
      const known: "expected" | "unconfirmed" =
        environment().clipboard.value === "osc52" ? "expected" : "unconfirmed";
      const buffered = wrap === "tmux" && options.target !== "primary" && !served;
      if (buffered && (await tmuxBuffer(text))) {
        return Object.freeze({ ok: true, transport: "tmux-buffer", acceptance: known });
      }
      // tmux silently drops a longer sequence, wrapped or not.
      if (wrap === "tmux" && Buffer.byteLength(text) > TMUX_MAX_TEXT_BYTES) {
        return Object.freeze({
          ok: false,
          code: "SYTUI_CLIPBOARD_WRITE_FAILED",
          message: `tmux drops a clipboard write above ${TMUX_MAX_TEXT_BYTES} bytes`,
        });
      }
      // Inside tmux both forms go out: `set-clipboard on` reads the plain one, `allow-passthrough`
      // forwards the wrapped one.
      const wrapped = wrapForMultiplexer(plain, wrap);
      const sequence = wrap === "tmux" ? Buffer.concat([plain, wrapped]) : wrapped;
      const outcome = await writeSequence(bridge, sequence);
      if (outcome.written) {
        return Object.freeze({
          ok: true,
          transport: wrap === null ? "osc52" : `osc52-${wrap}`,
          // A multiplexer may drop what was wrapped for it.
          acceptance: wrap === null ? known : "unconfirmed",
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
