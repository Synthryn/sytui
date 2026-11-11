import { describe, expect, it } from "vitest";
import { normalizeSnapshot } from "../../src/core/style-registry-normalize.ts";
import {
  createStyleRegistry,
  CURRENT_STYLE_CATALOG_REVISION,
  MAX_STYLE_REGISTRY_ENTRIES,
  type StyleRegistryRegistrationInput,
  type StyleInitialGradient,
  type StyleSemanticColor,
} from "../../src/core/style-registry.ts";

function snapshot(initialValue: unknown, kind = "gradient"): Record<string, unknown> {
  return {
    namespace: "plugin.rich",
    registryContractId: "sytui.style-registry",
    extensionContractId: "sytui.style-extensions",
    registryRevision: "0.5",
    extensionRevision: "0.3",
    catalogRevision: CURRENT_STYLE_CATALOG_REVISION,
    registryIdentity: "a".repeat(16),
    extensionIdentity: "b".repeat(16),
    registryBytes: new Uint8Array([1]),
    extensionBytes: new Uint8Array([2]),
    extensionRanges: [],
    utilities: [],
    variants: [],
    properties: [
      {
        id: 2147483649,
        namespace: "plugin.rich",
        name: "paint",
        valueType: { kind },
        initialValue,
        inheritance: "not-inherited",
        fallback: "composited-media",
        access: "authorable",
        dependency: "none",
        unknownPolicy: "not-applicable",
        generation: "static",
        family: "paint",
        invalidation: "paint",
        support: "accepted",
        supportReason: null,
      },
    ],
  };
}
function normalize(initialValue: unknown, kind = "gradient"): unknown {
  return normalizeSnapshot(snapshot(initialValue, kind), { namespace: "plugin.rich" }).properties[0]
    ?.initialValue;
}
const inputProperty = {
  id: 2147483649,
  name: "paint",
  valueType: { kind: "gradient" },
  initialValue: { kind: "gradient", value: null },
} as const;

describe("rich registry metadata", () => {
  it("preserves duplicate stops, terminal identities and signed shadow geometry", () => {
    expect(
      normalize({
        kind: "gradient",
        gradient: {
          stops: [
            { position: 0, color: { kind: "terminal-default" } },
            { position: 0, color: { kind: "ansi16", index: 12 } },
            { position: 10_000, color: { kind: "rgba", red: 1, green: 2, blue: 3, alpha: 4 } },
          ],
        },
      }),
    ).toEqual({
      kind: "gradient",
      value: {
        stops: [
          { position: 0, color: "terminal-default" },
          { position: 0, color: { kind: "ansi16", index: 12 } },
          { position: 10_000, color: { kind: "rgba", red: 1, green: 2, blue: 3, alpha: 4 } },
        ],
      },
    });
    expect(
      normalize(
        {
          kind: "shadow",
          shadow: {
            offset: { x: -2, y: 1 },
            blurRadius: 3,
            spread: 4,
            color: { kind: "ansi256", index: 200 },
          },
        },
        "shadow",
      ),
    ).toEqual({
      kind: "shadow",
      value: {
        offset: { x: -2, y: 1 },
        blurRadius: 3,
        spread: 4,
        color: { kind: "ansi256", index: 200 },
      },
    });
  });

  it("requires explicit absence instead of treating missing payloads as none", () => {
    for (const kind of ["gradient", "shadow"] as const) {
      expect(normalize({ kind, [kind]: null }, kind)).toEqual({ kind, value: null });
      expect(() => normalize({ kind }, kind)).toThrow(TypeError);
      expect(() => normalize({ kind, [kind]: undefined }, kind)).toThrow(TypeError);
      expect(() => normalize({ kind, value: null, [kind]: null }, kind)).toThrow(TypeError);
    }
  });

  it("refuses sparse, descending, oversized and malformed rich metadata", () => {
    for (const stops of [
      sparseStops(),
      [],
      Array.from({ length: 257 }, () => ({ position: 0, color: "terminal-default" })),
      [
        { position: 1, color: "terminal-default" },
        { position: 0, color: "terminal-default" },
      ],
      [{ position: 10_001, color: "terminal-default" }],
      [{ position: 0, color: { kind: "ansi16", index: 16 } }],
      [{ position: 0, color: { kind: "rgba", red: 256, green: 0, blue: 0, alpha: 255 } }],
      [{ position: 0, color: "terminal-default", geometry: {} }],
    ])
      expect(() => normalize({ kind: "gradient", gradient: { stops } })).toThrow(TypeError);
    expect(() =>
      normalize(
        {
          kind: "shadow",
          shadow: {
            offset: { x: -32_769, y: 0 },
            blurRadius: 0,
            spread: 0,
            color: "terminal-default",
          },
        },
        "shadow",
      ),
    ).toThrow(TypeError);
  });

  it("refuses the new value shape under a historical registry header", () => {
    const value = snapshot({ kind: "gradient", gradient: null });
    value.registryRevision = "0.4";
    expect(() => normalizeSnapshot(value, { namespace: "plugin.rich" })).toThrow(/revision/u);
  });
});

