import { describe, expect, it } from "vitest";

import inventory from "../../../../spec/tailwind-compat.json" with { type: "json" };
import mapping from "../../../../spec/tailwind-terminal-mapping.json" with { type: "json" };

import {
  composeStyleVariants,
  compileStyle,
  StyleCompiler,
  parseStyleUtilityToken,
  type StyleVariantContext,
} from "../../src/core/index.ts";

const IMPLEMENTED_STATE_VARIANTS = new Set([
  "active",
  "checked",
  "disabled",
  "focus",
  "focus-visible",
  "focus-within",
  "hover",
  "selected",
  "expanded",
]);
const CANONICAL_VARIANT_NAMES = inventory.variants.map((entry) => entry.name);
const COMPOUND_VARIANT_REGISTRATION_ROOTS = new Set(["not"]);
const IMPLEMENTED_CANONICAL_VARIANT_NAMES = CANONICAL_VARIANT_NAMES.filter(
  (name) => name !== "@" && isImplementedCanonicalVariant(name),
);
const UNSUPPORTED_CANONICAL_VARIANT_NAMES = CANONICAL_VARIANT_NAMES.filter(
  (name) =>
    name !== "@" &&
    !COMPOUND_VARIANT_REGISTRATION_ROOTS.has(name) &&
    !isImplementedCanonicalVariant(name),
);
const PARSEABLE_CANONICAL_VARIANT_NAMES = CANONICAL_VARIANT_NAMES.filter(
  (name) => name !== "@" && !COMPOUND_VARIANT_REGISTRATION_ROOTS.has(name),
);
const MAPPED_UNSUPPORTED_CANONICAL_VARIANT_NAMES = mapping.variants
  .filter((entry) => entry.name !== "" && entry.name !== "not" && !entry.supported)
  .map((entry) => entry.name);
const MALFORMED_INVENTORY_VARIANT_SPELLINGS = mapping.entries.flatMap((entry) =>
  entry.tokens
    .filter((token) => token.endsWith(":") || token.includes("::"))
    .map((token) => token.replace(/^\./u, "")),
);

function isImplementedCanonicalVariant(name: string): boolean {
  if (IMPLEMENTED_STATE_VARIANTS.has(name)) return true;
  if (name === "motion-safe" || name === "motion-reduce") return true;
  if (/^(?:sm|md|lg|xl|2xl|max-(?:sm|md|lg|xl|2xl))$/u.test(name)) return true;
  return name.startsWith("@") && !["@", "@max", "@min", "@container-size"].includes(name);
}

function canonicalVariantContext(): StyleVariantContext {
  return {
    colorScheme: "dark",
    colorDepth: "truecolor",
    mouse: true,
    reducedMotion: false,
    direction: "ltr",
    viewportWidth: 2_000,
    containerWidth: 2_000,
    containerName: "main",
    supports: ["display:grid"],
    state: Object.fromEntries(
      [
        "active",
        "checked",
        "disabled",
        "expanded",
        "focus",
        "focus-visible",
        "focus-within",
        "hover",
        "selected",
      ].map((key) => [key, true]),
    ),
    group: {},
    peer: {},
    has: [".item"],
    aria: {
      busy: true,
      checked: true,
      disabled: true,
      expanded: true,
      hidden: true,
      pressed: true,
      readonly: true,
      required: true,
      selected: true,
    },
    data: { state: "expanded" },
  };
}

function permutations(values: readonly string[]): readonly string[][] {
  return [[...values], values.toReversed()];
}

