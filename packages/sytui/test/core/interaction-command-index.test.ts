import { describe, expect, it, vi } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import type { CommandDefinition } from "../../src/core/interaction-shared.ts";
import { DEEP_FROZEN } from "../../src/core/interaction-prepared-private.ts";

function keyed(id: string, key: string, source: CommandDefinition["source"] = "application") {
  return { id, title: id, source, keyboardRoutes: [{ keys: [{ key, modifiers: [] }] }] };
}

function press(id: string) {
  return {
    id,
    title: id,
    source: "application" as const,
    pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
    targetId: BigInt(id.slice(6)),
  };
}

describe("CommandRegistry signature index", () => {
  it("registers 2,000 keyed commands without comparing them to each other", () => {
    const registry = new CommandRegistry();
    const definitions = Array.from({ length: 2_000 }, (_, index) =>
      keyed(`item.${index}`, String.fromCodePoint(0x4e00 + index)),
    );
    // Each command compared against a new one costs `includes` calls: scanning all of them is millions.
    const compared = vi.spyOn(Array.prototype, "includes");
    expect(registry.replace(definitions)).toEqual({ ok: true, value: true });
    expect(compared.mock.calls.length).toBeLessThan(2 * definitions.length);
    expect(registry.size).toBe(2_000);
  });

  it("registers 2,000 targeted pointer commands without overlap conflicts", () => {
    const registry = new CommandRegistry();
    const definitions = Array.from({ length: 2_000 }, (_, index) => press(`press.${index}`));
    const compared = vi.spyOn(Array.prototype, "includes");
    expect(registry.replace(definitions).ok).toBe(true);
    expect(compared.mock.calls.length).toBeLessThan(2 * definitions.length);
    expect(registry.diagnostics()).toEqual([]);
  });

  it("skips an identical deeply frozen replacement and bumps the revision for a changed one", () => {
    const registry = new CommandRegistry();
    const frozen = Object.freeze([keyed("a", "a"), keyed("b", "b")]);
    // The registry trusts only arrays the host vouched for as frozen all the way down.
    DEEP_FROZEN.add(frozen);
    expect(registry.replace(frozen).ok).toBe(true);
    const revision = registry.revision;
    expect(registry.replace(frozen).ok).toBe(true);
    expect(registry.revision).toBe(revision);
    expect(registry.replace([keyed("a", "a")]).ok).toBe(true);
    expect(registry.revision).toBeGreaterThan(revision);
    expect(registry.size).toBe(1);
  });

  it("never skips a mutable array that may have changed", () => {
    const registry = new CommandRegistry();
    const definitions = [keyed("a", "a")];
    expect(registry.replace(definitions).ok).toBe(true);
    definitions.push(keyed("b", "b"));
    expect(registry.replace(definitions).ok).toBe(true);
    expect(registry.size).toBe(2);
  });

  it("detects equal and prefix key conflicts, and clears them on unregister", () => {
    const registry = new CommandRegistry();
    expect(registry.register(keyed("low", "g", "application")).ok).toBe(true);
    expect(registry.register(keyed("high", "g", "explicit-user")).ok).toBe(true);
    expect(registry.register(keyed("same", "g", "explicit-user")).ok).toBe(false);
    expect(registry.diagnostics()).toHaveLength(1);
    expect(registry.unregister("high").ok).toBe(true);
    expect(registry.diagnostics()).toEqual([]);
    expect(registry.register(keyed("again", "g", "explicit-user")).ok).toBe(true);
    expect(registry.diagnostics()).toHaveLength(1);
  });

  it("enforces the binding limit from the running count across unregister", () => {
    const registry = new CommandRegistry({ maxBindings: 2 });
    expect(registry.register(keyed("a", "a")).ok).toBe(true);
    expect(registry.register(keyed("b", "b")).ok).toBe(true);
    expect(registry.register(keyed("c", "c"))).toMatchObject({
      ok: false,
      error: { code: "interaction-limit-exceeded" },
    });
    expect(registry.unregister("a").ok).toBe(true);
    expect(registry.register(keyed("c", "c")).ok).toBe(true);
  });
});
