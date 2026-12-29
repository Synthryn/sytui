import { describe, expect, it } from "vitest";
import { createClassCheck } from "../src/lint/verdicts.ts";

// Needs an addon built with the session-free class check.
describe("lint class verdicts", () => {
  it("refuses a declaration the engine drops, whatever variant guards it", async () => {
    const check = await createClassCheck({});
    const found = check(["rotate-45", "hover:rotate-45", "list-disc", "flex", "translate-x-1"]);
    expect([...found].map(([token, verdict]) => [token, verdict.kind])).toEqual([
      ["rotate-45", "refused"],
      ["hover:rotate-45", "refused"],
      ["list-disc", "refused"],
    ]);
  });

  it("separates what is accepted and changes nothing", async () => {
    const check = await createClassCheck({});
    expect(check(["leading-6"]).get("leading-6")?.kind).toBe("inert");
  });
});
