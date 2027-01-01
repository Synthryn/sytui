import { Duplex, Writable } from "node:stream";
import { assert, describe, expect, it, vi } from "vitest";
import { at } from "../../src/runtime/indexed.ts";
import { createStdioTerminal } from "../../src/host/index.ts";
import { lendStdioTerminal } from "../../src/host/stdio.ts";
import { CLOSE_PLAN, FakeInput, FakeOutput, OPEN_PLAN, textBytes } from "./stdio-support.ts";

/** A scrolling terminal: scroll regions, origin mode and scrollback, enough for footer bytes. */
class ScrollingTerminal {
  readonly scrollback: string[] = [];
  readonly screen: string[][];
  readonly syncDepth: number[] = [];
  top = 0;
  bottom: number;
  row = 0;
  column = 0;
  origin = false;

  readonly columns: number;
  readonly rows: number;

  constructor(columns: number, rows: number) {
    this.columns = columns;
    this.rows = rows;
    this.bottom = rows - 1;
    this.screen = Array.from({ length: rows }, () => this.blank());
  }

  lines(): string[] {
    return this.screen.map((line) => line.join("").trimEnd());
  }

  apply(bytes: Uint8Array): void {
    const text = new TextDecoder().decode(bytes);
    for (let index = 0; index < text.length; index += 1) {
      const character = text.charAt(index);
      if (character === "\u001b" && text[index + 1] === "[") {
        const end = text.slice(index + 2).search(/[\u0040-\u007e]/);
        const body = text.slice(index + 2, index + 2 + end);
        this.csi(body, text.charAt(index + 2 + end));
        index += 2 + end;
      } else if (character === "\n") this.lineFeed();
      else if (character === "\r") this.column = 0;
      else {
        // A character past the last column goes to the next row.
        if (this.column >= this.columns) {
          this.column = 0;
          this.lineFeed();
        }
        at(this.screen, this.row)[this.column++] = character;
      }
    }
  }

  private blank(): string[] {
    return Array.from({ length: this.columns }, () => " ");
  }

  private lineFeed(): void {
    if (this.row === this.bottom) {
      const [gone] = this.screen.splice(this.top, 1);
      if (this.top === 0) this.scrollback.push((gone ?? []).join("").trimEnd());
      this.screen.splice(this.bottom, 0, this.blank());
    } else this.row = Math.min(this.rows - 1, this.row + 1);
  }

  private csi(body: string, final: string): void {
    const numbers = body.replace("?", "").split(";").map(Number);
    const first = numbers[0] || 1;
    if (body.startsWith("?")) {
      if (numbers[0] === 6) this.origin = final === "h";
      if (numbers[0] === 2026) this.syncDepth.push(final === "h" ? 1 : -1);
      return;
    }
    if (final === "r") {
      this.top = body === "" ? 0 : first - 1;
      this.bottom = body === "" ? this.rows - 1 : (numbers[1] ?? this.rows) - 1;
      this.home();
    } else if (final === "H") {
      const base = this.origin ? this.top : 0;
      this.row = Math.min(this.rows - 1, base + first - 1);
      this.column = (numbers[1] || 1) - 1;
    } else if (final === "A") this.row = Math.max(0, this.row - first);
    else if (final === "B") this.row = Math.min(this.rows - 1, this.row + first);
    else if (final === "C") this.column = Math.min(this.columns - 1, this.column + first);
    else if (final === "L") {
      for (let line = 0; line < first; line += 1) {
        this.screen.splice(this.bottom, 1);
        this.screen.splice(this.row, 0, this.blank());
      }
    } else if (final === "M") {
      for (let line = 0; line < first; line += 1) {
        this.screen.splice(this.row, 1);
        this.screen.splice(this.bottom, 0, this.blank());
      }
    } else if (final === "J" && (body === "" || numbers[0] === 0)) {
      at(this.screen, this.row).fill(" ", this.column);
      for (let row = this.row + 1; row < this.rows; row += 1) this.screen[row] = this.blank();
    } else if (final === "K" && numbers[0] === 2) this.screen[this.row] = this.blank();
    else if (final === "J" && numbers[0] === 2) {
      for (let row = 0; row < this.rows; row += 1) this.screen[row] = this.blank();
    } else if (final === "J" && numbers[0] === 3) this.scrollback.length = 0;
  }

  private home(): void {
    this.row = this.origin ? this.top : 0;
    this.column = 0;
  }
}

