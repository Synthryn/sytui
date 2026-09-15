import { describe, expect, it } from "vitest";
import { lowerSemanticTree, type UIElement } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";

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

  it("projects a region name from the normalized heading and keeps caller semantics", () => {
    const heading = AsciiHeading({ text: "Build\tstatus", columns: 80 });
    const overridden = AsciiHeading({
      columns: 80,
      semantics: { role: "region", name: "custom heading" },
      text: "Build status",
    });

    expect(heading.props.semantics).toMatchObject({ role: "region", name: "Build status" });
    expect(overridden.props.semantics).toMatchObject({
      role: "region",
      name: "custom heading",
    });
    const node = project(heading).nodes[0];
    expect(node?.semantics?.role).toBe("region");
    expect(node?.semantics?.name).toBe("Build status");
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

function project(element: UIElement): SceneSnapshot {
  const result = lowerSemanticTree(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
