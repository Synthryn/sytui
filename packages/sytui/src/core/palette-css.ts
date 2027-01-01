/** The 16 base colours as xterm draws them. */
const BASE_COLORS = [
  "#000000 #cd0000 #00cd00 #cdcd00 #0000ee #cd00cd #00cdcd #e5e5e5",
  "#7f7f7f #ff0000 #00ff00 #ffff00 #5c5cff #ff00ff #00ffff #ffffff",
]
  .join(" ")
  .split(" ");
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

/** A palette number, or a colour that is CSS already, as CSS; null is the terminal's own colour. */
export function cssColor(color: number | string | null): string | null {
  if (typeof color !== "number") return color;
  if (color < 16) return BASE_COLORS[color] ?? null;
  if (color < 232) {
    const index = color - 16;
    const levels = [Math.floor(index / 36), Math.floor(index / 6) % 6, index % 6];
    return `rgb(${levels.map((level) => String(CUBE_LEVELS[level])).join(",")})`;
  }
  const grey = String(8 + (color - 232) * 10);
  return `rgb(${grey},${grey},${grey})`;
}
