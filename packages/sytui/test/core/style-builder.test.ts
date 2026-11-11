import { describe, expect, it } from "vitest";

import catalog from "../../../../spec/sytui/styleir-layout-catalog.json" with { type: "json" };

import {
  createInlineStyleBuilder,
  defineInlineStyle,
  INLINE_STYLE_CATALOG,
  MAX_INLINE_STYLE_SOURCE_BYTES,
  MAX_INLINE_STYLE_TOKEN_BYTES,
  type InlineStyle,
  type InlineStylePropertyMetadata,
  type InlineStyleValueKind,
} from "../../src/core/style-builder.ts";

const validTypedStyle = {
  width: { kind: "cells", value: 4 },
  opacity: 0.5,
} satisfies InlineStyle;
// @ts-expect-error Context-only properties are not authorable.
const invalidTypedStyle: InlineStyle = { hover: true };
// @ts-expect-error Rich values have no scalar utility-source encoding.
const richTypedStyle: InlineStyle = { "background-gradient": { kind: "gradient", value: null } };
// @ts-expect-error Unsupported terminal decorations are not in the canonical vocabulary.
const invalidDecoration: InlineStyle = { "text-decoration": "line-through" };
void validTypedStyle;
void invalidTypedStyle;
void richTypedStyle;
void invalidDecoration;
function checkInvalidBuilderValue(): void {
  // @ts-expect-error Enum values come from the canonical registry.
  createInlineStyleBuilder().set("direction", "diagonal");
}
void checkInvalidBuilderValue;

