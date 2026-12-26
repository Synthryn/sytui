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
      keys: [{ key: String.fromCodePoint(0x4e00 + index), modifiers: [] }],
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

const press = (node: number) => ({
  id: `press.${node}`,
  title: `Cell ${node}`,
  source: "focused-component" as const,
  targetId: BigInt(node),
  keyboardRoutes: [{ keys: [{ key: "Enter" }] }, { keys: [{ key: "Space" }] }],
  pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
});

describe("press routes of per-node commands", () => {
  it("count against the binding limit once, however many nodes take them", () => {
    const registry = new CommandRegistry({ maxBindings: 4 });
    const nodes = Array.from({ length: 100 }, (_, index) => press(index + 1));
    expect(registry.replace(nodes)).toEqual({ ok: true, value: true });
    for (let node = 1; node < 100; node += 1) registry.unregister(`press.${node}`);
    // The last holder still counts, so one more binding fits and a second does not.
    expect(registry.register(commandWithBindings("app.one", 1))).toMatchObject({ ok: true });
    expect(registry.register({ ...commandWithBindings("app.two", 1), title: "Two" })).toMatchObject(
      {
        ok: false,
        error: { received: ['5 bindings, over the limit of 4, at "Two"'] },
      },
    );
  });
});
