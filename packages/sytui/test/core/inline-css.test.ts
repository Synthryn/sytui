import { describe, expect, it } from "vitest";

import {
  adaptInlineCss,
  adaptInlineCssDeclarationString,
  adaptInlineCssStyleSnapshot,
  cascadeStyleDeclarations,
  normalizeInlineCssProperty,
  type InlineCssResult,
} from "../../src/core/index.ts";

function valueOf<Value>(result: InlineCssResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("inline CSS adapter", () => {
  it("normalizes style keys and keeps order, important, and custom properties", () => {
    const result = adaptInlineCssStyleSnapshot(
      JSON.stringify({
        backgroundColor: "red",
        Color: "blue !important",
        "--Panel-Accent": "var(--accent, cyan)",
      }),
    );

    const declarations = valueOf(result);
    expect(
      declarations.map(({ property, order, sourceOrder, important }) => ({
        property,
        order,
        sourceOrder,
        important,
      })),
    ).toEqual([
      { property: "background-color", order: 0, sourceOrder: 0, important: false },
      { property: "color", order: 1, sourceOrder: 1, important: true },
      { property: "--Panel-Accent", order: 2, sourceOrder: 2, important: false },
    ]);
    expect(declarations[2]?.value.kind).toBe("var");

    const cascade = cascadeStyleDeclarations(declarations);
    expect(cascade.get("background-color")?.value).toMatchObject({ kind: "color" });
    expect(cascade.get("color")?.important).toBe(true);
    expect(cascade.get("--Panel-Accent")?.value).toMatchObject({ kind: "var", name: "--accent" });
  });

  it("parses declaration strings without admitting selectors", () => {
    const result = adaptInlineCssDeclarationString("COLOR: red; --accent: 1rem !important;");

    const declarations = valueOf(result);
    expect(declarations.map((declaration) => declaration.property)).toEqual(["color", "--accent"]);
    expect(declarations[1]?.important).toBe(true);
    expect(declarations[1]?.order).toBe(1);

    const selector = adaptInlineCss(".card { color: red; }");
    expect(selector).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE", path: "declarations" },
    });
  });

  it("rejects accessors, value injection, and unknown options with stable errors", () => {
    const accessor = {} as Record<string, string>;
    Object.defineProperty(accessor, "color", { get: () => "red" });
    const accessorResult = adaptInlineCss(accessor);
    expect(accessorResult).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE", path: "style" },
    });

    const injection = adaptInlineCssStyleSnapshot(
      JSON.stringify({ color: "red; background: blue" }),
    );
    expect(injection).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE", path: "style.color" },
    });

    const emptyCustomProperty = adaptInlineCssStyleSnapshot(JSON.stringify({ "--": "red" }));
    expect(emptyCustomProperty).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE", path: "style.--" },
    });

    const unsupportedOptions = { sourceOrder: 0 };
    Object.defineProperty(unsupportedOptions, "unsupported", { value: true });
    const unknownOption = adaptInlineCssStyleSnapshot(
      JSON.stringify({ color: "red" }),
      unsupportedOptions,
    );
    expect(unknownOption).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE", path: "options" },
    });

    let traps = 0;
    const proxy = new Proxy(
      {},
      {
        getPrototypeOf: () => {
          traps += 1;
          throw new Error("proxy trap");
        },
        ownKeys: () => {
          traps += 1;
          throw new Error("proxy trap");
        },
        getOwnPropertyDescriptor: () => {
          traps += 1;
          throw new Error("proxy trap");
        },
      },
    );
    const proxyResult = adaptInlineCss(proxy);
    expect(proxyResult).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE", path: "style" },
    });
    expect(traps).toBe(0);

    const reflectionFailure = adaptInlineCssDeclarationString(
      "color: red",
      new Proxy(
        {},
        {
          getPrototypeOf: () => {
            throw new Error("reflection failure");
          },
        },
      ),
    );
    expect(reflectionFailure).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE", path: "options" },
    });
  });

  it("canonicalizes property names without changing custom-property case", () => {
    expect(normalizeInlineCssProperty(" backgroundColor ")).toBe("background-color");
    expect(normalizeInlineCssProperty("WebkitTransform")).toBe("-webkit-transform");
    expect(normalizeInlineCssProperty("--Panel-Accent")).toBe("--Panel-Accent");
  });
});
