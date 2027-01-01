import { describe, expect, it } from "vitest";
import { startCleaner, textCleaner, WITHHELD } from "../../src/console/elements-text.ts";

const SHOWN = 8192;
const filled = (length: number): string => "word ".repeat(Math.ceil(length / 5)).slice(0, length);

describe("a text longer than an answer shows", () => {
  it("is read only as far as it takes to shorten it", () => {
    const shown = startCleaner([])(`${filled(200_000)} password: hunter2`);
    expect(shown).toBe(`${filled(SHOWN)}…`);
  });

  it.each([-4, -12, 0])("shows no part of a masked value %i letters from its cut", (from) => {
    const secret = "correct horse";
    const text = `${filled(SHOWN + from)}${secret} ${filled(50_000)}`;
    const shown = startCleaner([secret])(text);
    expect(shown.startsWith(filled(SHOWN - 20))).toBe(true);
    expect(shown.slice(SHOWN - 20)).not.toMatch(/co|horse/u);
  });

  it("shows no part of a masked value that is longer than it", () => {
    const secret = Array.from({ length: 6000 }, (_value, index) => `s${index}`).join(" ");
    const shown = startCleaner([secret])(`${filled(1000)}${secret}${filled(100_000)}`);
    expect(shown).not.toMatch(/s\d/u);
  });

  it("shows no part of a masked value behind control codes that are taken out", () => {
    const secret = "correct horse";
    const codes = "\u001b[0m".repeat(4095);
    const shown = startCleaner([secret])(`${codes}${secret} ${filled(50_000)}`);
    expect(shown).not.toMatch(/co|horse/u);
  });

  it.each([
    ["token", `eyJhbGciOi.${"a".repeat(30_000)}.sig`],
    ["address", `https://user:${"p".repeat(30_000)}@example.com`],
  ])("ends before a %s whose own end was not read", (_what, secret) => {
    const shown = startCleaner([])(`${filled(1000)}${secret}`);
    expect(shown).toBe(`${filled(1000)}…`);
  });

  it("is withheld for a secret anywhere in it where all of it is asked for", () => {
    expect(textCleaner([])(`${filled(200_000)} password: hunter2`)).toBe(WITHHELD);
    expect(textCleaner([])(filled(200_000))).toBe(`${filled(SHOWN)}…`);
  });
});
