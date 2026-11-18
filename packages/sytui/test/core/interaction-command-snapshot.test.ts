import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import type {
  CommandContext,
  CommandDefinition,
  KeyModifier,
} from "../../src/core/interaction-shared.ts";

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

function malformedSchemaDefinition(id: string, schema: unknown): CommandDefinition {
  const definition = { id, title: id, source: "application" } satisfies CommandDefinition;
  Object.defineProperty(definition, "argumentSchema", { value: schema, enumerable: true });
  return definition;
}

/** The queues hold the same last value for every later read. */
function nextRead<T>(queue: T[]): T {
  const [first] = queue;
  if (first === undefined) throw new Error("read queue exhausted");
  queue.shift();
  return first;
}

describe("CommandRegistry definition snapshots", () => {
  it("isolates nested definitions until an explicit replace and preserves callback and key semantics", () => {
    const stroke: { key: string; modifiers: KeyModifier[] } = {
      key: "ArrowDown",
      modifiers: ["control"],
    };
    const keyboardRoute: { keys: { key: string; modifiers?: KeyModifier[] }[] } = {
      keys: [stroke],
    };
    const argumentField: {
      name: string;
      kind: "string";
      required: boolean;
      enumValues: string[];
    } = {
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

  it("uses one capture of getter-backed routes and schemas for registration and dispatch", () => {
    const keyboardRouteA: NonNullable<CommandDefinition["keyboardRoutes"]> = [
      { keys: [{ key: "a" }] },
    ];
    const keyboardRouteB: NonNullable<CommandDefinition["keyboardRoutes"]> = [
      { keys: [{ key: "b" }] },
    ];
    const pointerRouteA: NonNullable<CommandDefinition["pointerRoutes"]> = [
      { gesture: "activate", button: "primary" },
    ];
    const pointerRouteB: NonNullable<CommandDefinition["pointerRoutes"]> = [
      { gesture: "context", button: "secondary" },
    ];
    const schemaA: NonNullable<CommandDefinition["argumentSchema"]> = {
      fields: [{ name: "first", kind: "string", required: false, enumValues: ["one"] }],
    };
    const schemaB: NonNullable<CommandDefinition["argumentSchema"]> = {
      fields: [{ name: "second", kind: "string", required: false, enumValues: ["two"] }],
    };
    const keyboardRoutesByRead = [keyboardRouteA, keyboardRouteB, keyboardRouteB];
    const pointerRoutesByRead = [pointerRouteA, pointerRouteB, pointerRouteB];
    const schemasByRead = [schemaA, schemaB, schemaB];
    let keyboardRouteReads = 0;
    let pointerRouteReads = 0;
    let schemaReads = 0;
    const definition = {
      id: "getter.routes",
      title: "Getter routes",
      source: "application",
      get keyboardRoutes() {
        keyboardRouteReads += 1;
        return nextRead(keyboardRoutesByRead);
      },
      get pointerRoutes() {
        pointerRouteReads += 1;
        return nextRead(pointerRoutesByRead);
      },
      get argumentSchema() {
        schemaReads += 1;
        return nextRead(schemasByRead);
      },
    } satisfies CommandDefinition;
    const registry = new CommandRegistry();

    expect(registry.register(definition).ok).toBe(true);
    expect(keyboardRouteReads).toBe(1);
    expect(pointerRouteReads).toBe(1);
    expect(schemaReads).toBe(1);
    expect(registry.get("getter.routes")?.keyboardRoutes).toEqual(keyboardRouteA);
    expect(registry.get("getter.routes")?.pointerRoutes).toEqual(pointerRouteA);
    expect(registry.get("getter.routes")?.argumentSchema).toEqual(schemaA);
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [{ key: "a" }] }, keyboardContext).ok,
    ).toBe(true);
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [{ key: "b" }] }, keyboardContext).ok,
    ).toBe(false);
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary" },
        { ...context, inputRoute: "pointer" },
      ).ok,
    ).toBe(true);
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "context", button: "secondary" },
        { ...context, inputRoute: "pointer" },
      ).ok,
    ).toBe(false);
    expect(
      registry.dispatch(
        { kind: "programmatic", commandId: "getter.routes", arguments: { first: "one" } },
        context,
      ).ok,
    ).toBe(true);
    expect(
      registry.dispatch(
        { kind: "programmatic", commandId: "getter.routes", arguments: { second: "two" } },
        context,
      ).ok,
    ).toBe(false);
    expect(keyboardRouteReads).toBe(1);
    expect(pointerRouteReads).toBe(1);
    expect(schemaReads).toBe(1);
  });

  it.each([
    ["non-array fields", "bad.fields", { fields: null }],
    [
      "non-iterable enum values",
      "bad.enum",
      { fields: [{ name: "mode", kind: "string", required: false, enumValues: 42 }] },
    ],
  ])("returns invalid results for %s before cloning", (_description, id, schema) => {
    const definition = malformedSchemaDefinition(id, schema);
    const registry = new CommandRegistry();
    expect(
      registry.register({ id: "stable.route", title: "Stable", source: "application" }).ok,
    ).toBe(true);
    const revision = registry.revision;

    expect(registry.register(definition)).toMatchObject({
      ok: false,
      error: { code: "interaction-command-invalid" },
    });
    expect(registry.replace([definition])).toMatchObject({
      ok: false,
      error: { code: "interaction-command-invalid" },
    });
    expect(registry.revision).toBe(revision);
    expect(registry.get("stable.route")?.title).toBe("Stable");
  });
});
