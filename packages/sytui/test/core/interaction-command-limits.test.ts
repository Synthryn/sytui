import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import {
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
} from "../../src/core/interaction-shared.ts";

function commandDefinition(id: string) {
  return { id, title: id, source: "application" as const };
}

function commandWithBindings(id: string, count: number) {
  return {
    ...commandDefinition(id),
    keyboardRoutes: Array.from({ length: count }, (_, index) => ({
      keys: [{ key: `limit-key-${index}`, modifiers: [] }],
    })),
  };
}

const commandLimitCases = [
  ["NaN", Number.NaN, MAX_INTERACTION_COMMANDS],
  ["Infinity", Number.POSITIVE_INFINITY, MAX_INTERACTION_COMMANDS],
  ["negative", -1, 1],
] as const;

const bindingLimitCases = [
  ["NaN", Number.NaN, MAX_INTERACTION_BINDINGS],
  ["Infinity", Number.POSITIVE_INFINITY, MAX_INTERACTION_BINDINGS],
  ["negative", -1, 1],
] as const;

describe("CommandRegistry numeric limits", () => {
  it.each(commandLimitCases)(
    "normalizes hostile %s command limits for registration and replacement",
    (_label, value, expected) => {
      const registry = new CommandRegistry({ maxCommands: value });
      expect(registry.limits.maxCommands).toBe(expected);
      expect(Number.isSafeInteger(registry.limits.maxCommands)).toBe(true);
      expect(registry.register(commandDefinition("limit.first")).ok).toBe(true);
      expect(registry.replace([commandDefinition("limit.second")])).toEqual({
        ok: true,
        value: true,
      });
    },
  );

  it("enforces the normalized minimum command limit during registration and replacement", () => {
    const registry = new CommandRegistry({ maxCommands: -1 });
    const first = commandDefinition("limit.first");
    const second = commandDefinition("limit.second");
    expect(registry.register(first)).toMatchObject({ ok: true });
    expect(registry.register(second)).toMatchObject({
      ok: false,
      error: { code: "interaction-limit-exceeded" },
    });
    expect(registry.replace([first, second])).toMatchObject({
      ok: false,
      error: { code: "interaction-limit-exceeded" },
    });
    expect(registry.size).toBe(1);
  });

  it.each(bindingLimitCases)(
    "normalizes hostile %s binding limits for registration and replacement",
    (_label, value, expected) => {
      const registry = new CommandRegistry({
        maxCommands: MAX_INTERACTION_COMMANDS,
        maxBindings: value,
      });
      expect(registry.limits.maxBindings).toBe(expected);
      expect(Number.isSafeInteger(registry.limits.maxBindings)).toBe(true);
      const definition = commandWithBindings("limit.bindings", expected + 1);
      expect(registry.register(definition)).toMatchObject({
        ok: false,
        error: { code: "interaction-limit-exceeded" },
      });
      expect(registry.replace([definition])).toMatchObject({
        ok: false,
        error: { code: "interaction-limit-exceeded" },
      });
      expect(registry.size).toBe(0);
    },
  );
});
