import { describe, expect, it } from "vitest";
import { hostElementOf } from "../../src/react/direct/html.ts";

const classes = (type: string, className: string): string[] =>
  String(hostElementOf(type, { className }).props.className).split(" ");

describe("nowrap on a flowing element", () => {
  it.each(["truncate", "whitespace-nowrap", "text-nowrap"])(
    "keeps a button on one line with %s",
    (nowrap) => {
      expect(classes("button", nowrap)).toContain("flex-nowrap");
    },
  );

  it("leaves other elements wrapping, and the author's wrap class last", () => {
    expect(classes("button", "no-truncate-here")).not.toContain("flex-nowrap");
    expect(classes("div", "truncate")).not.toContain("flex-nowrap");
    const both = classes("button", "truncate flex-wrap");
    expect(both.lastIndexOf("flex-wrap")).toBeGreaterThan(both.indexOf("flex-nowrap"));
  });
});
