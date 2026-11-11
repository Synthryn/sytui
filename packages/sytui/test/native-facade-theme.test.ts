import { describe, expect, it } from "vitest";
import { DEFAULT_THEME } from "@sytui/core";
import { Text, View, createViewportElement, type UIElement } from "@sytui/jsx";

import { projectNativeRoot } from "../src/native-facade-theme.ts";

function withResponsiveColumns(
  _props: object,
  render: (resolved: { readonly columns: number }) => UIElement,
): UIElement {
  return createViewportElement(
    ({ viewport }) => render({ columns: viewport.columns }),
    undefined,
    null,
    render({ columns: 80 }),
  );
}

const NARROW_VIEWPORT = Object.freeze({ columns: 20, rows: 4 });

describe("native root projection", () => {
  it("resolves a responsive root factory with the native commit viewport", () => {
    const root = withResponsiveColumns({}, ({ columns }) =>
      Text({ text: responsiveLabel(columns) }),
    );

    const projected = projectNativeRoot(root, DEFAULT_THEME, {}, NARROW_VIEWPORT);

    expect(projected.kind).toBe("text");
    expect(projected.props.text).toBe("narrow");
  });

  it("resolves viewport factories nested below the native root", () => {
    const child = withResponsiveColumns({}, ({ columns }) =>
      Text({ text: nestedResponsiveLabel(columns) }),
    );
    const root = View({ children: child });

    const projected = projectNativeRoot(root, DEFAULT_THEME, {}, NARROW_VIEWPORT);

    expect(projected.children[0]?.props.text).toBe("nested-narrow");
  });

  it("resolves responsive primitive props before native reconciliation", () => {
    const root = View({
      responsive: { narrowLabel: "narrow label", wideLabel: "wide label" },
      children: Text({
        responsive: { narrowText: "narrow text", wideText: "wide text" },
        text: "fallback text",
      }),
    });

    const projected = projectNativeRoot(root, DEFAULT_THEME, {}, NARROW_VIEWPORT);

    expect(projected.props.label).toBe("narrow label");
    expect(projected.children[0]?.props.text).toBe("narrow text");
  });
});

function responsiveLabel(columns: number): string {
  return columns < 40 ? "narrow" : "wide";
}

function nestedResponsiveLabel(columns: number): string {
  return columns < 40 ? "nested-narrow" : "nested-wide";
}