const EXPECTED_REGISTRY_CATALOG = catalog.entries
  .filter(
    (entry) =>
      ownValue(entry, "access") === "authorable" &&
      ownValue(entry, "support") === "accepted" &&
      ownValue(entry, "valueKind") !== "gradient" &&
      ownValue(entry, "valueKind") !== "shadow",
  )
  .map((entry) => registryMetadata(entry))
  .toSorted((left, right) => compareNames(left.name, right.name));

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

  it("keeps builder updates ordered for the Rust inline cascade", () => {
    const builder = createInlineStyleBuilder({ width: { kind: "cells", value: 4 } });
    builder.set("width", { kind: "cells", value: 12 }).set("opacity", 0.5);

    expect(builder.build()).toBe("[opacity:0.5] [width:4c] [width:12c]");
  });

  it("revalidates mutable initial lengths on each build", () => {
    const width = { kind: "cells", value: 4 } satisfies { kind: "cells"; value: number };
    const builder = createInlineStyleBuilder({ width });

    width.value = 5;
    expect(builder.build()).toBe("[width:5c]");

    width.value = Number.NaN;
    expect(() => builder.build()).toThrow("SYTUI_BOUNDARY_UNSAFE_NUMBER");
    expect(() => builder.build()).toThrow("SYTUI_BOUNDARY_UNSAFE_NUMBER");

    width.value = -1;
    expect(() => builder.build()).toThrow("SYTUI_BOUNDARY_UNSAFE_NUMBER");
  });

  it("revalidates mutable set lengths without changing valid live-value behavior", () => {
    const width = { kind: "cells", value: 2 } satisfies { kind: "cells"; value: number };
    const builder = createInlineStyleBuilder().set("width", width);

    width.value = 3;
    expect(builder.build()).toBe("[width:3c]");

    width.value = Number.POSITIVE_INFINITY;
    expect(() => builder.build()).toThrow("SYTUI_BOUNDARY_UNSAFE_NUMBER");
  });

  it("rejects mutable lengths changed to invalid units or rational values", () => {
    const left = { kind: "cells", value: 2 } satisfies { kind: "cells"; value: number };
    const builder = createInlineStyleBuilder({ left });

    Object.defineProperties(left, {
      kind: { value: "fraction" },
      weight: { value: 1 },
    });
    expect(() => builder.build()).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");

    const invalidUnit = { kind: "cells", value: 2 } satisfies {
      kind: "cells";
      value: number;
    };
    const invalidUnitBuilder = createInlineStyleBuilder({ width: invalidUnit });
    Reflect.set(invalidUnit, "kind", "pixels");
    expect(() => invalidUnitBuilder.build()).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");

    const fraction = { kind: "fraction", weight: 1 } satisfies {
      kind: "fraction";
      weight: number;
    };
    const fractionalWidth = createInlineStyleBuilder({ width: fraction });
    fraction.weight = 0;
    expect(() => fractionalWidth.build()).toThrow("SYTUI_BOUNDARY_UNSAFE_NUMBER");
  });

  it("serializes one own-data snapshot of mutable proxy lengths", () => {
    const { length, readCount, resetReads } = changingLengthProxy();
    const builder = createInlineStyleBuilder({ width: length });
    resetReads();

    expect(builder.build()).toBe("[width:2c]");
    expect(readCount()).toBe(0);
  });

  it("rejects accessor-backed lengths without running getters", () => {
    let valueReads = 0;
    const length = {
      kind: "cells" as const,
      get value() {
        valueReads += 1;
        return 2;
      },
    };

    expect(() => createInlineStyleBuilder({ width: length })).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
    expect(() => createInlineStyleBuilder().set("width", length)).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
    expect(valueReads).toBe(0);
  });

  it("keeps mutable percent and fraction values within canonical bounds", () => {
    const width = { kind: "percent", basisPoints: 2_500 } satisfies {
      kind: "percent";
      basisPoints: number;
    };
    const height = { kind: "fraction", weight: 1 } satisfies {
      kind: "fraction";
      weight: number;
    };
    const margin = { kind: "auto" } as const;
    const builder = createInlineStyleBuilder({ width, height, margin });

    width.basisPoints = 5_000;
    height.weight = 2;
    expect(builder.build()).toBe("[height:2fr] [margin:auto] [width:50%]");

    width.basisPoints = -1;
    expect(() => builder.build()).toThrow("SYTUI_BOUNDARY_UNSAFE_NUMBER");
    width.basisPoints = 100_001;
    expect(() => builder.build()).toThrow("SYTUI_BOUNDARY_UNSAFE_NUMBER");
    width.basisPoints = 5_000;
    height.weight = 1_000_001;
    expect(() => builder.build()).toThrow("SYTUI_BOUNDARY_UNSAFE_NUMBER");
  });

  it("escapes arbitrary text before it reaches the Rust scanner", () => {
    expect(defineInlineStyle({ "grid-template-columns": "minmax(1c, 2c) 1fr" })).toBe(
      "[grid-template-columns:minmax\\(1c,\\ 2c\\)\\ 1fr]",
    );
  });

  it("rejects unsupported properties and malformed values at runtime", () => {
    for (const [property, value] of [
      ["background-gradient", { kind: "gradient", value: null }],
      ["box-shadow", { kind: "shadow", value: null }],
      ["display", "grid"],
    ] as const) {
      const unsupported: InlineStyle = {};
      Object.defineProperty(unsupported, property, { value, enumerable: true });
      expect(() => defineInlineStyle(unsupported)).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
    }
    const decoration: InlineStyle = { "text-decoration": "underline" };
    expect(defineInlineStyle(decoration)).toBe("[text-decoration:underline]");
    Object.defineProperty(decoration, "text-decoration", {
      value: "line-through",
      enumerable: true,
    });
    expect(() => defineInlineStyle(decoration)).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");

    const malformed: InlineStyle = {};
    Object.defineProperty(malformed, "opacity", { value: 2, enumerable: true });
    expect(() => defineInlineStyle(malformed)).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
  });

  it("enforces the Rust tokenizer token and source byte bounds", () => {
    const value = "a".repeat(MAX_INLINE_STYLE_TOKEN_BYTES - "[color:]".length);
    expect(defineInlineStyle({ color: value })).toBe(`[color:${value}]`);

    const oversizedToken = "a".repeat(MAX_INLINE_STYLE_TOKEN_BYTES - "[color:]".length + 1);
    expect(() => defineInlineStyle({ color: oversizedToken })).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );

    const sourceAtLimit = createInlineStyleBuilder();
    for (let index = 0; index < 1_169; index += 1) {
      sourceAtLimit.set("color", "token");
    }
    sourceAtLimit.set("color", "aaaaaaaaaa");
    expect(sourceAtLimit.build()).toHaveLength(MAX_INLINE_STYLE_SOURCE_BYTES);

    sourceAtLimit.set("color", "aaaaaaaaaaa");
    expect(() => sourceAtLimit.build()).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
  });

  it("serializes and validates the gradient, per-corner radius and inset-shadow properties", () => {
    const source = defineInlineStyle({
      "background-gradient-direction": "to bottom right",
      "background-gradient-shape": "radial",
      "gradient-from-color": "surface",
      "border-top-left-radius": 2,
      "box-shadow-inset": true,
    });
    expect(source).toContain("[border-top-left-radius:2]");
    expect(source).toContain("[box-shadow-inset:true]");
    expect(source).toContain("[gradient-from-color:surface]");
    expect(source).toContain("[background-gradient-direction:to\\ bottom\\ right]");
    expect(source).toContain("[background-gradient-shape:radial]");
    expect(() => defineInlineStyle({ "background-gradient-direction": "sideways" })).toThrow(
      "SYTUI_BOUNDARY",
    );
    expect(() => defineInlineStyle({ "background-gradient-shape": "conic" })).toThrow(
      "SYTUI_BOUNDARY",
    );
    expect(() => defineInlineStyle({ "border-bottom-left-radius": 40_000 })).toThrow(
      "SYTUI_BOUNDARY",
    );
  });

  it("keeps the builder catalog synchronized with the canonical registry", () => {
    const actual = INLINE_STYLE_CATALOG.toSorted((left, right) =>
      compareNames(left.name, right.name),
    );
    expect(actual).toEqual(EXPECTED_REGISTRY_CATALOG);
  });
});

