import type { VirtualCell, VirtualScreenSnapshot } from "./testing-virtual-screen.ts";

const RESET = "\u001b[0m";

/** SGR parameters of a cell's style; empty for the terminal's default. */
function sgr(cell: VirtualCell): string {
  const parameters = [
    cell.bold ? "1" : "",
    cell.dim ? "2" : "",
    cell.italic ? "3" : "",
    cell.underline ? "4" : "",
    cell.inverse ? "7" : "",
    colorParameters(cell.foreground, "38"),
    colorParameters(cell.background, "48"),
  ];
  return parameters.filter((parameter) => parameter !== "").join(";");
}

function colorParameters(color: VirtualCell["foreground"], layer: "38" | "48"): string {
  if (color === null) return "";
  if (typeof color === "number") return `${layer};5;${String(color)}`;
  return `${layer};2;${color.slice(4, -1).replaceAll(",", ";")}`;
}

/** The 16 base colours as xterm draws them. */
const BASE_COLORS = [
  "#000000 #cd0000 #00cd00 #cdcd00 #0000ee #cd00cd #00cdcd #e5e5e5",
  "#7f7f7f #ff0000 #00ff00 #ffff00 #5c5cff #ff00ff #00ffff #ffffff",
]
  .join(" ")
  .split(" ");
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

export function cssColor(color: VirtualCell["foreground"]): string | null {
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

function css(cell: VirtualCell): string {
  let foreground = cssColor(cell.foreground);
  let background = cssColor(cell.background);
  if (cell.inverse) {
    [foreground, background] = [background ?? "Canvas", foreground ?? "CanvasText"];
  }
  return [
    foreground === null ? "" : `color:${foreground}`,
    background === null ? "" : `background:${background}`,
    cell.bold ? "font-weight:bold" : "",
    cell.dim ? "opacity:0.5" : "",
    cell.italic ? "font-style:italic" : "",
    cell.underline ? "text-decoration:underline" : "",
  ]
    .filter((declaration) => declaration !== "")
    .join(";");
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** One line per row, cells of one style joined and written by `write`; plain blanks at the end go. */
function rows(
  screen: VirtualScreenSnapshot,
  style: (cell: VirtualCell) => string,
  write: (text: string, style: string) => string,
): string {
  const lines = screen.cells.map((cells) => {
    const runs: { text: string; style: string }[] = [];
    for (const cell of cells) {
      const own = style(cell);
      const last = runs.at(-1);
      if (last !== undefined && last.style === own) last.text += cell.text;
      else runs.push({ text: cell.text, style: own });
    }
    const tail = runs.at(-1);
    if (tail?.style === "") tail.text = tail.text.trimEnd();
    return runs.map((run) => write(run.text, run.style)).join("");
  });
  return lines.join("\n").replace(/\n+$/u, "");
}

export function screenAnsi(screen: VirtualScreenSnapshot): string {
  return rows(screen, sgr, (text, style) =>
    style === "" ? text : `\u001b[${style}m${text}${RESET}`,
  );
}

export function screenHtml(screen: VirtualScreenSnapshot): string {
  const body = rows(screen, css, (text, style) =>
    style === "" ? escapeHtml(text) : `<span style="${style}">${escapeHtml(text)}</span>`,
  );
  return `<pre>${body}</pre>`;
}
