import { describe, expect, it } from "vitest";
import type { ContractResult, SceneSnapshot } from "@sytui/spec";

import {
  Text,
  View,
  actionIdForKey,
  actionPointerForInvocation,
  createActionRegistry,
  jsx,
  lowerSemanticTree,
  type UIActionContext,
  type UIActionInput,
  type UIActionRegistrationLease,
  type UIActionRegistry,
  type UIActionResult,
} from "../src/index.ts";

function requireScene(result: ContractResult<SceneSnapshot>): SceneSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireButton(scene: SceneSnapshot): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.props.kind === "view");
  if (node === undefined) throw new Error("projected button node is missing");
  return node;
}

function requireLink(scene: SceneSnapshot): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === "link");
  if (node === undefined) throw new Error("projected link node is missing");
  return node;
}

function actionScene(
  bindings: readonly {
    readonly commandId: string;
    readonly keyboardRoutes?: readonly { readonly keys: readonly string[] }[];
    readonly pointerRoutes?: readonly {
      readonly gesture: "activate" | "context" | "drag" | "scroll";
      readonly button?: "auxiliary" | "primary" | "secondary" | null;
    }[];
  }[],
): SceneSnapshot {
  return requireScene(
    lowerSemanticTree(jsx(View, { id: "action", bindings }), {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 20, rows: 4 },
    }),
  );
}

