import type { DirectInputCutEvent } from "./direct-event-types.ts";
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
  return singleLine ? clean.replace(/\n+/g, " ") : clean;
}

/** What an input could not take. */
export interface InputCut {
  readonly droppedBytes: number;
  readonly limitBytes: number;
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