function setup(rows = 10, footerHeight = 3) {
  const output = new FakeOutput();
  output.rows = rows;
  output.columns = 20;
  const terminal = createStdioTerminal({
    input: new FakeInput(),
    output,
    screenMode: "split-footer",
    footerHeight,
    dimensions: { columns: 20, rows },
  });
  expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
  const view = new ScrollingTerminal(20, rows);
  const consumed = { count: 0 };
  const flush = (): void => {
    for (const bytes of output.writes.slice(consumed.count)) view.apply(bytes);
    consumed.count = output.writes.length;
  };
  const frame = async (...lines: string[]): Promise<void> => {
    await terminal.sink.write(textBytes(lines.join("\r\n")), 0);
    flush();
  };
  return { output, terminal, view, flush, frame };
}

const committed = (view: ScrollingTerminal): string[] =>
  [...view.scrollback, ...view.lines()].filter((line) => line !== "");

const SGR = new RegExp(String.raw`\u001b\[([0-9;]*)m`, "g");
const SCROLL_REGION = new RegExp(String.raw`\u001b\[(\d+);(\d+)r`, "g");

/** The SGR in effect when a row is scrolled in or erased: the last one written before it. */
const backgroundBefore = (text: string, marker: RegExp): string[] =>
  [...text.matchAll(marker)].map(
    (match) => [...text.slice(0, match.index).matchAll(SGR)].at(-1)?.[0] ?? "",
  );

/** A shell that has printed two lines and left the cursor on the third row. */
function underPrompt(exitFooter: "keep" | "clear") {
  const inline = setup();
  inline.terminal.handle.placeFooter({ anchorCursor: true, clearOnExit: exitFooter === "clear" });
  inline.view.apply(textBytes("$ one\r\n$ two\r\n"));
  return inline;
}

/** `process.stdout` writing into `writes`, as a terminal, through the method it inherits. */
function recordStdout(writes: string[]): void {
  const owner = [Duplex.prototype, Writable.prototype].find(
    (prototype) =>
      Object.hasOwn(prototype, "write") && process.stdout instanceof prototype.constructor,
  );
  assert(owner !== undefined);
  vi.spyOn(owner, "write").mockImplementation(function record(chunk, ...rest: unknown[]) {
    writes.push(Buffer.from(chunk).toString());
    for (const done of rest) if (typeof done === "function") Reflect.apply(done, undefined, []);
    return true;
  });
  Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
}

