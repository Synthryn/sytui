import { describe, expect, it } from "vitest";
import { highlightLine } from "../src/highlight.ts";

const tagged = (line: string): string[] =>
  highlightLine(line)
    .filter(({ kind }) => kind === "tag")
    .map(({ text }) => text.trim());

describe("highlighting", () => {
  it("colours component names in tags, imports and declarations", () => {
    expect(tagged("<Button>ok</Button>")).toEqual(["Button", "Button"]);
    expect(tagged('import { Button } from "x";')).toEqual(["Button"]);
    expect(tagged("function App() {")).toEqual(["App"]);
  });

  it("leaves a capitalised word in running text plain", () => {
    expect(tagged("        Save")).toEqual([]);
  });
});
