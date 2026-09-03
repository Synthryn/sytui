import { describe, expect, it } from "vitest";

import {
  createInlineStyleBuilder,
  defineInlineStyle,
  type InlineStyle,
} from "../src/style-builder.ts";

const validTypedStyle = {
  width: { kind: "cells", value: 4 },
  opacity: 0.5,
  display: "flex",
} satisfies InlineStyle;
// @ts-expect-error Context-only and unsupported catalog properties are not authorable.
const invalidTypedStyle: InlineStyle = { hover: true, "background-gradient": "none" };
void validTypedStyle;
void invalidTypedStyle;
function checkInvalidBuilderValue(): void {
  // @ts-expect-error Enum values come from the canonical registry.
  createInlineStyleBuilder().set("direction", "diagonal");
}
void checkInvalidBuilderValue;

describe("typed inline style builder", () => {
  it("serializes registry values as deterministic Rust utility declarations", () => {
    const style: InlineStyle = {
      direction: "row",
      width: { kind: "cells", value: 20 },
      gap: { kind: "cells", value: 2 },
      color: "text",
      "background-color": "surface",
    };

    expect(defineInlineStyle(style)).toBe(
      "[background-color:surface] [color:text] [direction:row] [gap:2c] [width:20c]",
    );
  });

  it("keeps builder updates bounded and replaces duplicate declarations", () => {
    const builder = createInlineStyleBuilder({ width: { kind: "cells", value: 4 } });
    builder.set("width", { kind: "cells", value: 12 }).set("opacity", 0.5);

    expect(builder.build()).toBe("[opacity:0.5] [width:12c]");
  });

  it("escapes arbitrary text before it reaches the Rust scanner", () => {
    expect(defineInlineStyle({ "grid-template-columns": "minmax(1c, 2c) 1fr" })).toBe(
      "[grid-template-columns:minmax\\(1c,\\ 2c\\)\\ 1fr]",
    );
  });

  it("rejects unsupported properties and malformed values at runtime", () => {
    const unsupported: InlineStyle = {};
    Object.defineProperty(unsupported, "background-gradient", { value: "none", enumerable: true });
    expect(() => defineInlineStyle(unsupported)).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");

    const malformed: InlineStyle = {};
    Object.defineProperty(malformed, "opacity", { value: 2, enumerable: true });
    expect(() => defineInlineStyle(malformed)).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
  });
});