describe("inline split-footer", () => {
  it("writeAbove appends at the region bottom and scrolls older rows into scrollback", async () => {
    const { terminal, view, flush, frame } = setup();
    await frame("f1", "f2", "f3");
    await terminal.handle.writeAbove(["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8"]);
    flush();
    expect(view.lines().slice(0, 7)).toEqual(["r2", "r3", "r4", "r5", "r6", "r7", "r8"]);
    expect(view.scrollback.at(-1)).toBe("r1");
    expect(view.lines().slice(7)).toEqual(["f1", "f2", "f3"]);
  });

  it("wraps writeAbove in one synchronized write", async () => {
    const { output, terminal } = setup();
    const before = output.writes.length;
    await terminal.handle.writeAbove(["a", "b"]);
    const written = output.writes.slice(before).map((bytes) => new TextDecoder().decode(bytes));
    expect(written).toHaveLength(1);
    expect(written[0]?.split("\u001b[?2026")).toHaveLength(3);
    expect(written[0]?.startsWith("\u001b[?2026h")).toBe(true);
    expect(written[0]?.endsWith("\u001b[?2026l")).toBe(true);
  });

  it("orders writeAbove with frames and captured stdout", async () => {
    const { output, terminal, view, flush } = setup();
    const first = terminal.sink.write(textBytes("f1\r\nf2\r\nf3"), 0);
    const above = terminal.handle.writeAbove(["one"]);
    const second = terminal.sink.write(textBytes("g1\r\ng2\r\ng3"), 0);
    output.write("plain\r\n");
    const aboveAgain = terminal.handle.writeAbove(["two"]);
    await Promise.all([first, above, second, aboveAgain]);
    flush();
    const order = output.writes.map((bytes) => new TextDecoder().decode(bytes));
    const index = (needle: string): number => order.findIndex((chunk) => chunk.includes(needle));
    expect(index("f1")).toBeLessThan(index("one"));
    expect(index("one")).toBeLessThan(index("g1"));
    expect(index("g1")).toBeLessThan(index("plain"));
    expect(index("plain")).toBeLessThan(index("two"));
    expect(view.lines().slice(7)).toEqual(["g1", "g2", "g3"]);
  });

  it("grows the footer by scrolling committed rows into scrollback, none overwritten", async () => {
    const { terminal, view, flush, frame } = setup();
    await terminal.handle.writeAbove(["r1", "r2", "r3", "r4", "r5", "r6", "r7"]);
    await frame("f1", "f2", "f3");
    expect(committed(view).slice(0, 7)).toEqual(["r1", "r2", "r3", "r4", "r5", "r6", "r7"]);

    await terminal.handle.setFooterHeight(5);
    flush();
    expect(terminal.handle.geometry.renderHeight).toBe(5);
    expect(terminal.handle.geometry.renderOffset).toBe(5);
    await frame("g1", "g2", "g3", "g4", "g5");
    expect(committed(view).slice(0, 7)).toEqual(["r1", "r2", "r3", "r4", "r5", "r6", "r7"]);
    expect(view.lines().slice(3, 5)).toEqual(["r6", "r7"]);
    expect(view.lines().slice(5)).toEqual(["g1", "g2", "g3", "g4", "g5"]);
  });

  it("shrinks the footer by clearing the freed rows", async () => {
    const { terminal, view, flush, frame } = setup(10, 5);
    await terminal.handle.writeAbove(["r1", "r2", "r3"]);
    await frame("f1", "f2", "f3", "f4", "f5");
    await terminal.handle.setFooterHeight(2);
    flush();
    expect(view.lines().slice(5, 8)).toEqual(["", "", ""]);
    await frame("g1", "g2");
    expect(view.lines().slice(8)).toEqual(["g1", "g2"]);
    expect(view.lines().slice(0, 5)).toContain("r3");
  });

  it("scrolls in and frees rows with the page's background, not the first cell's", async () => {
    const { output, terminal, flush, frame } = setup(10, 3);
    const canvas = "\u001b[48;2;19;19;22m";
    await terminal.sink.write(
      textBytes(`\u001b[2J\u001b[H${canvas}\u001b[0m\u001b[0;48;2;128;128;128mf1`),
      0,
    );
    flush();
    const chunks = async (action: () => Promise<void>): Promise<string[]> => {
      const before = output.writes.length;
      await action();
      return output.writes.slice(before).map((bytes) => new TextDecoder().decode(bytes));
    };
    const above = (await chunks(() => terminal.handle.writeAbove(["a", "b"]))).join("");
    expect(backgroundBefore(above, /\r\n/g)).toEqual([canvas, canvas]);
    const grown = (await chunks(() => terminal.handle.setFooterHeight(5))).join("");
    expect(backgroundBefore(grown, /\n/g)).toEqual([canvas, canvas]);
    await frame("g1", "g2", "g3", "g4", "g5");
    const shrunk = (await chunks(() => terminal.handle.setFooterHeight(2))).join("");
    expect(backgroundBefore(shrunk, new RegExp(String.raw`\u001b\[2K`, "g"))).toEqual([
      canvas,
      canvas,
      canvas,
    ]);
  });

  it.each([3, 9])(
    "prints text on the page's background unless it has one of its own, footer of %i",
    async (height) => {
      const { output, terminal, flush } = setup(10, height);
      const canvas = "\u001b[48;2;19;19;22m";
      await terminal.sink.write(textBytes(`\u001b[2J\u001b[H${canvas}\u001b[0mf1`), 0);
      flush();
      const before = output.writes.length;
      await terminal.handle.writeAbove([
        "\u001b[0;39;49mtext\u001b[0m",
        "\u001b[31mred\u001b[m tail",
        "\u001b[0;38;5;49mtext\u001b[0;48;5;0mown\u001b[0;48:2::0:0:0mown\u001b[0;42mown",
        "\u001b[01;34mdir\u001b[00m file\u001b[042mown\u001b[049mpage\u001b[00;048;02;0;49;0mown",
      ]);
      const written = output.writes.slice(before).map((bytes) => new TextDecoder().decode(bytes));
      const printed = written.join("");
      expect(printed).toContain(`\u001b[0;39;49m${canvas}text\u001b[0m`);
      expect(printed).toContain(`\u001b[31mred\u001b[m${canvas} tail`);
      expect(printed).toContain(
        `\u001b[0;38;5;49m${canvas}text\u001b[0;48;5;0mown\u001b[0;48:2::0:0:0mown\u001b[0;42mown`,
      );
      expect(printed).toContain(
        `\u001b[00m${canvas} file\u001b[042mown\u001b[049m${canvas}page\u001b[00;048;02;0;49;0mown`,
      );
    },
  );

  it("clamps the footer to the terminal rows", async () => {
    const { terminal, view, flush, frame } = setup(6, 2);
    await terminal.handle.writeAbove(["r1", "r2", "r3", "r4"]);
    await terminal.handle.setFooterHeight(50);
    flush();
    expect(terminal.handle.geometry.effectiveFooterHeight).toBe(6);
    expect(terminal.handle.geometry.renderOffset).toBe(0);
    await frame("a", "b", "c", "d", "e", "f");
    expect(view.lines()).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(committed(view).slice(0, 4)).toEqual(["r1", "r2", "r3", "r4"]);
  });

  it("clears the screen and scrollback inside synchronized output", async () => {
    const { output, terminal, view, flush, frame } = setup();
    await terminal.handle.writeAbove(Array.from({ length: 12 }, (_, index) => `r${index}`));
    await frame("f1", "f2", "f3");
    expect(view.scrollback.length).toBeGreaterThan(0);
    const before = output.writes.length;
    await terminal.handle.clearScrollback();
    flush();
    const written = new TextDecoder().decode(output.writes[before]);
    expect(written.startsWith("\u001b[?2026h")).toBe(true);
    expect(written).toContain("\u001b[2J\u001b[3J");
    expect(written.endsWith("\u001b[?2026l")).toBe(true);
    expect(view.scrollback).toEqual([]);
    expect(view.lines().every((line) => line === "")).toBe(true);
    await frame("g1", "g2", "g3");
    expect(view.lines().slice(7)).toEqual(["g1", "g2", "g3"]);
  });

  it("fills the rows a shorter footer freed before it scrolls, leaving no blank lines", async () => {
    const { terminal, view, flush, frame } = setup();
    const rows = Array.from({ length: 12 }, (_, index) => `r${index}`);
    await terminal.handle.writeAbove(rows.slice(0, 9));
    await terminal.handle.setFooterHeight(8);
    await terminal.handle.setFooterHeight(3);
    await frame("f1", "f2", "f3");
    await terminal.handle.writeAbove(rows.slice(9));
    flush();
    expect(committed(view)).toEqual([...rows, "f1", "f2", "f3"]);
    const all = [...view.scrollback, ...view.lines()];
    const first = all.indexOf("r0");
    expect(all.slice(first, first + rows.length)).toEqual(rows);
  });

  it.each([1, 9, 10])(
    "keeps every row when it writes beside a footer of %i rows",
    async (height) => {
      const { terminal, view, flush } = setup();
      await terminal.handle.writeAbove(["r1", "r2"]);
      await terminal.handle.setFooterHeight(height);
      await terminal.handle.writeAbove(["r3", "r4"]);
      await terminal.handle.setFooterHeight(3);
      await terminal.handle.writeAbove(["r5"]);
      flush();
      expect(committed(view)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    },
  );

  it.each([
    { anchor: "bottom", start: () => setup(), written: ["item"] },
    { anchor: "cursor", start: () => underPrompt("keep"), written: ["$ one", "$ two", "item"] },
  ])(
    "draws nothing below a footer at the $anchor that a taller frame reaches before its resize",
    async ({ start, written }) => {
      const { terminal, view, flush, frame } = start();
      const taller = Array.from({ length: 8 }, (_, row) => `\u001b[${row + 1};1Hg${row}`).join("");
      await frame("\u001b[2J\u001b[Hf1\u001b[2;1Hf2\u001b[3;1Hf3");
      await terminal.handle.writeAbove(["item"]);
      await frame(`\u001b[2J\u001b[H${taller}`);
      await terminal.handle.setFooterHeight(8);
      await frame(`\u001b[2J\u001b[H${taller}`);
      await terminal.handle.setFooterHeight(3);
      flush();
      expect(committed(view).filter((line) => !/^[fg]\d/.test(line))).toEqual(written);
    },
  );

  it("leaves the shell's lines alone when rows are laid out again after a loan", async () => {
    const { terminal, view, flush, frame } = setup();
    await terminal.handle.writeAbove(["r1", "r2"]);
    await frame("f1", "f2", "f3");
    const idle = vi.fn<() => void>();
    const loan = await lendStdioTerminal(terminal.handle, {
      suspend: idle,
      resume: idle,
      stop: idle,
      interrupt: () => false,
    });
    flush();
    view.apply(textBytes("\r\ndone\r\n"));
    loan.end();
    await terminal.handle.rewriteAbove(["r1", "r2"], ["n1", "n2"], 0);
    await frame("g1", "g2", "g3");
    expect(committed(view).filter((line) => !/^[fg]\d/.test(line))).toEqual(["r1", "r2", "done"]);
  });

  it("rejects footer changes outside split-footer mode", async () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "main-screen",
    });
    await expect(terminal.handle.setFooterHeight(4)).rejects.toThrow(TypeError);
    await expect(terminal.handle.writeAbove(["x"])).rejects.toThrow(TypeError);
  });

  it("leaves the footer in place and puts the cursor on the line after it at exit", async () => {
    const { output, terminal, view, flush, frame } = setup();
    await terminal.handle.writeAbove(["r1", "r2"]);
    await frame("f1", "f2", "f3");
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    flush();
    const exit = output.writes
      .map((bytes) => new TextDecoder().decode(bytes))
      .findLast((text) => text.includes("\u001b[10;1H"));
    expect(exit).toBe("\u001b[0m\u001b[?6l\u001b[r\u001b[10;1H\r\n");
    expect(view.lines().slice(6, 9)).toEqual(["f1", "f2", "f3"]);
    expect(view.row).toBe(9);
    expect(view.column).toBe(0);
    expect(view.origin).toBe(false);
    expect([view.top, view.bottom]).toEqual([0, 9]);
  });

  it("scrolls earlier output up before the first frame and sets no one-row region", async () => {
    const { output, terminal, frame } = setup();
    await terminal.handle.setFooterHeight(1);
    await frame("only");
    const written = output.writes.map((bytes) => new TextDecoder().decode(bytes)).join("");
    const regions = [...written.matchAll(SCROLL_REGION)];
    expect(regions.filter(([, top, bottom]) => top === bottom)).toEqual([]);
    expect(written).toContain("\u001b[10;1H\n");
  });

  it("starts a cursor footer under the prompt and keeps rows above it in order", async () => {
    const { terminal, view, flush, frame } = underPrompt("keep");
    await frame("\u001b[2J\u001b[Hf1\u001b[2;1Hf2\u001b[3;1Hf3");
    expect(view.lines().slice(0, 5)).toEqual(["$ one", "$ two", "f1", "f2", "f3"]);

    await terminal.handle.writeAbove(["r1", "r2"]);
    flush();
    expect(view.lines().slice(0, 7)).toEqual(["$ one", "$ two", "r1", "r2", "f1", "f2", "f3"]);

    await terminal.handle.writeAbove(["r3", "r4", "r5", "r6", "r7"]);
    flush();
    expect(committed(view)).toEqual([
      "$ one",
      "$ two",
      "r1",
      "r2",
      "r3",
      "r4",
      "r5",
      "r6",
      "r7",
      "f1",
      "f2",
      "f3",
    ]);
  });

  it("erases a cursor footer on exit when asked, and goes on where it stood", async () => {
    const { terminal, view, flush, frame } = underPrompt("clear");
    await frame("\u001b[2J\u001b[Hf1");
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    flush();
    expect(committed(view)).toEqual(["$ one", "$ two"]);
    expect([view.row, view.column]).toEqual([2, 0]);
  });

  it("erases a bottom footer on exit when asked", async () => {
    const { terminal, view, flush, frame } = setup();
    terminal.handle.placeFooter({ anchorCursor: false, clearOnExit: true });
    await terminal.handle.writeAbove(["r1"]);
    await frame("f1", "f2", "f3");
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    flush();
    expect(committed(view)).toEqual(["r1"]);
    expect(view.row).toBe(7);
  });

  it("rewrites rows still on screen without erasing the scrollback", async () => {
    const { output, terminal, view, flush, frame } = setup();
    await terminal.handle.writeAbove(Array.from({ length: 9 }, (_, index) => `r${index}`));
    await frame("f1", "f2", "f3");
    const before = output.writes.length;
    await terminal.handle.rewriteAbove(["r7", "r8"], ["new7", "new8"], 0);
    flush();
    const written = output.writes.slice(before).map((bytes) => new TextDecoder().decode(bytes));
    expect(written.join("")).not.toContain("\u001b[3J");
    expect(committed(view).slice(-4)).toEqual(["r5", "r6", "new7", "new8"]);
  });

  it("lays taller rows out again above a bottom footer without losing any", async () => {
    const { terminal, view, frame } = setup();
    await terminal.handle.writeAbove(["r1", "r2"]);
    await frame("f1", "f2", "f3");
    await terminal.handle.rewriteAbove(["r1", "r2"], ["n1", "n2", "n3", "n4"], 0);
    await frame("g1", "g2", "g3");
    expect(committed(view)).toEqual(["n1", "n2", "n3", "n4", "g1", "g2", "g3"]);
  });

  it("counts the rows a wrapped line takes above a cursor footer", async () => {
    const { terminal, view, flush, frame } = underPrompt("keep");
    await frame("\u001b[2J\u001b[Hf1\u001b[2;1Hf2\u001b[3;1Hf3");
    await terminal.handle.writeAbove(["x".repeat(45)]);
    flush();
    expect(view.lines().slice(2, 8)).toEqual([
      "x".repeat(20),
      "x".repeat(20),
      "xxxxx",
      "f1",
      "f2",
      "f3",
    ]);
  });

  it("takes rows again for a cursor footer after the terminal was lent", async () => {
    const { terminal, view, flush, frame } = underPrompt("keep");
    await frame("\u001b[2J\u001b[Hf1\u001b[2;1Hf2\u001b[3;1Hf3");
    const idle = vi.fn<() => void>();
    const hooks = { suspend: idle, resume: idle, stop: idle, interrupt: () => false };
    const loan = await lendStdioTerminal(terminal.handle, hooks);
    flush();
    view.apply(textBytes(`${"\r\n".repeat(12)}done\r\n`));
    loan.end();
    await frame("\u001b[2J\u001b[Hg1\u001b[2;1Hg2\u001b[3;1Hg3");
    expect(view.lines().slice(-4)).toEqual(["done", "g1", "g2", "g3"]);
  });

  it("erases nothing of the shell's when it closes before its first frame", () => {
    const { terminal, view, flush } = setup();
    view.apply(textBytes(Array.from({ length: 10 }, (_, line) => `s${line}`).join("\r\n")));
    terminal.handle.placeFooter({ anchorCursor: false, clearOnExit: true });
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    flush();
    // What is written next still follows the shell's last character.
    view.apply(textBytes("|"));
    expect(view.lines().at(-1)).toBe("s9|");
  });

  it.each([false, true])(
    "replays rows after a width change instead of rewriting them in place (cursor %s)",
    async (anchorCursor) => {
      const { output, terminal, view, flush, frame } = setup();
      terminal.handle.placeFooter({ anchorCursor, clearOnExit: false });
      const items = ["item 1", "item 2"];
      await frame("f1", "f2", "f3");
      await terminal.handle.writeAbove(items);
      output.columns = 16;
      output.emit("resize");
      await terminal.handle.read();
      await frame("f1", "f2", "f3");
      const before = output.writes.length;
      await terminal.handle.rewriteAbove(items, items, 0);
      flush();
      const written = output.writes.slice(before).map((bytes) => new TextDecoder().decode(bytes));
      // The terminal rewrapped the old footer, so only a cleared screen holds each row once.
      expect(written.join("")).toContain("\u001b[2J\u001b[3J");
      expect(committed(view).filter((line) => line.startsWith("item"))).toEqual(items);
    },
  );

  it("appends output logged on the process terminal above a cursor footer", async () => {
    const writes: string[] = [];
    recordStdout(writes);
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output: process.stdout,
      screenMode: "split-footer",
      footerHeight: 3,
      dimensions: { columns: 20, rows: 10 },
    });
    try {
      // The order of an app's start: the footer is placed, then the terminal opened.
      terminal.handle.placeFooter({ anchorCursor: true, clearOnExit: false });
      expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
      const opening = writes.length;
      await terminal.sink.write(textBytes("\u001b[2J\u001b[Hf1"), 0);
      process.stdout.write("logged\n");
      await terminal.handle.writeAbove(["after"]);
      const view = new ScrollingTerminal(20, 10);
      view.apply(textBytes(writes.slice(0, opening).join("")));
      view.apply(textBytes(`$ one\r\n${writes.slice(opening).join("")}`));
      expect(view.lines().slice(0, 4)).toEqual(["$ one", "logged", "after", "f1"]);
    } finally {
      expect(await terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
      vi.restoreAllMocks();
      // A test worker's standard output has no `isTTY` of its own.
      Reflect.deleteProperty(process.stdout, "isTTY");
    }
  });
});
