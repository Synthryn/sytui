import { describe, expect, it } from "vitest";

import { styleEvidenceOf } from "../src/react/direct/style-evidence.js";

const forms = (props: Record<string, unknown>, value?: string): string[] =>
  (styleEvidenceOf(props, value)?.aria ?? [])
    .filter(({ key }) => key.startsWith("html-"))
    .map(({ key, value: entry }) => `${key}=${entry}`);

describe("HTML form pseudo-class evidence", () => {
  it("publishes required, optional, read-only and placeholder-shown for inputs", () => {
    expect(forms({ required: true }, "a")).toEqual(["html-required=true"]);
    expect(forms({}, "a")).toEqual(["html-required=false"]);
    expect(forms({ readOnly: true, placeholder: "Name" }, "")).toEqual([
      "html-required=false",
      "html-readonly=true",
      "html-placeholder-shown=true",
    ]);
    expect(forms({ placeholder: "Name" }, "a")).toEqual(["html-required=false"]);
  });

  it("leaves other elements and aria-required alone", () => {
    expect(forms({ className: "flex" })).toEqual([]);
    expect(forms({ "aria-required": false }, "")).toEqual([]);
  });
});