function registryMetadata(entry: object): InlineStylePropertyMetadata {
  const name = stringValue(ownValue(entry, "name"));
  const valueKind = valueKindValue(ownValue(entry, "valueKind"));
  const schema = recordValue(ownValue(entry, "schema"));
  if (valueKind === "length") {
    return {
      name,
      valueKind,
      bounds: [
        numberValue(ownValue(schema, "maxFixed")),
        numberValue(ownValue(schema, "maxPercent")),
        numberValue(ownValue(schema, "maxFlexWeight")),
      ],
    };
  }
  if (valueKind === "integer") {
    return {
      name,
      valueKind,
      bounds: [numberValue(ownValue(schema, "min")), numberValue(ownValue(schema, "max"))],
    };
  }
  if (valueKind === "fixed-point") {
    return {
      name,
      valueKind,
      bounds: [
        numberValue(ownValue(schema, "scale")),
        numberValue(ownValue(schema, "minRaw")),
        numberValue(ownValue(schema, "maxRaw")),
      ],
    };
  }
  if (valueKind === "text") {
    return {
      name,
      valueKind,
      maxBytes: numberValue(ownValue(schema, "maxBytes")),
    };
  }
  if (valueKind === "enum") {
    return {
      name,
      valueKind,
      enumValues: stringArray(ownValue(schema, "values")),
    };
  }
  return { name, valueKind };
}

function ownValue(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function recordValue(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("catalog schema must be an object");
  }
  return Object.fromEntries(Object.entries(value));
}

function stringValue(value: unknown): string {
  if (typeof value !== "string") throw new Error("catalog value must be a string");
  return value;
}

function numberValue(value: unknown): number {
  if (typeof value !== "number") throw new Error("catalog value must be a number");
  return value;
}

function valueKindValue(value: unknown): InlineStyleValueKind {
  const kind = stringValue(value);
  if (
    kind === "boolean" ||
    kind === "color" ||
    kind === "fixed-point" ||
    kind === "length" ||
    kind === "integer" ||
    kind === "semantic-color" ||
    kind === "text" ||
    kind === "enum"
  ) {
    return kind;
  }
  throw new Error("catalog value has an unsupported kind");
}

function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error("catalog value must be a string array");
  }
  return value;
}

function compareNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function changingLengthProxy(): {
  length: { readonly kind: "cells"; readonly value: number };
  readCount: () => number;
  resetReads: () => void;
} {
  let reads = 0;
  const length = new Proxy(
    { kind: "cells" as const, value: 2 },
    {
      get(target, property, receiver): unknown {
        if (property === "value") return ++reads === 1 ? 2 : Number.NaN;
        return property === "kind"
          ? target.kind
          : (Reflect.get(target, property, receiver) as unknown);
      },
    },
  );
  return {
    length,
    readCount: () => reads,
    resetReads: () => {
      reads = 0;
    },
  };
}
