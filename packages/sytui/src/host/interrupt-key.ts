import { layoutFallbackKey } from "../runtime/layout-fallback-key.ts";

interface InterruptKeyEvent {
  readonly key: string;
  readonly baseLayoutKey?: string;
  readonly modifiers: readonly string[];
  readonly eventType?: "press" | "repeat" | "release";
  readonly phase?: "press" | "repeat" | "release";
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
