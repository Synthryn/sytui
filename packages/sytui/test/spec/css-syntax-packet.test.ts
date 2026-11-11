import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  encodeCssStylesheetSyntax,
  parseJsonStrict,
  unwrapCssResult,
} from "../../src/spec/index.ts";

const parsed = parseJsonStrict(
  readFileSync(
    new URL("../../../../spec/sytui/stylesheet-syntax-vectors.json", import.meta.url),
    "utf8",
  ),
);
if (!parsed.ok || !Array.isArray(parsed.value)) throw new Error("invalid syntax vectors");
const vectors = parsed.value.map((value: unknown) => {
  if (
    value === null ||
    Array.isArray(value) ||
    typeof value !== "object" ||
    !("source" in value) ||
    !("hex" in value) ||
    typeof value.source !== "string" ||
    typeof value.hex !== "string"
  )
    throw new Error("invalid syntax vector");
  return { source: value.source, hex: value.hex };
});

describe("stylesheet syntax transport", () => {
  it.each(vectors)("matches independently specified bytes for $source", ({ source, hex }) => {
    const result = encodeCssStylesheetSyntax(source);
    expect(Buffer.from(unwrapCssResult(result)).toString("hex")).toBe(hex);
  });

  it("preserves unrounded numeric representation and Unicode source bytes", () => {
    const source = ".café { --n: 9007199254740993; color: red !important; }";
    const result = encodeCssStylesheetSyntax(source);
    const bytes = Buffer.from(unwrapCssResult(result));
    expect(bytes.readUInt32LE(40)).toBe(Buffer.byteLength(source));
    expect(bytes.subarray(44, 44 + Buffer.byteLength(source)).toString()).toBe(source);
    // The representation occurs once in source and once in the numeric token payload.
    expect(bytes.toString().split("9007199254740993")).toHaveLength(3);
    expect(bytes.includes(Buffer.from("9007199254740992"))).toBe(false);
  });

  it.each([
    ["a{" + "x".repeat(65_536), "SYTUI_STYLE_SOURCE_TOO_LONG"],
    ["a { color: 'unfinished; }", "SYTUI_STYLE_SOURCE_INCOMPLETE_STRING"],
    ["@import 'remote';", "SYTUI_STYLE_UNSUPPORTED_SYNTAX"],
  ])("refuses invalid or unsupported source %s", (source, code) => {
    expect(encodeCssStylesheetSyntax(source)).toMatchObject({ ok: false, error: { code } });
  });
});
