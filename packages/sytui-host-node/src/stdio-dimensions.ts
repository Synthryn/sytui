import {
  parseTerminalDimensions,
  readStreamDimensions,
  type TerminalDimensions,
} from "./platform-adapter.ts";

export function resizeDimensions(
  arguments_: readonly unknown[],
  output: { readonly columns?: number; readonly rows?: number },
  input: { readonly columns?: number; readonly rows?: number },
  resizeSource: { readonly columns?: number; readonly rows?: number } | null,
  outputIsTTY: boolean,
  inputIsTTY: boolean,
  lastValid: TerminalDimensions,
): TerminalDimensions | null {
  if (arguments_.length > 0) {
    const eventDimensions = parseTerminalDimensions(arguments_[0]);
    if (eventDimensions !== null) return eventDimensions;
  }
  return (
    (outputIsTTY ? readStreamDimensions(output) : null) ??
    (inputIsTTY ? readStreamDimensions(input) : null) ??
    (resizeSource === null ? null : readStreamDimensions(resizeSource)) ??
    lastValid
  );
}

export function sameDimensions(first: TerminalDimensions, second: TerminalDimensions): boolean {
  return first.columns === second.columns && first.rows === second.rows;
}
