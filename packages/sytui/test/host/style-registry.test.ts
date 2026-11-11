import { describe, expect, it } from "vitest";

import { createNativeStyleRegistry, nativeStyleRegistry } from "../../src/host/index.ts";

describe("native StyleIR registry adapter", () => {
  it("keeps only the typed register operation on the private handle", () => {
    const calls: unknown[] = [];
    const raw = {
      register(input: unknown): unknown {
        calls.push(input);
        return { accepted: true };
      },
    };
    const adapter = nativeStyleRegistry(raw);
    const input = { namespace: "plugin.styles" };

    expect(adapter.register(input)).toEqual({ accepted: true });
    expect(calls).toEqual([input]);
    expect(Object.isFrozen(adapter)).toBe(true);
  });

  it("rejects a native value without the registry admission method", () => {
    expect(() => nativeStyleRegistry({})).toThrow(/invalid shape/u);
  });

  it("rejects legacy context identities and admits current value kinds natively", () => {
    const registry = createNativeStyleRegistry({
      namespace: "plugin.styles",
      runtimeVersion: "22.22.1",
    });
    const legacy = registry.register({ namespace: "plugin.styles", revision: "0.1" });
    expect(legacy).toMatchObject({ ok: false, error: { class: "contract-mismatch" } });

    const current = registry.register({
      extensionRanges: [{ start: 2_147_483_649, end: 2_147_483_650 }],
      properties: [
        {
          id: 2_147_483_649,
          name: "payload",
          valueType: { kind: "bytes", maxBytes: 16 },
          initialValue: { kind: "bytes", value: [1, 2, 3] },
        },
        {
          id: 2_147_483_650,
          name: "mode",
          valueType: { kind: "enum", values: ["closed", "open"] },
          initialValue: { kind: "enum", value: "open" },
        },
      ],
    });
    expect(current).toMatchObject({
      ok: true,
      value: {
        extensionContractId: "sytui.style-extensions",
        registryContractId: "sytui.style-registry",
        properties: [
          { initialValue: { kind: "bytes", value: [1, 2, 3] } },
          { initialValue: { kind: "enum", value: "open" } },
        ],
      },
    });
  });
});
