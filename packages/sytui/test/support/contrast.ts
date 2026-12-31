import type { TerminalCell } from "../../src/testing.ts";

type Colour = TerminalCell["foreground"];

function luminance(colour: string): number {
  const channels = colour.match(/\d+/gu) ?? [];
  const [red = 0, green = 0, blue = 0] = channels.map((channel) => {
    const value = Number(channel) / 255;
    return value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** The WCAG contrast of two painted colours. */
export function contrast(one: Colour, other: Colour): number {
  const [low = 0, high = 0] = [luminance(String(one)), luminance(String(other))].toSorted(
    (a, b) => a - b,
  );
  return (high + 0.05) / (low + 0.05);
}
