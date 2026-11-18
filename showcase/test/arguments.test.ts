import { describe, expect, it } from "vitest";
import { parseArguments } from "../src/arguments.ts";

const SLUGS = ["button", "date-picker", "theme"];

const errorOf = (argv: readonly string[]): string => {
  const result = parseArguments(argv, SLUGS);
  return "error" in result ? result.error : "";
};

describe("showcase command line", () => {
  it("opens with the defaults when nothing is asked", () => {
    expect(parseArguments([], SLUGS)).toEqual({});
  });

  it("opens a page named with or without capitals and hyphens, with a theme and a route", () => {
    expect(parseArguments(["Button", "--light", "--cell"], SLUGS)).toEqual({
      initialSlug: "button",
      initialMode: "light",
      renderer: "cell",
    });
    expect(parseArguments(["--dark", "DatePicker", "--kitty"], SLUGS)).toEqual({
      initialSlug: "date-picker",
      initialMode: "dark",
      renderer: "kitty",
    });
  });

  it("opens with a named theme and refuses an unknown one", () => {
    expect(parseArguments(["--theme=nord"], SLUGS)).toEqual({ initialMode: "nord" });
    expect(errorOf(["--theme=neon"])).toContain("unknown theme neon");
  });

  it("refuses a page that does not exist, a second page and an unknown option", () => {
    expect(errorOf(["buton"])).toContain("no page named buton");
    expect(errorOf(["button", "theme"])).toContain("only one page");
    expect(errorOf(["--loud"])).toContain("unknown option --loud");
  });
});
