import { describe, expect, it } from "vitest";

import { createElement, lowerSemanticTreeWithMetadata, projectNativeTree } from "../src/index.ts";
import type { UIElement } from "../src/types.ts";

const semanticOptions = {
  baseRevision: null,
  revision: 1n,
  sessionGeneration: 1n,
  viewport: { columns: 20, rows: 4 },
} as const;

function nativeRootFromSemantic(element: UIElement): UIElement {
  const result = lowerSemanticTreeWithMetadata(element, semanticOptions);
  if (!result.ok) throw new Error(result.error.code);
  return result.value.nativeRoot;
}

describe("native background projection", () => {
  it.each([
    {
      name: "bg-transparent utility",
      source: () => createElement("view", { className: "bg-transparent" }),
    },
    {
      name: "inline transparent style",
      source: () => createElement("view", { style: { paint: { background: "transparent" } } }),
    },
  ])("preserves $name through semantic and native projection", ({ source }) => {
    const nativeRoot = nativeRootFromSemantic(source());
    const projected = projectNativeTree(nativeRoot);

    expect(projected.props.style).toMatchObject({ paint: { background: "transparent" } });
  });

  it("projects bg-inherit as the CSS inherit literal, distinct from the legacy marker", () => {
    const cssInherit = projectNativeTree(
      nativeRootFromSemantic(createElement("view", { className: "bg-inherit" })),
    );
    const overridden = projectNativeTree(
      nativeRootFromSemantic(createElement("view", { className: "bg-inherit bg-transparent" })),
    );
    const legacy = projectNativeTree(
      createElement("view", { style: { paint: { background: "inherit" } } }),
    );

    expect(cssInherit.props.style).toMatchObject({ paint: { background: "css-inherit" } });
    expect(overridden.props.style).toMatchObject({ paint: { background: "transparent" } });
    expect(legacy.props.style).toMatchObject({ paint: { background: "inherit" } });
  });

  it("preserves legacy native inherit while resolving foreground without mutating input", () => {
    const authoredStyle = {
      paint: { foreground: "danger", background: "inherit", emphasis: ["bold"] },
    };
    const source = createElement("view", { style: authoredStyle });
    const sourceStyle = source.props.style;
    const projected = projectNativeTree(source);

    expect(projected.props.style).toMatchObject({
      paint: { foreground: "red", background: "inherit", emphasis: ["bold"] },
    });
    expect(source.props.style).toBe(sourceStyle);
    expect(sourceStyle).toEqual({
      paint: { foreground: "danger", background: "inherit", emphasis: ["bold"] },
    });
    expect(authoredStyle).toEqual({
      paint: { foreground: "danger", background: "inherit", emphasis: ["bold"] },
    });
  });

  it("keeps omitted and default backgrounds distinct while resolving ordinary colors", () => {
    const absent = projectNativeTree(
      createElement("view", { style: { paint: { foreground: "danger" } } }),
    );
    const explicitDefault = projectNativeTree(
      createElement("view", { style: { paint: { background: "default" } } }),
    );
    const themedColors = projectNativeTree(
      createElement("view", {
        style: { paint: { foreground: "danger", background: "danger" } },
      }),
    );

    expect(absent.props.style).toMatchObject({ paint: { foreground: "red" } });
    expect(absent.props.style).not.toHaveProperty("paint.background");
    expect(explicitDefault.props.style).toMatchObject({ paint: { background: "default" } });
    expect(themedColors.props.style).toMatchObject({
      paint: { foreground: "red", background: "red" },
    });
  });

  it.each([
    {
      name: "ordinary background",
      paint: { background: "not-a-theme-color" },
    },
    {
      name: "foreground with transparent background",
      paint: { foreground: "not-a-theme-color", background: "transparent" },
    },
  ])("rejects an invalid $name", ({ paint }) => {
    expect(() => projectNativeTree(createElement("view", { style: { paint } }))).toThrow(
      /SYTUI_BOUNDARY_MALFORMED_VALUE/u,
    );
  });
});
