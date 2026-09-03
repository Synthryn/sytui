import { describe, expect, it } from "vitest";

import { nativeStyleRegistry } from "../src/index.ts";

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
});
