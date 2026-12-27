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
    encode(`\u001b[1;${renderOffset || geometry.terminalHeight}r\u001b[?6h\u001b[H`),
    bytes,
    encode("\u001b[0m\u001b[?6l\u001b[r"),
  ]);
}

export function frameEnvelope(bytes: Uint8Array, geometry: TerminalScreenGeometry): Uint8Array {
  const { renderOffset, terminalHeight } = geometry;
  const footerTop = renderOffset + 1;
  return concatBytes([
    encode(`\u001b[${footerTop};${terminalHeight}r\u001b[?6h\u001b[H`),
    bytes,
    encode("\u001b[0m\u001b[?6l\u001b[r"),
  ]);
}

export function encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}
