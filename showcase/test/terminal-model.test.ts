import { describe, expect, it } from "vitest";
import { createTerminalModel, type TerminalModelCellObservation } from "./terminal-model.mjs";

const ESC = "\u001b";

/** The observation of every character written by `output`. */
function writes(output: string): readonly TerminalModelCellObservation[] {
  const seen: TerminalModelCellObservation[] = [];
  createTerminalModel(20, 2, { onCell: (cell) => seen.push(cell) }).replay(output);
  return seen.filter((cell) => cell.kind === "write");
}

describe("terminal model SGR", () => {
  it("sets and clears strike-through", () => {
    const [on, off] = writes(`${ESC}[9ma${ESC}[29mb`);
    expect(on?.style.attributes).toEqual(["strikethrough"]);
    expect(off?.style.attributes).toEqual([]);
  });

  it("clears strike-through and the underline colour with a reset", () => {
    const [, after] = writes(`${ESC}[9;58;5;1ma${ESC}[0mb`);
    expect(after?.style.attributes).toEqual([]);
    expect(after?.style.underlineColor).toBe("default");
  });

  it("reads 24-bit and indexed colours of the foreground, background and underline", () => {
    const [cell] = writes(`${ESC}[38;2;18;52;86;48;2;1;2;3;58;2;255;0;16ma`);
    expect(cell?.style).toMatchObject({
      foreground: "truecolor:123456",
      background: "truecolor:010203",
      underlineColor: "truecolor:ff0010",
    });
    const [indexed] = writes(`${ESC}[38;5;1;58;5;200ma${ESC}[59m`);
    expect(indexed?.style).toMatchObject({ foreground: "red", underlineColor: "ansi256:200" });
  });

  it("reads a styled underline as an underline and 4:0 as its end", () => {
    const [curly, off] = writes(`${ESC}[4:3ma${ESC}[4:0mb`);
    expect(curly?.style.attributes).toEqual(["underline"]);
    expect(off?.style.attributes).toEqual([]);
    expect(() => writes(`${ESC}[4:9m`)).toThrow("malformed terminal model SGR parameter");
  });

  it("drops the underline colour with SGR 59", () => {
    const [, after] = writes(`${ESC}[58;5;1ma${ESC}[39;49;59mb`);
    expect(after?.style.underlineColor).toBe("default");
  });

  it("refuses a truncated 24-bit colour", () => {
    expect(() => writes(`${ESC}[38;2;1;2m`)).toThrow("malformed terminal model SGR truecolor");
  });

  it("keeps the style when the modified-key mode changes", () => {
    const [on, off] = writes(`${ESC}[1m${ESC}[>4;1ma${ESC}[>4mb`);
    expect(on?.style.attributes).toEqual(["bold"]);
    expect(off?.style.attributes).toEqual(["bold"]);
  });

  it("refuses any other prefixed SGR", () => {
    expect(() => writes(`${ESC}[>1m`)).toThrow("malformed terminal model SGR parameter");
  });
});

describe("terminal model erasing", () => {
  it("erases characters from the cursor without moving it or leaving the line", () => {
    const model = createTerminalModel(6, 2);
    model.replay(`abcdef${ESC}[2;1Hghijkl${ESC}[1;2H${ESC}[3X`);
    expect(model.snapshot()).toEqual(["a   ef", "ghijkl"]);
    model.replay(`Z${ESC}[99X`);
    expect(model.snapshot()).toEqual(["aZ    ", "ghijkl"]);
  });
});

describe("terminal model line movement", () => {
  const painted = `${ESC}[1;1Haa${ESC}[2;1Hbb${ESC}[3;1Hcc${ESC}[4;1Hdd`;
  const moved = (commands: string): readonly string[] => {
    const model = createTerminalModel(2, 4);
    model.replay(painted + commands);
    return model.snapshot();
  };

  it("deletes and inserts lines inside the scroll region only", () => {
    expect(moved(`${ESC}[2;3r${ESC}[2;1H${ESC}[1M${ESC}[r`)).toEqual(["aa", "cc", "  ", "dd"]);
    expect(moved(`${ESC}[2;3r${ESC}[2;1H${ESC}[1L${ESC}[r`)).toEqual(["aa", "  ", "bb", "dd"]);
    expect(moved(`${ESC}[1;1H${ESC}[2M`)).toEqual(["cc", "dd", "  ", "  "]);
  });

  it("observes a moved cell with the style it was painted with", () => {
    const at = new Map<string, TerminalModelCellObservation>();
    const model = createTerminalModel(2, 4, {
      onCell: (cell) => at.set(`${cell.row}:${cell.column}`, cell),
    });
    model.replay(`${ESC}[2;1H${ESC}[1mb${ESC}[0m${ESC}[1;1H${ESC}[1M`);
    expect(at.get("0:0")).toMatchObject({ character: "b", style: { attributes: ["bold"] } });
    expect(at.get("1:0")).toMatchObject({ character: " ", style: { attributes: [] } });
  });

  it("restores the saved cursor", () => {
    const model = createTerminalModel(4, 2);
    model.replay(`${ESC}[2;2H${ESC}7${ESC}[1;1Ha${ESC}8b`);
    expect(model.snapshot()).toEqual(["a   ", " b  "]);
  });
});
