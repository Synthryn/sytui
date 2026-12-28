import { describe, expect, it } from "vitest";
import { defineLocale, defineStrings } from "../src/components/shared/strings.ts";
import { CODE_BLOCK_DEFAULTS } from "../src/components/code-block/code-block-defaults.ts";
import { COMMAND_PALETTE_DEFAULTS } from "../src/components/command-palette/command-palette-defaults.ts";
import { DIFF_VIEW_DEFAULTS } from "../src/components/diff-view/diff-view-defaults.ts";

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

describe("the words of default labels", () => {
  it("follow the locale and take the app's replacements", () => {
    defineLocale("nl", { codeBlock: { moreLines: "… nog {count} regels" } });
    expect(CODE_BLOCK_DEFAULTS.moreLabel(3, "nl-BE")).toBe("… nog 3 regels");
    expect(DIFF_VIEW_DEFAULTS.collapsedLabel(4, "de-CH")).toBe("... 4 unveränderte Zeilen");
    expect(COMMAND_PALETTE_DEFAULTS.failedLabel("$& files", "de")).toBe(
      "$& files konnte nicht geladen werden",
    );
    expect(CODE_BLOCK_DEFAULTS.copyLabel("idle")).toBe("Copy");
  });
});