function requireLease(
  result: UIActionResult<UIActionRegistrationLease>,
): UIActionRegistrationLease {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function invokeUntrustedRegister(
  registry: UIActionRegistry,
  commandId: unknown,
  handler: unknown,
): UIActionResult<null> {
  // @ts-expect-error These values intentionally cross the untrusted JS boundary.
  return registry.register(commandId, handler);
}

function invokeUntrustedRegisterLease(
  registry: UIActionRegistry,
  commandId: unknown,
  handler: unknown,
): UIActionResult<UIActionRegistrationLease> {
  // @ts-expect-error These values intentionally cross the untrusted JS boundary.
  return registry.registerLease(commandId, handler);
}

describe("SyTUI action registry", () => {
  it.each([
    null,
    [],
    Object.freeze({
      toString(): string {
        throw new Error("command ID was coerced");
      },
    }),
    Symbol("action.command"),
  ])("fails closed for hostile command IDs in register: %j", (commandId) => {
    const registry = createActionRegistry({ maxHandlers: 1 });
    const result = invokeUntrustedRegister(registry, commandId, () => undefined);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "action-invalid-input", operation: "action.register" },
    });
    expect(registry.register("valid.command", () => undefined)).toMatchObject({ ok: true });
  });

  it.each([null, [], Object.freeze({}), Symbol("action.handler")])(
    "fails closed for non-function handlers in register: %j",
    (handler) => {
      const registry = createActionRegistry({ maxHandlers: 1 });
      const result = invokeUntrustedRegister(registry, "valid.command", handler);

      expect(result).toMatchObject({
        ok: false,
        error: { code: "action-invalid-input", operation: "action.register" },
      });
      expect(registry.register("valid.command", () => undefined)).toMatchObject({ ok: true });
    },
  );

  it.each([
    null,
    [],
    Object.freeze({
      toString(): string {
        throw new Error("command ID was coerced");
      },
    }),
    Symbol("action.command"),
  ])("fails closed for hostile command IDs in registerLease: %j", (commandId) => {
    const registry = createActionRegistry({ maxHandlers: 1, maxLeases: 1 });
    const result = invokeUntrustedRegisterLease(registry, commandId, () => undefined);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "action-invalid-input", operation: "action.register" },
    });
    expect(requireLease(registry.registerLease("valid.command", () => undefined)).release()).toBe(
      true,
    );
  });

  it.each([null, [], Object.freeze({}), Symbol("action.handler")])(
    "fails closed for non-function handlers in registerLease: %j",
    (handler) => {
      const registry = createActionRegistry({ maxHandlers: 1, maxLeases: 1 });
      const result = invokeUntrustedRegisterLease(registry, "valid.command", handler);

      expect(result).toMatchObject({
        ok: false,
        error: { code: "action-invalid-input", operation: "action.register" },
      });
      expect(requireLease(registry.registerLease("valid.command", () => undefined)).release()).toBe(
        true,
      );
    },
  );

  it("rejects invalid lease registrations and enforces both registry bounds", () => {
    expect(() => createActionRegistry({ maxLeases: 0 })).toThrow(
      "lease limit must be a positive bounded integer",
    );
    expect(() => createActionRegistry({ maxLeases: Number.MAX_SAFE_INTEGER + 1 })).toThrow(
      "lease limit must be a positive bounded integer",
    );

    const invalid = createActionRegistry({ maxHandlers: 1, maxLeases: 1 });
    expect(invalid.registerLease("", () => undefined)).toMatchObject({
      ok: false,
      error: { code: "action-invalid-input" },
    });
    expect(invalid.register("existing", () => undefined)).toMatchObject({ ok: true });
    expect(invalid.registerLease("another", () => undefined)).toMatchObject({
      ok: false,
      error: { code: "action-limit-exceeded" },
    });
    const lease = requireLease(invalid.registerLease("existing", () => undefined));
    expect(invalid.registerLease("existing", () => undefined)).toMatchObject({
      ok: false,
      error: { code: "action-limit-exceeded" },
    });
    expect(lease.release()).toBe(true);
    expect(requireLease(invalid.registerLease("existing", () => undefined)).release()).toBe(true);
  });

  it.each([
    ["first then second", ["first", "second"] as const, ["second", "external"] as const],
    ["second then first", ["second", "first"] as const, ["first", "external"] as const],
  ])(
    "releases layered leases in %s without losing the external handler",
    async (_label, order, expected) => {
      const scene = actionScene([{ commandId: "shared.command" }]);
      const node = requireButton(scene);
      const calls: string[] = [];
      const registry = createActionRegistry();
      expect(
        registry.register("shared.command", () => {
          calls.push("external");
        }),
      ).toMatchObject({ ok: true });
      const first = requireLease(
        registry.registerLease("shared.command", () => {
          calls.push("first");
        }),
      );
      const second = requireLease(
        registry.registerLease("shared.command", () => {
          calls.push("second");
        }),
      );

      const leases = { first, second };
      expect(leases[order[0]].release()).toBe(true);
      await registry.dispatch(scene, node.id, {
        kind: "programmatic",
        commandId: "shared.command",
      });
      expect(calls).toEqual([expected[0]]);
      expect(leases[order[1]].release()).toBe(true);
      await registry.dispatch(scene, node.id, {
        kind: "programmatic",
        commandId: "shared.command",
      });
      expect(calls).toEqual(expected);
    },
  );

  it("preserves a newer external replacement and makes token release idempotent", async () => {
    const scene = actionScene([{ commandId: "shared.command" }]);
    const node = requireButton(scene);
    const calls: string[] = [];
    const registry = createActionRegistry();
    expect(
      registry.register("shared.command", () => {
        calls.push("before");
      }),
    ).toMatchObject({ ok: true });
    const lease = requireLease(
      registry.registerLease("shared.command", () => {
        calls.push("lease");
      }),
    );
    expect(
      registry.register("shared.command", () => {
        calls.push("after");
      }),
    ).toMatchObject({ ok: true });

    expect(lease.release()).toBe(true);
    expect(lease.release()).toBe(false);
    await registry.dispatch(scene, node.id, {
      kind: "programmatic",
      commandId: "shared.command",
    });
    expect(calls).toEqual(["after"]);
  });

  it("bounds active lease chains without retaining released owners", () => {
    const registry = createActionRegistry({ maxLeases: 2 });
    const first = requireLease(registry.registerLease("shared.first", () => undefined));
    const second = requireLease(registry.registerLease("shared.first", () => undefined));
    expect(registry.registerLease("shared.first", () => undefined)).toMatchObject({
      ok: false,
      error: { code: "action-limit-exceeded" },
    });

    expect(first.release()).toBe(true);
    expect(requireLease(registry.registerLease("shared.first", () => undefined)).release()).toBe(
      true,
    );
    expect(second.release()).toBe(true);
  });

  it("keeps an in-flight async dispatch independent from lease teardown", async () => {
    const scene = actionScene([{ commandId: "async.command" }]);
    const node = requireButton(scene);
    let resolveGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      resolveGate = resolve;
    });
    let started = false;
    const calls: string[] = [];
    const registry = createActionRegistry();
    const lease = requireLease(
      registry.registerLease("async.command", async () => {
        started = true;
        await gate;
        calls.push("lease");
      }),
    );
    const dispatch = registry.dispatch(scene, node.id, {
      kind: "programmatic",
      commandId: "async.command",
    });
    await Promise.resolve();
    expect(started).toBe(true);
    expect(lease.release()).toBe(true);
    expect(
      registry.register("async.command", () => {
        calls.push("external");
      }),
    ).toMatchObject({ ok: true });
    resolveGate?.();
    await expect(dispatch).resolves.toMatchObject({ ok: true });
    await registry.dispatch(scene, node.id, {
      kind: "programmatic",
      commandId: "async.command",
    });
    expect(calls).toEqual(["lease", "external"]);
  });

  it("redacts a throwing error-name getter from handler failures", async () => {
    const scene = actionScene([{ commandId: "hostile.command" }]);
    const node = requireButton(scene);
    const cause = new Error("handler failed");
    Object.defineProperty(cause, "name", {
      configurable: true,
      get(): string {
        throw new Error("name getter must not run");
      },
    });
    const registry = createActionRegistry();
    expect(
      registry.register("hostile.command", () => {
        throw cause;
      }),
    ).toMatchObject({ ok: true });

    await expect(
      registry.dispatch(scene, node.id, {
        kind: "programmatic",
        commandId: "hostile.command",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-handler-failed" } });
  });

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_VALUE,
    Number.MAX_SAFE_INTEGER + 1,
    Number.MIN_SAFE_INTEGER - 1,
  ])("rejects a non-finite or unsafe numeric action key %j", (actionKey) => {
    const result = lowerSemanticTree(
      jsx(View, { bindings: [{ actionKey, commandId: "item.open" }] }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 4 },
      },
    );

    expect(result.ok).toBe(false);
    expect(() => actionIdForKey("node", actionKey)).toThrow("must be a bounded UI key");
  });

  it("lets an explicit action ID ignore a malformed action key", () => {
    const scene = requireScene(
      lowerSemanticTree(
        jsx(View, {
          bindings: [{ actionId: "42", actionKey: Number.NaN, commandId: "item.open" }],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 4 },
        },
      ),
    );

    expect(requireButton(scene).bindings[0]?.actionId).toBe("42");
  });

  it("normalizes pointer samples into immutable action metadata", () => {
    const pointer = actionPointerForInvocation({
      column: 14,
      contactCount: 1,
      contactPolicy: "single-primary",
      deltaColumn: 2,
      deltaRow: -1,
      device: "mouse",
      isPrimary: true,
      modifiers: ["control", "meta"],
      phase: "move",
      pointerId: 9,
      row: 2,
    });

    expect(pointer).toEqual({
      contactCount: 1,
      contactPolicy: "single-primary",
      device: "mouse",
      dx: 2,
      dy: -1,
      isPrimary: true,
      modifiers: ["control", "meta"],
      phase: "move",
      pointerId: 9,
      x: 14,
      y: 2,
    });
    expect(Object.isFrozen(pointer)).toBe(true);
    expect(Object.isFrozen(pointer?.modifiers)).toBe(true);
  });

  it("preserves an explicit empty pointer route list", () => {
    const scene = actionScene([
      {
        commandId: "keyboard-only",
        keyboardRoutes: [{ keys: ["Enter"] }],
        pointerRoutes: [],
      },
    ]);
    const node = requireButton(scene);
    expect(node.bindings).toEqual([
      expect.objectContaining({
        commandId: "keyboard-only",
        pointerRoutes: [],
      }),
    ]);
  });

  it("carries immutable validated link metadata to the app-owned handler", async () => {
    const display = "read the docs";
    const scene = requireScene(
      lowerSemanticTree(
        jsx(Text, {
          id: "docs-link",
          text: display,
          semantics: { role: "link", name: display, value: "https://example.test/docs" },
          bindings: [
            {
              commandId: "markdown.open-link",
              keyboardRoutes: [{ keys: ["Enter"] }],
              pointerRoutes: [{ gesture: "activate", button: "primary" }],
            },
          ],
        }),
        {
          sessionGeneration: 1n,
          revision: 4n,
          baseRevision: 3n,
          viewport: { columns: 20, rows: 4 },
        },
      ),
    );
    const node = requireLink(scene);
    let received: UIActionContext | undefined;
    const registry = createActionRegistry();
    registry.register("markdown.open-link", (context) => {
      received = context;
    });

    const result = await registry.dispatch(scene, node.id, {
      kind: "pointer",
      gesture: "activate",
      button: "primary",
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        link: { display, uri: "https://example.test/docs" },
      },
    });
    expect(received?.link).toEqual({ display, uri: "https://example.test/docs" });
    expect(Object.isFrozen(received)).toBe(true);
    expect(Object.isFrozen(received?.link)).toBe(true);
  });

  it.each([
    ["credential URL", "https://user:password@example.test/docs", "docs"],
    ["control URL", `https://example.test/docs${String.fromCharCode(0x1b)}`, "docs"],
    ["control display", "https://example.test/docs", `docs${String.fromCharCode(0x1b)}`],
  ])("rejects malformed or unsafe link metadata: %s", async (_label, uri, display) => {
    const scene = requireScene(
      lowerSemanticTree(
        jsx(Text, {
          id: "unsafe-link",
          text: display,
          semantics: { role: "link", name: display, value: uri },
          bindings: [{ commandId: "markdown.open-link" }],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 4 },
        },
      ),
    );
    const node = requireLink(scene);
    let called = false;
    const registry = createActionRegistry();
    registry.register("markdown.open-link", () => {
      called = true;
    });

    await expect(
      registry.dispatch(scene, node.id, { kind: "programmatic", commandId: "markdown.open-link" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-invalid-input" } });
    expect(called).toBe(false);
  });

  it("resolves keyboard and pointer routes to one registered handler", async () => {
    const scene = requireScene(
      lowerSemanticTree(
        jsx(View, {
          id: "save",
          semantics: { role: "button", name: "Save" },
          bindings: [
            {
              commandId: "document.save",
              keyboardRoutes: [{ keys: ["Enter"] }],
              pointerRoutes: [{ gesture: "activate", button: "primary" }],
            },
          ],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 4 },
        },
      ),
    );
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    expect(
      registry.register("document.save", (context) => {
        calls.push(context);
      }),
    ).toMatchObject({ ok: true });

    await registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" });
    await registry.dispatch(scene, node.id, {
      kind: "pointer",
      gesture: "activate",
      button: "primary",
    });

    expect(calls.map((call) => call.inputRoute)).toEqual(["keyboard", "pointer"]);
    expect(calls.map((call) => call.commandId)).toEqual(["document.save", "document.save"]);
  });

  it("fails closed for disabled nodes and bindings on every input route", async () => {
    const commandId = "dangerous.delete";
    const inputs: readonly UIActionInput[] = [
      { kind: "keyboard", key: "Enter" },
      { kind: "pointer", gesture: "activate", button: "primary" },
      { kind: "programmatic", commandId },
    ];
    const scenarios = [
      {
        element: jsx(View, {
          id: "style-disabled",
          style: { interaction: { disabled: true } },
          bindings: [{ commandId }],
        }),
      },
      {
        element: jsx(View, {
          id: "semantic-disabled",
          semantics: { role: "button", state: { disabled: true } },
          bindings: [{ commandId }],
        }),
      },
      {
        element: jsx(View, {
          id: "class-disabled",
          className: "disabled",
          bindings: [{ commandId }],
        }),
      },
      {
        element: jsx(View, {
          id: "binding-disabled",
          bindings: [{ commandId, disabled: true }],
        }),
      },
    ] as const;
    let calls = 0;
    const registry = createActionRegistry();
    expect(
      registry.register(commandId, () => {
        calls += 1;
      }),
    ).toMatchObject({ ok: true });

    for (const scenario of scenarios) {
      const scene = requireScene(
        lowerSemanticTree(scenario.element, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 4 },
        }),
      );
      const node = requireButton(scene);
      for (const input of inputs) {
        await expect(registry.dispatch(scene, node.id, input)).resolves.toMatchObject({
          ok: false,
          error: { code: "action-disabled", operation: "action.dispatch", redacted: true },
        });
      }
    }
    expect(calls).toBe(0);
  });

  it("fails closed when a binding has no registered handler", async () => {
    const scene = requireScene(
      lowerSemanticTree(
        jsx(View, {
          id: "save",
          bindings: [{ commandId: "document.save" }],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 4 },
        },
      ),
    );
    const node = requireButton(scene);
    const result = await createActionRegistry().dispatch(scene, node.id, {
      kind: "programmatic",
      commandId: "document.save",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "action-handler-missing" } });
  });

  it("matches core key aliases for Enter and arrows", async () => {
    const scene = actionScene([
      {
        commandId: "navigation.next",
        keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["Enter"] }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("navigation.next", (context) => {
      calls.push(context);
    });

    await registry.dispatch(scene, node.id, { kind: "keyboard", key: "down" });
    await registry.dispatch(scene, node.id, { kind: "keyboard", key: "enter" });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.sequence).toEqual([{ key: "down", modifiers: [] }]);
    expect(calls[1]?.sequence).toEqual([{ key: "enter", modifiers: [] }]);
  });

  it("normalizes control and shift modifiers before matching", async () => {
    const scene = actionScene([
      {
        commandId: "navigation.jump",
        keyboardRoutes: [{ keys: ["Ctrl+Shift+ArrowDown"] }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("navigation.jump", (context) => {
      calls.push(context);
    });

    await registry.dispatch(scene, node.id, {
      kind: "keyboard",
      key: "down",
      modifiers: ["shift", "control"],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.sequence).toEqual([{ key: "down", modifiers: ["control", "shift"] }]);
  });

  it("matches bounded composite key sequences", async () => {
    const scene = actionScene([
      {
        commandId: "palette.open",
        keyboardRoutes: [{ keys: ["Control+K", "P"] }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("palette.open", (context) => {
      calls.push(context);
    });

    await registry.dispatch(scene, node.id, {
      kind: "keyboard",
      sequence: [{ key: "k", modifiers: ["control"] }, { key: "p" }],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.sequence).toEqual([
      { key: "k", modifiers: ["control"] },
      { key: "p", modifiers: [] },
    ]);
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "keyboard",
        sequence: [{ key: "k", modifiers: ["control"] }],
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-not-found" } });
  });

  it("keeps direct and terminal-shaped key dispatch equivalent", async () => {
    const scene = actionScene([
      {
        commandId: "document.save",
        keyboardRoutes: [{ keys: ["Ctrl+S"] }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("document.save", (context) => {
      calls.push(context);
    });

    const direct = await registry.dispatch(scene, node.id, {
      kind: "keyboard",
      key: "Ctrl+S",
    });
    const terminal = await registry.dispatch(scene, node.id, {
      kind: "keyboard",
      key: "s",
      modifiers: ["control"],
    });

    expect(direct).toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    expect(terminal).toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    expect(calls).toHaveLength(2);
  });

  it("matches pointer routes by gesture and button", async () => {
    const scene = actionScene([
      {
        commandId: "menu.open",
        pointerRoutes: [
          { gesture: "context", button: "secondary" },
          { gesture: "activate", button: null },
        ],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("menu.open", (context) => {
      calls.push(context);
    });

    await registry.dispatch(scene, node.id, {
      kind: "pointer",
      gesture: "context",
      button: "secondary",
    });
    await registry.dispatch(scene, node.id, {
      kind: "pointer",
      gesture: "activate",
      button: "auxiliary",
    });

    expect(calls.map((call) => [call.gesture, call.button])).toEqual([
      ["context", "secondary"],
      ["activate", "auxiliary"],
    ]);
  });

  it("preserves bounded pointer metadata for controller adapters", async () => {
    const scene = actionScene([
      {
        commandId: "list.scroll",
        pointerRoutes: [{ gesture: "scroll", button: null }],
      },
    ]);
    const node = requireButton(scene);
    let received: UIActionContext | undefined;
    const registry = createActionRegistry();
    registry.register("list.scroll", (context) => {
      received = context;
    });

    const result = await registry.dispatch(scene, node.id, {
      kind: "pointer",
      gesture: "scroll",
      button: null,
      pointer: {
        phase: "wheel",
        x: 4,
        y: 2,
        dx: 0,
        dy: -3,
        deltaColumn: 0,
        deltaRow: -3,
        axis: "vertical",
        modifiers: [],
        wheel: {
          axis: "vertical",
          direction: "up",
          delta: -3,
          deltaColumn: 0,
          deltaRow: -3,
        },
      },
    });

    expect(result).toMatchObject({ ok: true });
    expect(received?.pointer?.wheel).toEqual({
      axis: "vertical",
      direction: "up",
      delta: -3,
      deltaColumn: 0,
      deltaRow: -3,
    });
    expect(received?.pointer?.dy).toBe(-3);
  });

  it("keeps explicit empty keyboard routes pointer-only", async () => {
    const scene = actionScene([
      {
        commandId: "document.scroll",
        keyboardRoutes: [],
        pointerRoutes: [{ gesture: "scroll", button: null }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("document.scroll", (context) => {
      calls.push(context);
    });

    expect(node.bindings).toEqual([
      expect.objectContaining({
        commandId: "document.scroll",
        keyboardRoutes: [],
        pointerRoutes: [{ gesture: "scroll", button: null }],
      }),
    ]);
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-not-found" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "scroll",
        button: null,
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });
    expect(calls).toHaveLength(1);
  });

  it("keeps Enter as the default only when keyboard routes are omitted", () => {
    const scene = actionScene([{ commandId: "document.focus" }]);
    const node = requireButton(scene);
    expect(node.bindings).toEqual([
      expect.objectContaining({
        commandId: "document.focus",
        keyboardRoutes: [{ keys: ["Enter"] }],
      }),
    ]);
  });
});
