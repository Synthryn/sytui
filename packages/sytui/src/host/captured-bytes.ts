import type { TerminalScreenGeometry, TerminalScreenOptions } from "./screen.ts";
import { concatBytes } from "./stdio-utils.ts";

/** Bytes of captured output, and the envelopes that place them on a split screen. */

export function toCapturedBytes(value: unknown, encoding: unknown): Uint8Array {
  if (value instanceof Uint8Array) return Uint8Array.from(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (typeof value !== "string") throw new TypeError("stdio captured output must be bytes or text");
  if (encoding === undefined || encoding === "utf8" || encoding === "utf-8") {
    return new TextEncoder().encode(value);
  }
  if (encoding === "base64" || encoding === "hex") {
    return Uint8Array.from(Buffer.from(value, encoding));
  }
  throw new TypeError("stdio captured output encoding is unsupported");
}

export function capturedEnvelope(
  bytes: Uint8Array,
  geometry: TerminalScreenGeometry,
  screen: TerminalScreenOptions,
): Uint8Array {
  const { renderOffset } = geometry;
  if (screen.screenMode !== "split-footer") return bytes;
  return concatBytes([
    encode(`${scrollRegion(1, renderOffset || geometry.terminalHeight)}\u001b[?6h\u001b[H`),
    bytes,
    encode("\u001b[0m\u001b[?6l\u001b[r"),
  ]);
}

/** Terminals ignore a scroll region of one row, so none is set then. */
export function scrollRegion(top: number, bottom: number): string {
  return bottom > top ? `\u001b[${top};${bottom}r` : "";
}

export function frameEnvelope(bytes: Uint8Array, geometry: TerminalScreenGeometry): Uint8Array {
  const { renderOffset, terminalHeight } = geometry;
  const footerTop = renderOffset + 1;
  // Without a region there is no origin mode, so a one-row footer is addressed outright.
  if (footerTop >= terminalHeight) return onRow(bytes, terminalHeight);
  return concatBytes([
    encode(`${scrollRegion(footerTop, terminalHeight)}\u001b[?6h\u001b[H`),
    bytes,
    encode("\u001b[0m\u001b[?6l\u001b[r"),
  ]);
}

/** Move a one-row frame's cursor addresses from the screen's first row to `row`. */
function onRow(bytes: Uint8Array, row: number): Uint8Array {
  const moved = new TextDecoder()
    .decode(bytes)
    .replaceAll(
      /\p{Cc}\[1?(;\d*)?H/gu,
      (_, column: string | undefined) => `\u001b[${row}${column ?? ""}H`,
    );
  return encode(`\u001b[${row};1H${moved}\u001b[0m`);
}

/** Scroll what is on screen up by the footer's rows, so a footer put there erases nothing. */
export function footerPlacement(geometry: TerminalScreenGeometry): Uint8Array {
  return encode(
    `\u001b[0m\u001b[${geometry.terminalHeight};1H${"\n".repeat(geometry.effectiveFooterHeight)}`,
  );
}

export function encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}
