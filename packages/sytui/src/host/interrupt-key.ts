import { layoutFallbackKey } from "../runtime/layout-fallback-key.ts";

interface InterruptKeyEvent {
  readonly key: string;
  readonly baseLayoutKey?: string;
  readonly modifiers: readonly string[];
  readonly eventType?: "press" | "repeat" | "release";
  readonly phase?: "press" | "repeat" | "release";
}

const INTERRUPT = "\u0003";
const INTERRUPT_KEY = "99;5";

/** Whether a Ctrl+C can be in `input`: the byte, or the key in the Kitty protocol (`99;5u`). */
export function mayInterrupt(input: Uint8Array | string): boolean {
  const searched =
    typeof input === "string"
      ? input
      : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return searched.includes(INTERRUPT) || searched.includes(INTERRUPT_KEY);
}

/** Whether `input` is the byte of a Ctrl+C and nothing else. */
export function isLoneInterrupt(input: Uint8Array): boolean {
  return input.byteLength === 1 && input[0] === INTERRUPT.codePointAt(0);
}

/** Keep physical Ctrl-C recognition identical across parser and native routes. */
export function isCtrlCInterruptKey(event: InterruptKeyEvent): boolean {
  if ((event.eventType ?? event.phase) === "release") return false;
  const controlPrefix = "Control-";
  const hasControlPrefix = event.key.startsWith(controlPrefix);
  const key = (hasControlPrefix ? event.key.slice(controlPrefix.length) : event.key).toLowerCase();
  const baseLayoutKey = layoutFallbackKey(event)?.toLowerCase();
  return (
    (key === "c" || baseLayoutKey === "c") &&
    (hasControlPrefix || event.modifiers.includes("ctrl") || event.modifiers.includes("control"))
  );
}
