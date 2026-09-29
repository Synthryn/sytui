import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../src/interaction-commands.ts";
import type { CommandContext, CommandDefinition } from "../src/interaction-shared.ts";

const context: CommandContext = {
  focusedNodeId: null,
  modalScopeId: null,
  selectedNodeIds: [],
  inputRoute: "programmatic",
};
const keyboardContext: CommandContext = { ...context, inputRoute: "keyboard" };
const contextPredicate = (value: CommandContext) => value.inputRoute !== "pointer";

function requireDefined<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("expected a registered command definition value");
  return value;
}

describe("CommandRegistry definition snapshots", () => {
  it("isolates nested definitions until an explicit replace and preserves callback and key semantics", () => {
    const stroke = { key: "ArrowDown", modifiers: ["control"] };
    const keyboardRoute = { keys: [stroke] };
    const argumentField = {
      name: "mode",
      kind: "string",
      required: false,
      enumValues: ["edit"],
    };
    const definition = {
      id: "editor.choose",
      title: "Choose mode",
      source: "application",
      contextPredicate,
      keyboardRoutes: [keyboardRoute],
      argumentSchema: { fields: [argumentField] },
    } satisfies CommandDefinition;
    const registry = new CommandRegistry();

    expect(registry.register(definition).ok).toBe(true);
    const registeredRevision = registry.revision;
    stroke.key = "left";
    stroke.modifiers.push("shift");
    argumentField.name = "renamed";
    argumentField.enumValues[0] = "view";
    keyboardRoute.keys.push({ key: "space" });

    const stored = registry.get("editor.choose");
    expect(stored?.contextPredicate).toBe(contextPredicate);
    expect(stored?.keyboardRoutes?.[0]?.keys).toEqual([
      { key: "ArrowDown", modifiers: ["control"] },
    ]);
    expect(stored?.argumentSchema?.fields).toEqual([
      { name: "mode", kind: "string", required: false, enumValues: ["edit"] },
    ]);
    expect(registry.revision).toBe(registeredRevision);
    expect(
      registry.dispatch(
        { kind: "keyboard", sequence: [{ key: "down", modifiers: ["control"] }] },
        keyboardContext,
      ),
    ).toMatchObject({ ok: true, value: { commandId: "editor.choose", key: "down" } });
    expect(
      registry.dispatch(
        { kind: "programmatic", commandId: "editor.choose", arguments: { mode: "edit" } },
        context,
      ).ok,
    ).toBe(true);

    const fetched = requireDefined(registry.get("editor.choose"));
    Reflect.set(requireDefined(fetched.keyboardRoutes?.[0]?.keys?.[0]), "key", "left");
    const listed = requireDefined(registry.list()[0]);
    const listedField = requireDefined(listed.argumentSchema?.fields[0]);
    Reflect.set(listedField, "name", "listed");
    Reflect.set(requireDefined(listedField.enumValues), "0", "listed");
    expect(registry.get("editor.choose")?.keyboardRoutes?.[0]?.keys?.[0]?.key).toBe("ArrowDown");
    expect(registry.get("editor.choose")?.argumentSchema?.fields[0]?.name).toBe("mode");
    expect(registry.revision).toBe(registeredRevision);

    expect(registry.replace([definition])).toEqual({ ok: true, value: true });
    expect(registry.revision).toBe(registeredRevision + 1);
    expect(registry.get("editor.choose")?.contextPredicate).toBe(contextPredicate);
    expect(registry.get("editor.choose")?.keyboardRoutes?.[0]?.keys?.[0]?.key).toBe("left");
    expect(
      registry.dispatch(
        {
          kind: "keyboard",
          sequence: [{ key: "left", modifiers: ["control", "shift"] }, { key: "space" }],
        },
        keyboardContext,
      ).ok,
    ).toBe(true);
    expect(
      registry.dispatch(
        {
          kind: "programmatic",
          commandId: "editor.choose",
          arguments: { renamed: "view" },
        },
        context,
      ).ok,
    ).toBe(true);
  });
});
