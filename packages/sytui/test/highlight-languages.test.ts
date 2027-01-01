import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CODE_LANGUAGES } from "../src/index.ts";
import { loadNativeMarkup } from "../src/host/native-markup-loader.ts";

const guide = readFileSync(new URL("../../../docs/guides/markdown.md", import.meta.url), "utf8");
const table = guide.split("### Highlighted languages")[1]?.split("\n## ")[0] ?? "";
const names = table
  .split("\n")
  .filter((line) => line.startsWith("|"))
  .flatMap((line) => Array.from((line.split("|")[2] ?? "").matchAll(/`([^`]+)`/g), ([, n]) => n));

describe("the highlighted languages the guide lists", () => {
  const markup = loadNativeMarkup();

  it.each(names)("highlights %s", (language = "") => {
    const request = { language, code: "x", firstLine: 0, lineLimit: 1, parseBudget: 10 };
    expect(markup?.highlight(request).language).not.toBe("");
  });

  it("are the exported ones", () => {
    expect(names.length).toBeGreaterThan(50);
    expect(CODE_LANGUAGES).toEqual(names);
  });
});
