/* oxlint-disable no-control-regex -- the screen replay matches raw terminal escape sequences */
/** What the text cells of a terminal show after the app's output; pictures are not replayed. */

export function createScreen(cols, rows) {
  const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => " "));
  let row = 0;
  let column = 0;
  let saved = [0, 0];
  let pending = "";
  // One token per match: APC/OSC strings, CSI sequences, DECSC/DECRC, or one printed character.
  const token =
    /\x1b[_\]][^\x1b\x07]*(?:\x1b\\|\x07)|\x1b\[([?>=]?)([0-9;:]*)([ -/]*[@-~])|\x1b([78])|[^\x1b]/gsu;
  const csi = (prefix, params, final, onFrame) => {
    const values = params.split(";").map((value) => (value === "" ? 0 : Number(value)));
    if (final === "H")
      [row, column] = [Math.max(1, values[0]) - 1, Math.max(1, values[1] ?? 1) - 1];
    else if (final === "C") column += Math.max(1, values[0]);
    else if (final === "J") for (const line of grid) line.fill(" ");
    else if (final === "l" && prefix === "?" && values.includes(2026)) onFrame();
  };
  return {
    feed(text, onFrame) {
      const data = pending + text;
      // Keep an unfinished escape sequence for the next chunk.
      const cut = data.lastIndexOf("\x1b");
      const complete =
        cut >= 0 &&
        !/^(?:\x1b[_\]][^\x1b\x07]*(?:\x1b\\|\x07)|\x1b\[[?>=]?[0-9;:]*[ -/]*[@-~]|\x1b[78])/su.test(
          data.slice(cut),
        ) &&
        !data.slice(cut).startsWith("\x1b\\");
      const usable = complete ? data.slice(0, apcStart(data, cut)) : data;
      pending = data.slice(usable.length);
      for (const match of usable.matchAll(token)) {
        if (match[3] !== undefined) csi(match[1], match[2], match[3], onFrame);
        else if (match[4] === "7") saved = [row, column];
        else if (match[4] === "8") [row, column] = saved;
        else if (match[0].length <= 2 && match[0] >= " ") {
          const line = grid[row];
          if (line !== undefined && column < cols) line[column] = match[0];
          column += 1;
        }
      }
    },
    lines: (left, right) => grid.map((line) => line.slice(left, right).join("").trimEnd()),
  };
}

/** Where the unfinished sequence that ends `data` begins: an open APC/OSC string, else the last ESC. */
function apcStart(data, lastEscape) {
  const open = Math.max(data.lastIndexOf("\x1b_"), data.lastIndexOf("\x1b]"));
  if (open < 0) return lastEscape;
  const closed = data.indexOf("\x1b\\", open + 2);
  return closed < 0 ? open : lastEscape;
}

/**
 * Whether the answer to a key stands on the terminal: its text is among the screen's `lines`, or its
 * picture is in the `output` since the key, and no synchronized update or picture upload is open.
 */
export function answerStands(shows, lines, output) {
  if (output.lastIndexOf("\x1b[?2026h") > output.lastIndexOf("\x1b[?2026l")) return false;
  if (typeof shows === "string") return lines.some((line) => line.includes(shows));
  if (!shows.test(output)) return false;
  const last = output.slice(output.lastIndexOf("\x1b_G"));
  return last.includes("\x1b\\") && !/^\x1b_G[^;\x1b]*\bm=1/u.test(last);
}

/** The environment of the shell, minus what would make the app think it runs inside something else. */
export function appEnv(extra) {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(?:REX_|SSH_|TMUX|ZELLIJ|STY$)/u.test(name),
      ),
    ),
    // Measure the React production build, as releases run.
    NODE_ENV: "production",
    COLORTERM: "truecolor",
    NO_COLOR: "",
    ...extra,
  };
}
