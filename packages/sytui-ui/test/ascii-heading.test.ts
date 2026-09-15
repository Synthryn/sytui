import { describe, expect, it } from "vitest";

import {
  AsciiHeading,
  DEFAULT_ASCII_HEADING_FONT,
  MAX_ASCII_HEADING_TEXT_LENGTH,
} from "../src/ascii-heading.ts";

describe("AsciiHeading", () => {
  it("renders deterministic cell-safe standard art", () => {
    const first = AsciiHeading({ text: "A!", columns: 80 });
    const second = AsciiHeading({ text: "A!", columns: 80 });

    expect(DEFAULT_ASCII_HEADING_FONT).toBe("standard");
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      kind: "text",
      props: {
        text: " ###    #\n#   #   #\n#####   #\n#   #\n#   #   #",
      },
    });
  });

  it("uses ordinary text at the narrow and monochrome boundaries", () => {
    const narrow = AsciiHeading({ text: "SyTUI", columns: 20 });
    const monochrome = AsciiHeading({ text: "SyTUI", columns: 80, noColor: true });

    expect(narrow).toMatchObject({ kind: "text", props: { text: "SyTUI" } });
    expect(monochrome).toMatchObject({ kind: "text", props: { text: "SyTUI" } });
  });

  it("bounds text, preserves authored styling, and falls back for unsupported glyphs", () => {
    const source = `${"A".repeat(MAX_ASCII_HEADING_TEXT_LENGTH - 2)}\n\u{1F680}`;
    const heading = AsciiHeading({
      className: "fg-accent",
      columns: 80,
      label: "Launch",
      style: { paint: { emphasis: ["bold"] } },
      text: source,
    });

    expect(heading).toMatchObject({
      kind: "text",
      props: {
        className: "fg-accent",
        label: "Launch",
        style: { paint: { emphasis: ["bold"] } },
        text: `${"A".repeat(MAX_ASCII_HEADING_TEXT_LENGTH - 2)} `,
      },
    });
  });
});