describe("Tailwind-style variant composition", () => {
  it("composes an empty variant array without a synthetic utility token", () => {
    const composition = composeStyleVariants([], {});

    expect(composition.status).toBe("active");
    expect(composition.evaluations).toEqual([]);
    expect(composition.utility.variants).toEqual([]);
  });

  it("parses and evaluates variant arrays directly in source order", () => {
    const composition = composeStyleVariants(["md", "hover", "motion-safe"], {
      mouse: true,
      reducedMotion: false,
      state: { hover: true },
      viewportWidth: 768,
    });

    expect(composition.status).toBe("active");
    expect(composition.utility.variants.map((variant) => variant.raw)).toEqual([
      "md",
      "hover",
      "motion-safe",
    ]);
    expect(composition.evaluations.map(({ variant }) => variant.raw)).toEqual([
      "md",
      "hover",
      "motion-safe",
    ]);
  });

  it("requires known mouse capability as well as local hover state", () => {
    expect(composeStyleVariants(["hover"], { mouse: true, state: { hover: true } }).status).toBe(
      "active",
    );
    expect(composeStyleVariants(["hover"], { state: { hover: true } }).status).toBe("inactive");
    expect(composeStyleVariants(["hover"], { mouse: false, state: { hover: true } }).status).toBe(
      "inactive",
    );
    expect(composeStyleVariants(["hover"], { mouse: true, state: { hover: false } }).status).toBe(
      "inactive",
    );

    expect(
      compileStyle({
        utilities: "bg-surface hover:bg-accent",
        capabilities: { mouse: true },
      }),
    ).toMatchObject({ ok: true, value: { ir: { paint: { background: "surface" } } } });
  });

  it("keeps variant-array validation bounded and fail-closed", () => {
    expect(() => composeStyleVariants(["unknown"], {})).toThrow(/SYTUI_BOUNDARY_MALFORMED_VALUE/u);
    expect(() => composeStyleVariants(["x".repeat(1_048_576)], {})).toThrow(
      /SYTUI_BOUNDARY_MALFORMED_VALUE/u,
    );
    expect(() =>
      composeStyleVariants(
        Array.from({ length: 17 }, () => "hover"),
        {},
      ),
    ).toThrow("style variant count");
  });

  it("keeps nested arbitrary colons in one deterministic prefix chain", () => {
    const parsed = parseStyleUtilityToken("md:dark:[@supports(display:grid)]:bg-accent");

    expect(parsed.utility).toBe("bg-accent");
    expect(parsed.variants.map((variant) => variant.raw)).toEqual([
      "md",
      "dark",
      "[@supports(display:grid)]",
    ]);
    expect(parsed.canonical).toBe("md:dark:[@supports(display:grid)]:bg-accent");
  });

  it("exposes cascade-safe body and variant order for colon-bearing selectors", () => {
    const parsed = parseStyleUtilityToken("dark:[&:nth-child(2)]:bg-accent");

    expect(parsed.utility).toBe("bg-accent");
    expect(parsed.variants.map((variant) => variant.raw)).toEqual(["dark", "[&:nth-child(2)]"]);
    expect(parsed.canonical).toBe("dark:[&:nth-child(2)]:bg-accent");
  });

  it("composes responsive, state, and motion predicates", () => {
    const context: StyleVariantContext = {
      colorScheme: "dark",
      colorDepth: "truecolor",
      mouse: true,
      reducedMotion: false,
      viewportWidth: 768,
      state: { hover: true },
    };
    const parsed = parseStyleUtilityToken("md:hover:motion-safe:bg-accent");
    const composition = composeStyleVariants(parsed, context);

    expect(composition.status).toBe("active");
    expect(composition.evaluations).toHaveLength(3);
    expect(composition.evaluations.map((item) => item.status)).toEqual([
      "active",
      "active",
      "active",
    ]);
  });

  it("parses pseudo prefixes as typed unsupported variants without a private colon path", () => {
    const parsed = parseStyleUtilityToken("md:hover:before:content-['x']");

    expect(parsed.utility).toBe("content-['x']");
    expect(parsed.variants.map((entry) => [entry.raw, entry.kind])).toEqual([
      ["md", "responsive"],
      ["hover", "state"],
      ["before", "pseudo"],
    ]);
    expect(parsed.canonical).toBe("md:hover:before:content-['x']");

    const composition = composeStyleVariants(parsed, {
      colorScheme: "dark",
      colorDepth: "truecolor",
      mouse: true,
      reducedMotion: false,
      viewportWidth: 768,
      state: { hover: true },
    });
    expect(composition.status).toBe("unsupported");
    expect(composition.evaluations.map((entry) => entry.status)).toEqual([
      "active",
      "active",
      "unsupported",
    ]);
    expect(composition.evaluations.at(-1)?.reason).toContain("generated content");
  });

  it("keeps pseudo prefixes syntax-valid across the canonical family and outer chains", () => {
    for (const prefix of [
      "before",
      "after",
      "placeholder",
      "marker",
      "file",
      "selection",
      "first-letter",
      "first-line",
      "backdrop",
    ]) {
      const parsed = parseStyleUtilityToken(`motion-safe:focus:${prefix}:bg-accent`);
      expect(parsed.variants.map((entry) => entry.kind)).toEqual(["motion", "state", "pseudo"]);
      expect(
        composeStyleVariants(parsed, {
          reducedMotion: false,
          state: { focus: true },
        }).status,
      ).toBe("unsupported");
    }
  });

  it("does not activate an unsupported pseudo branch when an outer state is inactive", () => {
    const parsed = parseStyleUtilityToken("hover:before:bg-accent");
    const composition = composeStyleVariants(parsed, {
      colorScheme: "dark",
      colorDepth: "truecolor",
      mouse: true,
      reducedMotion: false,
      state: { hover: false },
    });

    expect(composition.status).toBe("inactive");
    expect(composition.evaluations).toHaveLength(1);
    expect(composition.evaluations[0]?.reason).toContain("inactive");
  });

  it("applies bounded responsive and condition variants through the compiler", () => {
    const wide = compileStyle({
      utilities: "bg-surface sm:bg-accent @compact:fg-accent",
      environment: { viewportWidth: 640 },
      conditions: ["compact"],
    });
    const narrow = compileStyle({
      utilities: "bg-surface sm:bg-accent @compact:fg-accent",
      environment: { viewportWidth: 639 },
    });

    expect(wide).toMatchObject({
      ok: true,
      value: { style: { paint: { background: "dark-accent" } } },
    });
    expect(narrow).toMatchObject({
      ok: true,
      value: { style: { paint: { background: "surface" } } },
    });
  });

  it("requires measurements for responsive and container variants instead of generic conditions", () => {
    const responsive = compileStyle({ utilities: "sm:bg-accent", conditions: ["sm"] });
    const container = compileStyle({ utilities: "@sm:bg-accent", conditions: ["sm"] });

    expect(responsive).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
    expect(container).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
  });

  it("resolves named min/max breakpoints from the active maps and evaluates arbitrary container thresholds", () => {
    const responsive = compileStyle({
      utilities: "min-tablet:bg-accent max-wide:fg-accent",
      environment: {
        viewportWidth: 800,
        breakpoints: { tablet: 640, wide: 900 },
      },
    });
    const container = compileStyle({
      utilities: "@[640px]:bg-accent @min-tablet:fg-accent @sm/sidebar:border-accent",
      environment: {
        containerWidth: 640,
        container: { width: 640, name: "sidebar" },
        containerBreakpoints: { tablet: 640 },
      },
    });

    expect(responsive).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "dark-accent", foreground: "dark-accent" } } },
    });
    expect(container).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "dark-accent", border: "dark-accent" } } },
    });
  });

  it("evaluates terminal evidence for container, data, and relationships", () => {
    const result = compileStyle({
      utilities:
        "@min-md:bg-accent data-[state=expanded]:border-accent group-hover:p-1 peer-checked:p-2",
      environment: { containerWidth: 768 },
      state: {
        data: { state: "expanded" },
        group: { state: { hover: true } },
        peer: { state: { checked: true } },
      },
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        ir: {
          layout: { padding: 2 },
          paint: { background: "dark-accent", foreground: "default", border: "dark-accent" },
        },
      },
    });
  });

  it("rejects browser-only ARIA, data-presence, and relationship predicates", () => {
    const result = compileStyle({
      utilities: "aria-checked:bg-accent",
      state: {
        aria: { checked: "true" },
      },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
    for (const token of [
      "data-state:bg-accent",
      "group-aria-checked:bg-accent",
      "peer-data-state:bg-accent",
      "has-[.item]:bg-accent",
      "supports-[display:grid]:bg-accent",
    ]) {
      expect(compileStyle({ utilities: token }).ok, token).toBe(false);
    }
  });

  it("keeps same-compiler cache keys distinct and canonical for non-finite or reordered inputs", () => {
    const compiler = new StyleCompiler();
    const nonFinite = compiler.compile({
      utilities: "bg-accent",
      environment: { viewportWidth: Number.NaN },
    });
    expect(nonFinite).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_INVALID_VALUE" } });
    expect(compiler.cacheSize).toBe(0);

    const first = compiler.compile({
      utilities: "bg-accent",
      environment: { viewportWidth: 640, viewportHeight: 24 },
    });
    const reordered = compiler.compile({
      utilities: "bg-accent",
      environment: { viewportHeight: 24, viewportWidth: 640 },
    });
    expect(first).toMatchObject({ ok: true });
    expect(reordered).toMatchObject({ ok: true });
    expect(compiler.cacheSize).toBe(1);
  });

  it("fails closed with an explicit unsupported result for relationship and arbitrary selectors", () => {
    const relationship = compileStyle({ utilities: "group-hover:bg-accent" });
    const arbitrary = compileStyle({ utilities: "[&>*]:bg-accent" });

    expect(relationship).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
    expect(arbitrary).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
  });

  it("rejects malformed selectors and conditions before utility application", () => {
    const malformedSelector = compileStyle({ utilities: "[&>*:bg-accent" });
    const malformedSupports = compileStyle({ utilities: "supports-[display:grid:bg-accent" });
    const malformedCondition = compileStyle({ utilities: "@dark!mode:bg-accent" });

    expect(malformedSelector).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
    });
    expect(malformedSupports).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
    });
    expect(malformedCondition).toMatchObject({
      ok: false,
      error: { code: "SYTUI_THEME_UNRESOLVED" },
    });
  });

  it.each(PARSEABLE_CANONICAL_VARIANT_NAMES)(
    "parses canonical Tailwind variant %s without losing its prefix",
    (name) => {
      const parsed = parseStyleUtilityToken(`${name}:bg-accent`);
      expect(parsed.variants[0]?.raw).toBe(name);
    },
  );

  it("normalizes the source-only bare @ registration to its mapped diagnostic", () => {
    expect(parseStyleUtilityToken("@:bg-accent").variants[0]).toMatchObject({
      kind: "unsupported",
      name: "@",
    });
    expect(compileStyle({ utilities: "@:bg-accent" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });

  it.each(["1:bg-accent", "11:bg-accent", "supports-[display:grid:bg-accent"])(
    "keeps malformed noncanonical variant syntax invalid: %s",
    (utilities) => {
      expect(compileStyle({ utilities })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
      });
    },
  );

  it("keeps the compound not registration root separate from concrete variants", () => {
    expect(compileStyle({ utilities: "not:bg-accent" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
    });
    expect(compileStyle({ utilities: "not-unknown:bg-accent" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
    });
  });

  it.each(["not-focus", "not-hover", "not-supports-[display:grid]"])(
    "classifies validated negation %s as an unsupported property",
    (name) => {
      expect(parseStyleUtilityToken(name + ":bg-accent").variants[0]).toMatchObject({
        kind: "unsupported",
        name,
      });
      expect(compileStyle({ utilities: name + ":bg-accent" })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    },
  );

  it.each(MALFORMED_INVENTORY_VARIANT_SPELLINGS)(
    "keeps malformed inventory variant spelling invalid: %s",
    (utilities) => {
      expect(compileStyle({ utilities })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
      });
    },
  );

  it.each([
    ["display", "block"],
    ["visibility", "visible"],
    ["position", "absolute"],
  ] as const)("validates %s prefixes before canonical body diagnostics", (_family, body) => {
    expect(compileStyle({ utilities: `unknown:${body}` })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
    });
    for (const prefix of ["*", "**"]) {
      expect(compileStyle({ utilities: `${prefix}:${body}` }), `${prefix}:${body}`).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    }
    expect(compileStyle({ utilities: body })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });

  it.each(MAPPED_UNSUPPORTED_CANONICAL_VARIANT_NAMES)(
    "normalizes mapped-unsupported canonical variant %s before evidence evaluation",
    (name) => {
      expect(
        compileStyle({
          utilities: `${name}:bg-accent`,
          capabilities: { colorDepth: "truecolor", mouse: true, reducedMotion: false },
          environment: {
            colorScheme: "dark",
            direction: "ltr",
            viewportWidth: 2_000,
            containerWidth: 2_000,
            container: { width: 2_000, name: "main" },
          },
          state: {
            hover: true,
            aria: { checked: true },
            data: { state: "expanded" },
            group: { state: { hover: true } },
            peer: { state: { checked: true } },
          },
        }),
      ).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    },
  );

  it.each(IMPLEMENTED_CANONICAL_VARIANT_NAMES)(
    "evaluates canonical supported variant %s with typed evidence",
    (name) => {
      const result = composeStyleVariants(
        parseStyleUtilityToken(`${name}:bg-accent`),
        canonicalVariantContext(),
      );
      expect(result.status, name).not.toBe("unsupported");
    },
  );

  it.each(UNSUPPORTED_CANONICAL_VARIANT_NAMES)(
    "fails closed for canonical unsupported variant %s",
    (name) => {
      const result = composeStyleVariants(
        parseStyleUtilityToken(`${name}:bg-accent`),
        canonicalVariantContext(),
      );
      expect(result.status, name).toBe("unsupported");
    },
  );

  it("covers the complete canonical variant inventory", () => {
    expect(
      IMPLEMENTED_CANONICAL_VARIANT_NAMES.length +
        UNSUPPORTED_CANONICAL_VARIANT_NAMES.length +
        COMPOUND_VARIANT_REGISTRATION_ROOTS.size +
        1,
    ).toBe(inventory.variants.length);
  });

  it("keeps named @container variants separate from viewport breakpoints", () => {
    const named = parseStyleUtilityToken("@sm/main:bg-accent");
    expect(named.variants[0]).toMatchObject({
      kind: "container",
      name: "sm",
      value: "main",
    });
    expect(
      composeStyleVariants(named, {
        containerWidth: 384,
        containerName: "main",
      }).status,
    ).toBe("active");

    const viewport = parseStyleUtilityToken("sm:bg-accent");
    expect(viewport.variants[0]?.kind).toBe("responsive");
    expect(
      composeStyleVariants(viewport, {
        viewportWidth: 640,
      }).status,
    ).toBe("active");

    expect(
      compileStyle({
        utilities: "@sm/main:bg-accent",
        environment: { container: { width: 384, name: "main" } },
      }),
    ).toMatchObject({ ok: true, value: { ir: { paint: { background: "dark-accent" } } } });
  });

  it("composes typed group, peer, data, and container predicates", () => {
    const context: StyleVariantContext = {
      containerWidth: 768,
      containerName: "sidebar",
      group: { state: { hover: true }, data: { state: "expanded" } },
      peer: { state: { checked: true } },
      data: { state: "expanded" },
    };
    const active = [
      "@min-md:bg-accent",
      "@sm/sidebar:bg-accent",
      "group-hover:bg-accent",
      "group-data-[state=expanded]:bg-accent",
      "peer-checked:bg-accent",
      "data-[state=expanded]:bg-accent",
    ];
    for (const token of active) {
      expect(composeStyleVariants(parseStyleUtilityToken(token), context).status, token).toBe(
        "active",
      );
    }
    for (const token of [
      "[&>*]:bg-accent",
      "group-[.expanded]:bg-accent",
      "aria-checked:bg-accent",
      "supports-[display:grid]:bg-accent",
      "has-[.item]:bg-accent",
    ]) {
      expect(composeStyleVariants(parseStyleUtilityToken(token), context).status, token).toBe(
        "unsupported",
      );
    }
  });

  it.each([
    [
      "local state with explicit undefined",
      "focus-visible:bg-accent",
      { state: { "focus-visible": undefined, focusVisible: true } },
      "inactive",
    ],
    [
      "group relationship state with explicit undefined",
      "group-focus-visible:bg-accent",
      { group: { state: { "focus-visible": undefined, focusVisible: true } } },
      "inactive",
    ],
    [
      "local state with absent hyphenated key",
      "focus-visible:bg-accent",
      { state: { focusVisible: true } },
      "active",
    ],
    [
      "group relationship state with absent hyphenated key",
      "group-focus-visible:bg-accent",
      { group: { state: { focusVisible: true } } },
      "active",
    ],
    [
      "local state with explicit false",
      "focus-visible:bg-accent",
      { state: { "focus-visible": false, focusVisible: true } },
      "inactive",
    ],
    [
      "group relationship state with explicit false",
      "group-focus-visible:bg-accent",
      { group: { state: { "focus-visible": false, focusVisible: true } } },
      "inactive",
    ],
  ] as const)(
    "resolves hyphenated state keys by own-key presence: %s",
    (_label, token, context, status) => {
      expect(composeStyleVariants(parseStyleUtilityToken(token), context).status).toBe(status);
    },
  );

  it("orders competing variants by Tailwind registration order, not class-string order", () => {
    const state = {
      hover: true,
      focus: true,
      active: true,
    };
    const interaction = compileStyle({
      utilities: "active:bg-accent focus:bg-surface hover:bg-muted",
      state,
      capabilities: { mouse: true },
    });
    expect(interaction).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "dark-accent" } } },
    });

    const responsive = compileStyle({
      utilities: "sm:bg-accent hover:bg-danger",
      state: { hover: true },
      capabilities: { mouse: true },
      environment: { viewportWidth: 640 },
    });
    expect(responsive).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "dark-accent" } } },
    });

    const container = compileStyle({
      utilities: "@sm:bg-accent sm:bg-muted",
      environment: { viewportWidth: 640, containerWidth: 384 },
    });
    expect(container).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "dark-accent" } } },
    });
  });

  it("orders resolved max and min thresholds consistently for every permutation", () => {
    const maxVariants = ["max-[900px]:bg-accent", "max-tablet:bg-surface"];
    const minVariants = ["min-[640px]:bg-accent", "min-tablet:bg-surface"];
    for (const utilities of permutations(maxVariants)) {
      const result = compileStyle({
        utilities,
        environment: { viewportWidth: 600, breakpoints: { tablet: 700 } },
      });
      expect(result).toMatchObject({
        ok: true,
        value: { ir: { paint: { background: "surface" } } },
      });
    }
    for (const utilities of permutations(minVariants)) {
      const result = compileStyle({
        utilities,
        environment: { viewportWidth: 800, breakpoints: { tablet: 700 } },
      });
      expect(result).toMatchObject({
        ok: true,
        value: { ir: { paint: { background: "surface" } } },
      });
    }
  });

  it("orders named-container thresholds before source and property ties", () => {
    for (const utilities of [
      ["@sm/main:bg-accent", "@md/main:bg-surface"],
      ["@md/main:bg-surface", "@sm/main:bg-accent"],
      ["@min-tablet/main:bg-accent", "@min-[600px]/main:bg-surface"],
      ["@min-[600px]/main:bg-surface", "@min-tablet/main:bg-accent"],
    ]) {
      const result = compileStyle({
        utilities,
        environment: {
          container: { width: 700, name: "main" },
          containerBreakpoints: { tablet: 500 },
        },
      });
      expect(result).toMatchObject({
        ok: true,
        value: { ir: { paint: { background: "surface" } } },
      });
    }
  });
});
