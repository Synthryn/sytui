import { describe, expect, it } from "vitest";

import {
  compileUIStyle,
  compileUIStyleCompilation,
  type UIPropValue,
  type UILayoutStyle,
} from "../src/types.ts";
import { createStyleCompiler } from "@sytui/core";
import {
  HostIdentityReconciler,
  createElement,
  lowerSemanticTreeWithMetadata,
  type UIStyle,
} from "../src/index.ts";
import { hostStylesFor } from "../src/host-values.ts";
import type { SlicePropertyValue } from "../src/mutation-slice.ts";

interface LayoutAdmissionCase {
  readonly name: string;
  readonly layout: UILayoutStyle;
  readonly property: string;
  readonly expected: unknown;
  readonly host: SlicePropertyValue;
}

const text = (value: string): SlicePropertyValue => ({ kind: "text", value });
const integer = (value: number): SlicePropertyValue => ({ kind: "integer", value: BigInt(value) });

const LAYOUT_ADMISSION_CASES: readonly LayoutAdmissionCase[] = [
  {
    name: "direction column",
    layout: { direction: "column" },
    property: "direction",
    expected: "column",
    host: text("column"),
  },
  {
    name: "direction row",
    layout: { direction: "row" },
    property: "direction",
    expected: "row",
    host: text("row"),
  },
  {
    name: "width auto",
    layout: { width: { kind: "auto" } },
    property: "width",
    expected: { kind: "auto" },
    host: text("auto"),
  },
  {
    name: "width cells",
    layout: { width: { kind: "cells", value: 4 } },
    property: "width",
    expected: { kind: "cells", value: 4 },
    host: text("cells:4"),
  },
  {
    name: "width percent",
    layout: { width: { kind: "percent", basisPoints: 2_500 } },
    property: "width",
    expected: { kind: "percent", basisPoints: 2_500 },
    host: text("percent:2500"),
  },
  {
    name: "width fraction",
    layout: { width: { kind: "fraction", weight: 2 } },
    property: "width",
    expected: { kind: "fraction", weight: 2 },
    host: text("fraction:2"),
  },
  {
    name: "height auto",
    layout: { height: { kind: "auto" } },
    property: "height",
    expected: { kind: "auto" },
    host: text("auto"),
  },
  {
    name: "height cells",
    layout: { height: { kind: "cells", value: 3 } },
    property: "height",
    expected: { kind: "cells", value: 3 },
    host: text("cells:3"),
  },
  {
    name: "height percent",
    layout: { height: { kind: "percent", basisPoints: 5_000 } },
    property: "height",
    expected: { kind: "percent", basisPoints: 5_000 },
    host: text("percent:5000"),
  },
  {
    name: "height fraction",
    layout: { height: { kind: "fraction", weight: 3 } },
    property: "height",
    expected: { kind: "fraction", weight: 3 },
    host: text("fraction:3"),
  },
  { name: "gap", layout: { gap: 2 }, property: "gap", expected: 2, host: integer(2) },
  { name: "padding", layout: { padding: 2 }, property: "padding", expected: 2, host: integer(2) },
  {
    name: "padding top",
    layout: { paddingTop: 1 },
    property: "paddingTop",
    expected: 1,
    host: integer(1),
  },
  {
    name: "padding right",
    layout: { paddingRight: 2 },
    property: "paddingRight",
    expected: 2,
    host: integer(2),
  },
  {
    name: "padding bottom",
    layout: { paddingBottom: 3 },
    property: "paddingBottom",
    expected: 3,
    host: integer(3),
  },
  {
    name: "padding left",
    layout: { paddingLeft: 4 },
    property: "paddingLeft",
    expected: 4,
    host: integer(4),
  },
  {
    name: "justify start",
    layout: { justify: "start" },
    property: "justify",
    expected: "start",
    host: text("start"),
  },
  {
    name: "justify center",
    layout: { justify: "center" },
    property: "justify",
    expected: "center",
    host: text("center"),
  },
  {
    name: "justify end",
    layout: { justify: "end" },
    property: "justify",
    expected: "end",
    host: text("end"),
  },
  {
    name: "justify space-between",
    layout: { justify: "space-between" },
    property: "justify",
    expected: "space-between",
    host: text("space-between"),
  },
  {
    name: "justify space-around",
    layout: { justify: "space-around" },
    property: "justify",
    expected: "space-around",
    host: text("space-around"),
  },
  {
    name: "justify space-evenly",
    layout: { justify: "space-evenly" },
    property: "justify",
    expected: "space-evenly",
    host: text("space-evenly"),
  },
  {
    name: "align start",
    layout: { align: "start" },
    property: "align",
    expected: "start",
    host: text("start"),
  },
  {
    name: "align center",
    layout: { align: "center" },
    property: "align",
    expected: "center",
    host: text("center"),
  },
  {
    name: "align end",
    layout: { align: "end" },
    property: "align",
    expected: "end",
    host: text("end"),
  },
  {
    name: "align stretch",
    layout: { align: "stretch" },
    property: "align",
    expected: "stretch",
    host: text("stretch"),
  },
  {
    name: "text align start",
    layout: { textAlign: "start" },
    property: "textAlign",
    expected: "start",
    host: text("start"),
  },
  {
    name: "text align center",
    layout: { textAlign: "center" },
    property: "textAlign",
    expected: "center",
    host: text("center"),
  },
  {
    name: "text align end",
    layout: { textAlign: "end" },
    property: "textAlign",
    expected: "end",
    host: text("end"),
  },
  {
    name: "overflow clip",
    layout: { overflow: "clip" },
    property: "overflow",
    expected: "clip",
    host: text("clip"),
  },
  {
    name: "overflow hidden",
    layout: { overflow: "hidden" },
    property: "overflow",
    expected: "hidden",
    host: text("hidden"),
  },
  {
    name: "overflow scroll",
    layout: { overflow: "scroll" },
    property: "overflow",
    expected: "scroll",
    host: text("scroll"),
  },
  {
    name: "overflow visible",
    layout: { overflow: "visible" },
    property: "overflow",
    expected: "visible",
    host: text("visible"),
  },
  {
    name: "overflow x clip",
    layout: { overflowX: "clip" },
    property: "overflowX",
    expected: "clip",
    host: text("clip"),
  },
  {
    name: "overflow x hidden",
    layout: { overflowX: "hidden" },
    property: "overflowX",
    expected: "hidden",
    host: text("hidden"),
  },
  {
    name: "overflow x scroll",
    layout: { overflowX: "scroll" },
    property: "overflowX",
    expected: "scroll",
    host: text("scroll"),
  },
  {
    name: "overflow x visible",
    layout: { overflowX: "visible" },
    property: "overflowX",
    expected: "visible",
    host: text("visible"),
  },
  {
    name: "overflow y clip",
    layout: { overflowY: "clip" },
    property: "overflowY",
    expected: "clip",
    host: text("clip"),
  },
  {
    name: "overflow y hidden",
    layout: { overflowY: "hidden" },
    property: "overflowY",
    expected: "hidden",
    host: text("hidden"),
  },
  {
    name: "overflow y scroll",
    layout: { overflowY: "scroll" },
    property: "overflowY",
    expected: "scroll",
    host: text("scroll"),
  },
  {
    name: "overflow y visible",
    layout: { overflowY: "visible" },
    property: "overflowY",
    expected: "visible",
    host: text("visible"),
  },
  {
    name: "scrollbar width",
    layout: { scrollbarWidth: 1 },
    property: "scrollbarWidth",
    expected: 1,
    host: integer(1),
  },
  {
    name: "minimum width",
    layout: { minWidth: 5 },
    property: "minWidth",
    expected: 5,
    host: integer(5),
  },
  {
    name: "minimum height",
    layout: { minHeight: 6 },
    property: "minHeight",
    expected: 6,
    host: integer(6),
  },
];

