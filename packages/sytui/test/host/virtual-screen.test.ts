import { at } from "../../src/runtime/indexed.ts";
import { describe, expect, it } from "vitest";

import { createVirtualScreen } from "../../src/testing-virtual-screen.ts";

const encoder = new TextEncoder();

describe("virtual terminal screen", () => {
  it("strips unsupported strings and resynchronizes the cursor", () => {
    const bytes = encoder.encode(
      "a\u001b]0;title\u0007\u001b_Gi=1;image\u001b\\\u001bPimage\u001b\\\u001bXsos\u001b\\\u001b^pm\u001b\\\u001b[2;4Hok\u001b[?25l",
    );
    const expected = {
      rows: ["a       ", "   ok   "],
      cursor: { column: 5, row: 1, visible: false },
    };

    for (let split = 0; split <= bytes.length; split += 1) {
      const screen = createVirtualScreen(8, 2);
      screen.apply(bytes.slice(0, split));
      screen.apply(bytes.slice(split));
      const { cells: _cells, ...snapshot } = screen.snapshot();
      expect(snapshot).toEqual(expected);
    }
  });

  it.each([
    ["deletes lines", "\u001b[2;1H\u001b[2M", ["abcd", "mnop", "    ", "    "]],
    ["inserts lines", "\u001b[2;1H\u001b[L", ["abcd", "    ", "efgh", "ijkl"]],
    ["scrolls up", "\u001b[S", ["efgh", "ijkl", "mnop", "    "]],
    ["scrolls down", "\u001b[9T", ["    ", "    ", "    ", "    "]],
    ["erases cells", "\u001b[2;2H\u001b[2X", ["abcd", "e  h", "ijkl", "mnop"]],
    ["deletes cells", "\u001b[2;2H\u001b[2P", ["abcd", "eh  ", "ijkl", "mnop"]],
    ["inserts cells", "\u001b[2;2H\u001b[@", ["abcd", "e fg", "ijkl", "mnop"]],
    [
      "keeps the rows outside the margins",
      "\u001b[2;3r\u001b[2;1H\u001b[M\u001b[r\u001b[4;4H!",
      ["abcd", "ijkl", "    ", "mno!"],
    ],
    [
      "deletes nothing outside the margins",
      "\u001b[2;3r\u001b[M",
      ["abcd", "efgh", "ijkl", "mnop"],
    ],
    [
      "scrolls between side margins",
      "\u001b[1;3r\u001b[?69h\u001b[2;3s\u001b[S\u001b[?69l\u001b[r\u001b[4;1H\u001b[M",
      ["afgd", "ejkh", "i  l", "    "],
    ],
  ])("%s as a terminal does", (_, command, rows) => {
    const screen = createVirtualScreen(4, 4);
    screen.apply(encoder.encode(`abcd\r\nefgh\r\nijkl\r\nmnop\u001b[H${command}`));
    expect(screen.snapshot().rows).toEqual(rows);
  });

  it.each([
    ["A", 2, 0],
    ["B", 2, 4],
    ["C", 4, 2],
    ["D", 0, 2],
    ["G", 1, 2],
    ["d", 2, 1],
  ])("applies CSI 2%s with terminal coordinates", (command, column, row) => {
    const screen = createVirtualScreen(5, 5);
    screen.apply(encoder.encode(`\u001b[3;3H\u001b[2${command}x`));
    expect(at(at(screen.snapshot().cells, row), column).text).toBe("x");
    expect(screen.snapshot().cursor).toEqual({ column: column + 1, row, visible: true });
  });

  it.each(["", "0"])("defaults CSI movement parameter %j to one", (parameter) => {
    const screen = createVirtualScreen(5, 5);
    screen.apply(encoder.encode(`\u001b[3;3H\u001b[${parameter}Ax\u001b[${parameter}By`));
    expect(screen.snapshot().rows).toEqual(["     ", "  x  ", "   y ", "     ", "     "]);
    screen.apply(encoder.encode(`\u001b[3;3H\u001b[${parameter}Cx\u001b[${parameter}Dy`));
    expect(screen.snapshot().rows[2]).toBe("   y ");
    screen.apply(encoder.encode(`\u001b[${parameter}G\u001b[${parameter}dz`));
    expect(screen.snapshot().rows[0]).toBe("z    ");
  });

  it("clamps relative and absolute movement at screen edges without scrolling", () => {
    const screen = createVirtualScreen(5, 3);
    screen.apply(
      encoder.encode("\u001b[999B\u001b[999Cx\u001b[999A\u001b[999Dy\u001b[999Gz\u001b[999dq"),
    );
    expect(screen.snapshot().rows).toEqual(["y   z", "     ", "    q"]);
  });

  it("retains SGR deltas across writes and resets only the named attributes", () => {
    const screen = createVirtualScreen(8, 1);
    screen.apply(encoder.encode("\u001b[48;5;0m\u001b[7;38;5;7ma"));
    const first = screen.snapshot();
    screen.apply(encoder.encode("\u001b[27;38;5;3mb\u001b[0mc"));
    expect(at(first.cells, 0)[0]).toMatchObject({
      text: "a",
      inverse: true,
      foreground: 7,
      background: 0,
    });
    expect(at(screen.snapshot().cells, 0).slice(0, 3)).toEqual([
      at(first.cells, 0)[0],
      expect.objectContaining({ text: "b", inverse: false, foreground: 3, background: 0 }),
      expect.objectContaining({ text: "c", inverse: false, foreground: null, background: null }),
    ]);
  });

  it("handles basic, bright and RGB colors and independent SGR attribute resets", () => {
    const screen = createVirtualScreen(5, 1);
    screen.apply(
      encoder.encode(
        "\u001b[1;2;3;4;31;104ma\u001b[22;23;24;38;2;1;2;3;48;2;4;5;6mb\u001b[39;49mc\u001b[91;44md",
      ),
    );
    expect(at(screen.snapshot().cells, 0).slice(0, 4)).toEqual([
      expect.objectContaining({
        text: "a",
        bold: true,
        dim: true,
        italic: true,
        underline: true,
        foreground: 1,
        background: 12,
      }),
      expect.objectContaining({
        text: "b",
        bold: false,
        dim: false,
        italic: false,
        underline: false,
        foreground: "rgb(1,2,3)",
        background: "rgb(4,5,6)",
      }),
      expect.objectContaining({ text: "c", foreground: null, background: null }),
      expect.objectContaining({ text: "d", foreground: 9, background: 4 }),
    ]);
  });
});
