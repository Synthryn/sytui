import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { KeyboardRouter } from "../../src/core/interaction-keyboard.ts";
import type { CommandContext } from "../../src/core/interaction-shared.ts";

const context: CommandContext = {
  focusedNodeId: null,
  modalScopeId: null,
  selectedNodeIds: [],
  inputRoute: "pointer",
};

describe("SyTUI keyboard routing context", () => {
  it("evaluates keyboard predicates with a keyboard route context", () => {
    const registry = new CommandRegistry();
    let observedRoute: CommandContext["inputRoute"] | null = null;
    expect(
      registry.register({
        id: "ordinary.action",
        title: "ordinary action",
        source: "application",
        contextPredicate: (predicateContext) => {
          observedRoute = predicateContext.inputRoute;
          return predicateContext.inputRoute === "keyboard";
        },
        keyboardRoutes: [{ keys: [{ key: "a", modifiers: [] }] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(registry, new EventDispatcher()).dispatch(
      { kind: "keyboard", sequence: [{ key: "a", modifiers: [] }] },
      context,
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "ordinary.action" }, handled: true },
    });
    expect(observedRoute).toBe("keyboard");
  });
});