const INVALID_LAYOUT_VALUES: readonly { readonly key: string; readonly value: UIPropValue }[] = [
  { key: "direction", value: "diagonal" },
  { key: "justify", value: "space" },
  { key: "align", value: "baseline" },
  { key: "textAlign", value: "justify" },
  { key: "overflow", value: "auto" },
  { key: "overflowX", value: "auto" },
  { key: "overflowY", value: "auto" },
  { key: "width", value: { kind: "unknown" } },
  { key: "height", value: { kind: "unknown" } },
];

function styleFor(layout: UILayoutStyle): UIStyle {
  return { layout };
}

function projectionFor(layout: UILayoutStyle) {
  const result = lowerSemanticTreeWithMetadata(
    createElement("view", {
      style: styleFor(layout),
      children: createElement("text", { text: "x" }),
    }),
    {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    },
  );
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function styleValueFor(layout: UILayoutStyle): UIPropValue {
  return createElement("view", { style: styleFor(layout) }).props.style ?? null;
}

describe("canonical JSX layout admission", () => {
  it.each(LAYOUT_ADMISSION_CASES)("compiles $name", (entry) => {
    const result = compileUIStyleCompilation(styleValueFor(entry.layout), createStyleCompiler());
    expect(result?.ir.layout).toMatchObject({ [entry.property]: entry.expected });
  });

  it.each(LAYOUT_ADMISSION_CASES)("maps $name at the host boundary", (entry) => {
    const element = createElement("view", { style: styleFor(entry.layout) });
    expect(hostStylesFor(element)).toEqual(new Map([[entry.property, entry.host]]));
  });

  it.each(LAYOUT_ADMISSION_CASES)("projects $name to a native layout", (entry) => {
    const projected = projectionFor(entry.layout);
    expect(projected.nativeRoot.props.style).toMatchObject({
      layout: { [entry.property]: entry.expected },
    });
    expect(() => new HostIdentityReconciler().reconcile(projected.nativeRoot)).not.toThrow();
  });

  it("rejects unknown layout keys in both authoring paths", () => {
    const invalidElement = createElement("view", { style: { layout: { unknown: "value" } } });
    expect(() => compileUIStyle(invalidElement.props.style, createStyleCompiler())).toThrowError(
      expect.objectContaining({ code: "style-unknown-key" }),
    );
    expect(() => hostStylesFor(invalidElement)).toThrowError(
      expect.objectContaining({ code: "host-identity-invalid" }),
    );
  });

  it.each(INVALID_LAYOUT_VALUES)("rejects unknown $key values", ({ key, value }) => {
    const invalidElement = createElement("view", { style: { layout: { [key]: value } } });
    expect(() => compileUIStyle(invalidElement.props.style, createStyleCompiler())).toThrowError(
      expect.objectContaining({ code: "style-invalid-value" }),
    );
    expect(() => hostStylesFor(invalidElement)).toThrowError(
      expect.objectContaining({ code: "host-identity-invalid" }),
    );
  });
});