describe("registry data snapshots", () => {
  it("rejects nested getters before invoking them or the native adapter", () => {
    let reads = 0;
    let calls = 0;
    const registry = createStyleRegistry({
      register: () => {
        calls += 1;
        throw new Error("unexpected adapter");
      },
    });
    const result = registry.register({
      properties: [
        {
          ...inputProperty,
          initialValue: {
            kind: "gradient",
            value: {
              stops: [
                {
                  position: 0,
                  get color(): "terminal-default" {
                    reads += 1;
                    return "terminal-default";
                  },
                },
              ],
            },
          },
        },
      ],
    });
    expect(result).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_INVALID_VALUE" } });
    expect(reads).toBe(0);
    expect(calls).toBe(0);
  });

  it("isolates native admission from author mutations and freezes the captured graph", () => {
    const color = { kind: "rgba" as const, red: 1, green: 2, blue: 3, alpha: 4 };
    const stops = [{ position: 0, color }];
    let received: StyleRegistryRegistrationInput | undefined;
    const registry = createStyleRegistry({
      register: (input) => {
        received = input;
        color.red = 99;
        stops.push({ position: 1, color });
        throw new Error("transport capture only");
      },
    });
    registry.register({
      properties: [{ ...inputProperty, initialValue: { kind: "gradient", value: { stops } } }],
    });
    const value = capturedGradient(received);
    expect(value.stops).toEqual([
      { position: 0, color: { kind: "rgba", red: 1, green: 2, blue: 3, alpha: 4 } },
    ]);
    expect(Reflect.set(value.stops, "0", { position: 99, color: "terminal-default" })).toBe(false);
    const capturedColor = capturedObjectColor(value);
    expect(Reflect.set(capturedColor, "red", 77)).toBe(false);
  });

  it("copies typed bytes without consulting an overridden byteLength getter", () => {
    let reads = 0;
    const bytes = new Uint8Array([7, 8]);
    Object.defineProperty(bytes, "byteLength", {
      get: () => {
        reads += 1;
        return 0;
      },
    });
    let received: StyleRegistryRegistrationInput | undefined;
    const registry = createStyleRegistry({
      register: (input) => {
        received = input;
        bytes[0] = 99;
        throw new Error("transport capture only");
      },
    });
    registry.register({
      properties: [
        {
          id: 2147483649,
          name: "bytes",
          valueType: { kind: "bytes", maxBytes: 2 },
          initialValue: { kind: "bytes", value: bytes },
        },
      ],
    });
    expect(reads).toBe(0);
    expect(received?.properties?.[0]?.initialValue).toEqual({ kind: "bytes", value: [7, 8] });
  });

  it("bounds collection length before reading elements and charges numeric byte arrays", () => {
    let reads = 0;
    let calls = 0;
    const registry = createStyleRegistry({
      register: () => {
        calls += 1;
        throw new Error("unexpected adapter");
      },
    });
    const properties = Array.from({ length: MAX_STYLE_REGISTRY_ENTRIES + 1 }, () => inputProperty);
    Object.defineProperty(properties, "0", {
      get: () => {
        reads += 1;
        return inputProperty;
      },
    });
    expect(registry.register({ properties })).toMatchObject({
      ok: false,
      error: { class: "resource-limit" },
    });
    const manyBytes = Array.from({ length: 70 }, (_, index) => ({
      id: 2147483649 + index,
      name: `bytes-${index}`,
      valueType: { kind: "bytes" as const, maxBytes: 4096 },
      initialValue: { kind: "bytes" as const, value: Array.from({ length: 4096 }, () => 1) },
    }));
    expect(
      registry.register({
        properties: manyBytes,
        extensionRanges: [{ start: 2147483649, end: 2147483718 }],
      }),
    ).toMatchObject({ ok: false, error: { class: "resource-limit" } });
    expect(reads).toBe(0);
    expect(calls).toBe(0);
  });
});

function sparseStops(): unknown[] {
  const stops: unknown[] = [];
  stops.length = 1;
  return stops;
}

function capturedGradient(input: StyleRegistryRegistrationInput | undefined): StyleInitialGradient {
  const value = input?.properties?.[0]?.initialValue;
  if (value?.kind !== "gradient" || value.value === null) throw new Error("capture missing");
  return value.value;
}

function capturedObjectColor(value: StyleInitialGradient): Exclude<StyleSemanticColor, string> {
  const color = value.stops[0]?.color;
  if (color === undefined || typeof color === "string") throw new Error("color missing");
  return color;
}
