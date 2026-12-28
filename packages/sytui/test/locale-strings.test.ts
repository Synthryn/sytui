import { describe, expect, it } from "vitest";
import { defineLocale, defineStrings } from "../src/components/shared/strings.ts";

describe("app supplied component words", () => {
  const word = defineStrings("searchField", { en: { clear: "Clear search" } });

  it("uses a region's words, then the language's, then English", () => {
    defineLocale("fr", { searchField: { clear: "Effacer" } });
    defineLocale("fr-CH", { searchField: { clear: "Vider" } });
    expect(["fr-CH", "fr-CA", "pl-PL"].map((locale) => word(locale, "clear"))).toEqual([
      "Vider",
      "Effacer",
      "Clear search",
    ]);
  });
});
