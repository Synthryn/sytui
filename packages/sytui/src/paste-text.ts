import type { DirectInputCutEvent, DirectPasteEvent } from "./direct-event-types.ts";
import type { InputErrorEvent } from "./host/index.ts";
import { propFunction } from "./direct-interaction-props.ts";
import { publicInstanceOf, type DirectInstance } from "./react/index.ts";

/** Every control character but tab and line feed: C0, DEL and C1. */
const CONTROLS = /[^\P{Cc}\t\n]/gu;

/**
 * Pasted bytes are untrusted: line ends become LF, stray bracketed-paste markers and control
 * characters go, and a single-line field gets a space for a line break.
 */
export function normalizePaste(text: string, singleLine: boolean): string {
  const clean = text
    .replaceAll("\u001b[200~", "")
    .replaceAll("\u001b[201~", "")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROLS, "");
  // A line break around the text would leave a space nobody sees in a one-line value.
  return singleLine ? clean.replace(/^\n+|\n+$/g, "").replace(/\n+/g, " ") : clean;
}

/** What an input could not take. */
export interface InputCut {
  readonly droppedBytes: number;
  readonly limitBytes: number;
  /** Set when the field's own `maxLength` refused the text. */
  readonly maxLength?: number;
}

/** Raises `onInputCut` on `target`, then shows the default notice unless the handler prevented it. */
export function reportInputCut(
  target: DirectInstance | undefined,
  cut: InputCut,
  batch: (run: () => void) => void,
  notify: ((message: string) => void) | undefined,
): void {
  let prevented = false;
  const handler = target === undefined ? null : propFunction(target, "onInputCut");
  if (target !== undefined && handler !== null) {
    const event: DirectInputCutEvent = {
      type: "inputcut",
      ...cut,
      target: publicInstanceOf(target),
      preventDefault: () => {
        prevented = true;
      },
    };
    batch(() => handler(event));
  }
  if (!prevented) {
    notify?.(
      `Input cut: ${String(cut.droppedBytes)} bytes dropped, the limit is ${String(cut.limitBytes)} bytes.`,
    );
  }
}

/** The cut an input error reports when the parser discarded a paste over its limit, else null. */
export function oversizedPaste(event: InputErrorEvent): InputCut | null {
  const sizes = /paste of (\d+) bytes exceeds the (\d+) byte limit/.exec(event.received.join(" "));
  return sizes === null ? null : { droppedBytes: Number(sizes[1]), limitBytes: Number(sizes[2]) };
}

/** Shows a paste to `target`'s `onPaste`: "taken" when it prevented the default insertion. */
export function offerPaste(
  target: DirectInstance | undefined,
  text: string,
  batch: (run: () => void) => void,
): "none" | "seen" | "taken" {
  const handler = target === undefined ? null : propFunction(target, "onPaste");
  if (target === undefined || handler === null) return "none";
  let taken = false;
  const event: DirectPasteEvent = {
    type: "paste",
    text,
    target: publicInstanceOf(target),
    preventDefault: () => {
      taken = true;
    },
  };
  batch(() => handler(event));
  return taken ? "taken" : "seen";
}
