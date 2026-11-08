import { execFileSync } from "node:child_process";
import {
  createElement,
  startTransition,
  StrictMode,
  Suspense,
  use,
  useEffect,
  useState,
  type ReactElement,
} from "react";
import { describe, expect, it, vi } from "vitest";
import {
  createActionRegistry,
  lowerSemanticTreeWithMetadata,
  semanticArtifactsForScene,
  type UIElement,
} from "@sytui/jsx";
import {
  ReactAdapterError,
  createRoot,
  useSyncExternalStore,
  type UIActionContext,
} from "@sytui/react";
import { DEFAULT_THEME } from "../../sytui-core/src/index.ts";
import { TextInputController } from "../../sytui-controllers/src/text-input.ts";

function textContent(element: UIElement): string {
  if (element.kind === "text")
    return typeof element.props.text === "string" ? element.props.text : "";
  return element.children.map(textContent).join("");
}

function project(root: ReturnType<typeof createRoot>) {
  const projected = lowerSemanticTreeWithMetadata(root.snapshot.element, {
    baseRevision: null,
    focusedNodeId: 1n,
    revision: root.snapshot.revision,
    sessionGeneration: 1n,
    viewport: { columns: 20, rows: 4 },
  });
  if (!projected.ok) throw new Error(projected.error.code);
  const artifacts = semanticArtifactsForScene(
    projected.value.scene,
    1n,
    projected.value.syntheticNodeIds,
  );
  if (!artifacts.ok) throw new Error(artifacts.error.code);
  return { artifacts: artifacts.value, scene: projected.value.scene };
}

function nestedViews(depth: number): ReactElement {
  if (depth < 1) throw new Error("depth must be positive");
  let child: ReactElement = <view />;
  for (let level = 1; level < depth; level += 1) {
    child = <view key={String(level)}>{child}</view>;
  }
  return child;
}

function runViewTransitionChild(mode: "development" | "production"): string {
  const adapterUrl = new URL("../dist/index.js", import.meta.url).href;
  const script = `
    import { ViewTransition, startTransition, useState } from "react";
    import React from "react";
    import { createRoot } from ${JSON.stringify(adapterUrl)};

    const failures = [];
    console.warn = (...args) => failures.push("console.warn:" + args.join(" "));
    console.error = (...args) => failures.push("console.error:" + args.join(" "));
    process.stderr.write = (...args) => {
      const chunk = args[0];
      if (String(chunk).trim() !== "") failures.push("stderr:" + String(chunk).trim());
      return true;
    };
    process.on("uncaughtException", (cause) => failures.push("uncaughtException:" + cause));
    process.on("unhandledRejection", (cause) => failures.push("unhandledRejection:" + cause));
    let update;
    function App() {
      const [value, setValue] = useState("before");
      update = setValue;
      return React.createElement(
        ViewTransition,
        { name: "react-adapter-test" },
        React.createElement("view", { id: 1n }, value),
      );
    }
    function text(node) {
      if (node.kind === "text") return typeof node.props.text === "string" ? node.props.text : "";
      return node.children.map(text).join("");
    }
    try {
      const root = createRoot();
      root.render(React.createElement(App));
      if (text(root.snapshot.element) !== "before") throw new Error("initial transition render failed");
      startTransition(() => update?.("after"));
      // The scheduler commits the transition on its own turn; wait for it instead of a fixed delay.
      for (let turn = 0; turn < 2000 && text(root.snapshot.element) !== "after"; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        root.flush();
      }
      if (text(root.snapshot.element) !== "after") throw new Error("transition update failed");
      root.unmount();
      const next = createRoot();
      next.render(React.createElement("view", { id: 2n }, "next"));
      if (text(next.snapshot.element) !== "next") throw new Error("next root failed");
      next.unmount();
    } catch (cause) {
      failures.push(String(cause));
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
    if (failures.length !== 0) throw new Error(failures.join(","));
    console.log("ok");
  `;
  return execFileSync(process.execPath, ["--input-type=module", "--eval", script], {
    encoding: "utf8",
    env: { ...process.env, NODE_ENV: mode },
    timeout: 15_000,
  });
}

function ItemText({ label }: { readonly label: string }) {
  const [initialLabel] = useState(label);
  return <text>{initialLabel}</text>;
}

interface TestStore {
  readonly listeners: Set<() => void>;
  readonly getSnapshot: () => string;
  readonly subscribe: (listener: () => void) => () => void;
  readonly set: (next: string) => void;
}

function store(initial: string): TestStore {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    listeners,
    getSnapshot: (): string => value,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (next: string): void => {
      value = next;
      for (const listener of listeners) listener();
    },
  };
}
function Reader({ source }: { readonly source: TestStore }): ReactElement {
  const value = useSyncExternalStore(source.subscribe, source.getSnapshot);
  return <text>{value}</text>;
}
describe("@sytui/react", () => {
  it("reconciles hooks through the canonical host and routes keyboard and pointer input", async () => {
    let setCount: ((value: (current: number) => number) => void) | undefined;
    const lifecycle: string[] = [];

    function Counter() {
      const [count, updateCount] = useState(0);
      setCount = updateCount;
      useEffect(() => {
        lifecycle.push("mounted");
        return () => {
          lifecycle.push("unmounted");
        };
      }, []);
      return (
        <view
          id={1n}
          semantics={{ role: "button", name: "increment" }}
          bindings={[
            {
              commandId: "counter.increment",
              keyboardRoutes: [{ keys: ["Enter"] }],
              pointerRoutes: [{ gesture: "activate", button: "primary" }],
            },
          ]}
          style={{
            interaction: { focusable: true },
            layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 12 } },
          }}
        >
          <text>{String(count)}</text>
        </view>
      );
    }

    const root = createRoot({
      actions: {
        "counter.increment": () => {
          setCount?.((current) => current + 1);
        },
      },
    });
    root.render(<Counter />);
    let projected = project(root);
    expect(projected.artifacts.accessibility.focusedNodeId).toBe("1");
    expect(textContent(root.snapshot.element)).toBe("0");
    expect(lifecycle).toEqual(["mounted"]);

    await expect(
      root.actionRegistry.dispatch(projected.scene, "1", { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    expect(textContent(root.snapshot.element)).toBe("1");

    projected = project(root);
    await expect(
      root.actionRegistry.dispatch(projected.scene, "1", {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });
    expect(textContent(root.snapshot.element)).toBe("2");

    root.unmount();
    expect(root.snapshot.status).toBe("disposed");
    expect(lifecycle).toEqual(["mounted", "unmounted"]);
  });

  it("preserves component, fragment, key, and spread behavior without JSX pragmas", () => {
    const hostProps = {
      id: 5n,
      semantics: { role: "region", name: "keyed items" },
    } as const;
    type Item = { readonly key: string; readonly label: string };

    function ItemList({ items }: { readonly items: readonly Item[] }) {
      return (
        <view {...hostProps}>
          <>
            {items.map((item) => (
              <ItemText key={item.key} label={item.label} />
            ))}
          </>
        </view>
      );
    }

    const root = createRoot();
    root.render(
      <ItemList
        items={[
          { key: "first", label: "A" },
          { key: "second", label: "B" },
        ]}
      />,
    );
    expect(root.snapshot.element).toMatchObject({
      kind: "view",
      props: { id: 5n, semantics: hostProps.semantics },
    });
    expect(textContent(root.snapshot.element)).toBe("AB");

    root.render(
      <ItemList
        items={[
          { key: "second", label: "changed B" },
          { key: "first", label: "changed A" },
        ]}
      />,
    );
    expect(textContent(root.snapshot.element)).toBe("BA");
    root.unmount();
  });

  it("fails closed for callback props and rejects work after unmount", () => {
    const root = createRoot();
    const callbackElement = createElement("view", { onClick: () => undefined });
    expect(() => root.render(callbackElement)).toThrow(/react-adapter-render-failed/u);
    expect(root.snapshot.status).toBe("failed");
    expect(() => root.render(<text>later</text>)).toThrow(/react-adapter-render-failed/u);

    const disposed = createRoot();
    disposed.unmount();
    expect(() => disposed.flush()).toThrow(/react-adapter-disposed/u);
  });

  it("flushes startTransition without an uncaught scheduler error", async () => {
    let setCount: ((value: (current: number) => number) => void) | undefined;
    function Counter() {
      const [count, updateCount] = useState(0);
      setCount = updateCount;
      return <view id={1n}>{String(count)}</view>;
    }

    const root = createRoot();
    root.render(<Counter />);
    const uncaught: unknown[] = [];
    const onUncaught = (cause: unknown): void => {
      uncaught.push(cause);
    };
    process.on("uncaughtException", onUncaught);
    try {
      startTransition(() => setCount?.((current) => current + 1));
      // React renders a transition in a time-sliced scheduler task that may
      // yield to the host and resume later on a loaded machine, so wait for
      // the commit rather than for one turn of the event loop.
      await vi.waitFor(
        () => {
          root.flush();
          expect(textContent(root.snapshot.element)).toBe("1");
        },
        { timeout: 10_000, interval: 5 },
      );
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
      root.unmount();
    }
  });

  it.each(["development", "production"] as const)(
    "keeps actual React.ViewTransition teardown deterministic in %s",
    (mode) => {
      expect(runViewTransitionChild(mode)).toContain("ok");
    },
  );

  it("accepts depth 32 and rejects depth 33 on initial publication", () => {
    const accepted = createRoot();
    expect(() => accepted.render(nestedViews(32))).not.toThrow();
    expect(accepted.snapshot.status).toBe("active");
    accepted.unmount();

    const rejected = createRoot();
    expect(() => rejected.render(nestedViews(33))).toThrow(/react-adapter-render-failed/u);
    expect(rejected.snapshot.status).toBe("failed");
    rejected.unmount();
  });

  it("rejects a depth-33 update and cleans listeners, leases, and effects", () => {
    const registry = createActionRegistry({ maxLeases: 1 });
    const lifecycle: string[] = [];
    const revisions: bigint[] = [];
    const root = createRoot({
      actionRegistry: registry,
      actions: {
        "depth.action": () => undefined,
      },
    });
    root.subscribe((snapshot) => {
      revisions.push(snapshot.revision);
    });

    function Reparent({ extra }: { readonly extra: boolean }) {
      useEffect(() => {
        lifecycle.push("mounted");
        return () => {
          lifecycle.push("unmounted");
        };
      }, []);
      const subtree = nestedViews(31);
      const contents = extra ? <view>{subtree}</view> : subtree;
      return (
        <view id={1n} bindings={[{ commandId: "depth.action" }]}>
          {contents}
        </view>
      );
    }

    root.render(<Reparent extra={false} />);
    expect(root.snapshot.status).toBe("active");
    expect(revisions).toEqual([1n]);
    expect(lifecycle).toEqual(["mounted"]);
    expect(() => root.render(<Reparent extra />)).toThrow(/react-adapter-render-failed/u);
    expect(root.snapshot.status).toBe("failed");
    expect(revisions).toEqual([1n]);
    expect(lifecycle).toEqual(["mounted", "unmounted"]);

    const replacement = registry.registerLease("depth.action", () => undefined);
    expect(replacement.ok).toBe(true);
    if (replacement.ok) replacement.value.release();
    root.unmount();
  });

  it("uses exact leases for layered roots and keeps an in-flight action tied to its owner", async () => {
    const registry = createActionRegistry();
    const calls: string[] = [];
    expect(
      registry.register("shared.command", () => {
        calls.push("external");
      }),
    ).toMatchObject({ ok: true });
    const first = createRoot({
      actionRegistry: registry,
      actions: {
        "shared.command": () => {
          calls.push("first");
        },
      },
    });
    const second = createRoot({
      actionRegistry: registry,
      actions: {
        "shared.command": () => {
          calls.push("second");
        },
      },
    });
    const sceneRoot = createRoot();
    sceneRoot.render(<view id={1n} bindings={[{ commandId: "shared.command" }]} />);
    const scene = project(sceneRoot).scene;
    await registry.dispatch(scene, "1", { kind: "programmatic", commandId: "shared.command" });
    expect(calls).toEqual(["second"]);
    second.unmount();
    await registry.dispatch(scene, "1", { kind: "programmatic", commandId: "shared.command" });
    expect(calls).toEqual(["second", "first"]);
    first.unmount();
    await registry.dispatch(scene, "1", { kind: "programmatic", commandId: "shared.command" });
    expect(calls).toEqual(["second", "first", "external"]);
    sceneRoot.unmount();
  });

  it("observes async listener failures and quarantines only the failed listener", async () => {
    const root = createRoot();
    const revisions: bigint[] = [];
    root.render(<text>before</text>);
    root.subscribe(async () => {
      await Promise.resolve();
      throw new Error("listener failed");
    });
    root.subscribe((snapshot) => {
      revisions.push(snapshot.revision);
    });
    root.render(<text>after</text>);
    await Promise.resolve();
    await Promise.resolve();
    expect(revisions).toEqual([2n]);
    expect(root.snapshot.error).toMatchObject({ code: "react-adapter-listener-failed" });
    root.render(<text>final</text>);
    expect(revisions).toEqual([2n, 3n]);
    root.unmount();
  });

  it("bounds hostile error names without invoking throwing getters", async () => {
    const root = createRoot();
    const cause = new Error("listener failed");
    Object.defineProperty(cause, "name", {
      configurable: true,
      get(): string {
        throw new Error("name getter must not run");
      },
    });
    const listener = (): Promise<void> => Promise.reject(cause);
    root.render(<text>before</text>);
    root.subscribe(listener);
    root.render(<text>after</text>);
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(root.snapshot.error).toBeInstanceOf(ReactAdapterError);
    expect(root.snapshot.error?.message).toContain("a root listener failed: listener failed");
    root.unmount();
  });
  it("registers callbacks only for committed trees, not suspended or abandoned work", async () => {
    const registry = createActionRegistry({ maxLeases: 1 });
    const register = vi.spyOn(registry, "registerLease");
    const root = createRoot({ actionRegistry: registry });
    const { promise: pending } = Promise.withResolvers<never>();
    function Pending(): never {
      return use(pending);
    }
    root.render(
      <Suspense fallback={<text>waiting</text>}>
        <view bindings={[{ commandId: "abandoned" }]} onAction={() => undefined} />
        <Pending />
      </Suspense>,
    );
    expect(textContent(root.snapshot.element)).toBe("waiting");
    expect(register).not.toHaveBeenCalled();
    startTransition(() => root.render(<text>replacement</text>));
    await new Promise<void>((resolve) => setImmediate(resolve));
    root.flush();
    expect(textContent(root.snapshot.element)).toBe("replacement");
    expect(register).not.toHaveBeenCalled();
    root.unmount();
  });

  it("keeps StrictMode effects, subscriptions, listeners and callback leases balanced", async () => {
    const registry = createActionRegistry({ maxLeases: 1 });
    const active = new Set<() => void>();
    const subscribe = (listener: () => void): (() => void) => {
      active.add(listener);
      return () => {
        active.delete(listener);
      };
    };
    let mounted = 0;
    let cleaned = 0;
    const calls: string[] = [];
    function App(): ReactElement {
      useSyncExternalStore(subscribe, () => "ready");
      useEffect(() => {
        mounted += 1;
        return () => {
          cleaned += 1;
        };
      }, []);
      return (
        <view
          id={1n}
          bindings={[{ commandId: "strict", keyboardRoutes: [{ keys: ["Enter"] }] }]}
          onAction={() => {
            calls.push("action");
          }}
        />
      );
    }
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const root = createRoot({ actionRegistry: registry, maxListeners: 1 });
      let notifications = 0;
      const unsubscribe = root.subscribe(() => {
        notifications += 1;
      });
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
      expect(active.size).toBe(1);
      expect(mounted - cleaned).toBe(1);
      await registry.dispatch(project(root).scene, "1", { kind: "keyboard", key: "Enter" });
      expect(calls).toHaveLength(cycle + 1);
      unsubscribe();
      unsubscribe();
      const count = notifications;
      root.unmount();
      root.unmount();
      expect(notifications).toBe(count);
      expect(active.size).toBe(0);
      expect(mounted).toBe(cleaned);
    }
    expect(mounted).toBeGreaterThan(3);
    const free = registry.registerLease("free", () => undefined);
    expect(free.ok).toBe(true);
    if (free.ok) free.value.release();
  });

  it("keeps published enabled generations live with the latest committed closure", async () => {
    const registry = createActionRegistry({ maxLeases: 1 });
    const register = vi.spyOn(registry, "registerLease");
    const root = createRoot({ actionRegistry: registry });
    const calls: number[] = [];
    const render = (value: number): void =>
      root.render(
        <view
          id={1n}
          semantics={{ role: "button", name: String(value), state: { disabled: false } }}
          className="transition-opacity duration-200"
          style={{ interaction: { focusable: true } }}
          bindings={[{ commandId: "live", keyboardRoutes: [{ keys: ["Enter"] }] }]}
          onAction={() => {
            calls.push(value);
          }}
        >
          <text>{String(value)}</text>
        </view>,
      );
    try {
      render(0);
      const originalElement = root.snapshot.element;
      const published = project(root).scene;
      const command = published.nodes.find((node) => node.id === "1")?.bindings[0]?.commandId;
      render(1);
      render(2);
      await expect(
        registry.dispatch(published, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      // An obsolete lowering cannot reinstall its captured closure.
      lowerSemanticTreeWithMetadata(originalElement, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 4 },
      });
      await expect(
        registry.dispatch(published, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      expect(
        project(root).scene.nodes.find((node) => node.id === "1")?.bindings[0]?.commandId,
      ).toBe(command);
      expect(calls).toEqual([2, 2]);
      expect(register).toHaveBeenCalledTimes(1);
    } finally {
      root.unmount();
    }
  });

  it.each([
    "binding",
    "semantics",
    "semantics-no-style",
    "semantics-motion",
    "checked",
    "selected",
    "style",
    "utility",
    "className",
  ] as const)(
    "retires stale callback generations across %s disable and re-enable",
    async (mode) => {
      const root = createRoot({ actionRegistry: createActionRegistry({ maxLeases: 1 }) });
      const calls: UIActionContext[] = [];
      const render = (disabled: boolean): void =>
        root.render(
          <view
            id={1n}
            semantics={{
              role: "button",
              state: {
                disabled: mode.startsWith("semantics") && disabled,
                checked: mode === "checked" && disabled,
                selected: mode === "selected" && disabled,
              },
            }}
            className={
              mode === "semantics-motion"
                ? "transition-opacity duration-200"
                : mode === "checked" || mode === "selected"
                  ? `${mode}:disabled`
                  : mode === "className" && disabled
                    ? "disabled"
                    : undefined
            }
            style={
              mode === "semantics-no-style" || mode === "semantics-motion"
                ? undefined
                : mode === "utility"
                  ? { utilities: disabled ? ["disabled"] : [] }
                  : mode === "className" || mode === "checked" || mode === "selected"
                    ? {}
                    : { interaction: { disabled: mode === "style" && disabled } }
            }
            bindings={[
              {
                commandId: "toggle",
                disabled: mode === "binding" && disabled,
                keyboardRoutes: [{ keys: ["Enter"] }],
                pointerRoutes: [{ gesture: "activate", button: "primary" }],
              },
            ]}
            onAction={(context) => {
              calls.push(context);
            }}
          />,
        );
      render(false);
      const stale = project(root).scene;
      const staleCommand = stale.nodes.find((node) => node.id === "1")?.bindings[0]?.commandId;
      if (staleCommand === undefined) throw new Error("missing committed callback binding");
      const staleHandler = root.actionRegistry.getHandler(staleCommand);
      if (staleHandler === undefined) throw new Error("missing callback handler");
      render(true);
      expect(root.actionRegistry.getHandler(staleCommand)).toBeUndefined();
      await expect(
        root.actionRegistry.dispatch(stale, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false, error: { code: "action-handler-missing" } });
      await expect(
        staleHandler({
          nodeId: "1",
          actionId: "1",
          commandId: staleCommand,
          inputRoute: "programmatic",
        }),
      ).rejects.toMatchObject({ code: "react-adapter-disposed" });
      expect(calls).toEqual([]);
      const disabledScene = project(root).scene;
      expect(disabledScene.nodes.find((node) => node.id === "1")?.style.interaction.disabled).toBe(
        mode !== "binding" && mode !== "semantics-no-style" && mode !== "semantics-motion",
      );
      expect(root.actionRegistry.getHandler(staleCommand)).toBeUndefined();
      await expect(
        root.actionRegistry.dispatch(disabledScene, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false });
      render(false);
      const current = project(root).scene;
      expect(current.nodes.find((node) => node.id === "1")?.bindings[0]?.commandId).not.toBe(
        staleCommand,
      );
      await expect(
        root.actionRegistry.dispatch(stale, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false, error: { code: "action-handler-missing" } });
      await expect(
        staleHandler({
          nodeId: "1",
          actionId: "1",
          commandId: staleCommand,
          inputRoute: "programmatic",
        }),
      ).rejects.toMatchObject({ code: "react-adapter-disposed" });
      expect(calls).toEqual([]);
      await root.actionRegistry.dispatch(current, "1", { kind: "keyboard", key: "Enter" });
      await root.actionRegistry.dispatch(current, "1", {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      });
      expect(calls.map((context) => [context.commandId, context.inputRoute])).toEqual([
        ["toggle", "keyboard"],
        ["toggle", "pointer"],
      ]);
      expect(root.snapshot.element?.props).not.toHaveProperty("onAction");
      root.unmount();
    },
  );

  it("keeps lowered callback bindings immutable through re-projection", () => {
    const root = createRoot();
    root.render(
      <view id={1n} bindings={[{ commandId: "immutable" }]} onAction={() => undefined} />,
    );
    try {
      let element = root.snapshot.element;
      for (let pass = 0; pass < 2; pass += 1) {
        const projected = lowerSemanticTreeWithMetadata(element, {
          baseRevision: null,
          revision: root.snapshot.revision,
          sessionGeneration: 1n,
          viewport: { columns: 20, rows: 4 },
        });
        if (!projected.ok) throw new Error(projected.error.code);
        const bindings = projected.value.nativeRoot?.props.bindings;
        if (!Array.isArray(bindings)) throw new Error("missing native bindings");
        const binding: unknown = bindings[0];
        if (typeof binding !== "object" || binding === null) {
          throw new Error("missing native binding");
        }
        const commandId = projected.value.scene.nodes.find((node) => node.id === "1")?.bindings[0]
          ?.commandId;
        expect(Reflect.set(binding, "commandId", "mutated")).toBe(false);
        expect(Reflect.set(bindings, bindings.length, { commandId: "injected" })).toBe(false);
        expect(bindings).toMatchObject([{ commandId }]);
        expect(bindings).toHaveLength(1);
        element = projected.value.nativeRoot;
      }
    } finally {
      root.unmount();
    }
  });

  it("retires and renews callback generations when native theme resolution changes without a React commit", async () => {
    const root = createRoot({ actionRegistry: createActionRegistry({ maxLeases: 1 }) });
    const calls: string[] = [];
    root.render(
      <view
        id={1n}
        className="callback-motion"
        style={{ recipe: "callback-button" }}
        bindings={[{ commandId: "themed" }]}
        onAction={(context) => {
          calls.push(context.commandId);
        }}
      />,
    );
    const lower = (disabled: boolean) => {
      const projected = lowerSemanticTreeWithMetadata(root.snapshot.element, {
        baseRevision: null,
        revision: root.snapshot.revision,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 4 },
        theme: {
          ...DEFAULT_THEME,
          id: "react-disabled-theme",
          utilityAliases: {
            ...DEFAULT_THEME.utilityAliases,
            "callback-motion": "transition-opacity duration-200",
          },
          recipes: {
            ...DEFAULT_THEME.recipes,
            "callback-button": { base: { interaction: { disabled } } },
          },
        },
      });
      if (!projected.ok) throw new Error(projected.error.code);
      return projected.value;
    };
    try {
      const before = lower(false);
      const command = before.scene.nodes.find((node) => node.id === "1")?.bindings[0]?.commandId;
      if (command === undefined) throw new Error("missing enabled callback");
      const handler = root.actionRegistry.getHandler(command);
      if (handler === undefined) throw new Error("missing callback handler");
      const disabled = lower(true);
      expect(disabled.scene.nodes.find((node) => node.id === "1")?.style.interaction.disabled).toBe(
        true,
      );
      expect(root.actionRegistry.getHandler(command)).toBeUndefined();
      const after = lower(false);
      const nextCommand = after.scene.nodes.find((node) => node.id === "1")?.bindings[0]?.commandId;
      expect(nextCommand).not.toBe(command);
      expect(after.nativeRoot?.props.bindings).toMatchObject([{ commandId: nextCommand }]);
      await expect(
        root.actionRegistry.dispatch(before.scene, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false, error: { code: "action-handler-missing" } });
      await expect(
        handler({ nodeId: "1", actionId: "1", commandId: command, inputRoute: "programmatic" }),
      ).rejects.toMatchObject({ code: "react-adapter-disposed" });
      await expect(
        root.actionRegistry.dispatch(after.scene, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      expect(calls).toEqual(["themed"]);
    } finally {
      root.unmount();
    }
  });

  it("does not let an old root release a newer root's shared action lease", async () => {
    const registry = createActionRegistry();
    const calls: string[] = [];
    const first = createRoot({
      actionRegistry: registry,
      actions: {
        shared: () => {
          calls.push("old");
        },
      },
    });
    const second = createRoot({
      actionRegistry: registry,
      actions: {
        shared: () => {
          calls.push("new");
        },
      },
    });
    second.render(<view id={1n} bindings={[{ commandId: "shared" }]} />);
    first.unmount();
    await registry.dispatch(project(second).scene, "1", {
      kind: "programmatic",
      commandId: "shared",
    });
    expect(calls).toEqual(["new"]);
    second.unmount();
    expect(registry.getHandler("shared")).toBeUndefined();
  });

  it("preserves focused native identity and controller ownership through keyed reorder", async () => {
    const root = createRoot();
    const controllers = new Map<string, TextInputController>();
    const releases: string[] = [];
    function Field({ name }: { readonly name: string }): ReactElement {
      const [controller] = useState(() => new TextInputController({ value: name }));
      useEffect(() => {
        controllers.set(name, controller);
        return () => {
          controllers.delete(name);
          releases.push(name);
          controller.dispose();
        };
      }, [controller, name]);
      return (
        <input
          semantics={{ role: "textbox", name }}
          style={{ interaction: { focusable: true } }}
          value={controller.snapshot.value}
          bindings={[{ commandId: "edit", keyboardRoutes: [{ keys: ["Enter"] }] }]}
          onAction={() => {
            controller.setValue(`${name}!`);
          }}
        />
      );
    }
    root.render(
      <view>
        {["a", "b"].map((name) => (
          <Field key={name} name={name} />
        ))}
      </view>,
    );
    const before = project(root).scene;
    const focused = before.nodes.find((node) => node.semantics?.name === "a");
    if (focused === undefined) throw new Error("missing focused field");
    const original = controllers.get("a");
    root.render(
      <view>
        {["b", "a"].map((name) => (
          <Field key={name} name={name} />
        ))}
      </view>,
    );
    const lowered = lowerSemanticTreeWithMetadata(root.snapshot.element, {
      baseRevision: null,
      focusedNodeId: BigInt(focused.id),
      revision: root.snapshot.revision,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    });
    if (!lowered.ok) throw new Error(lowered.error.code);
    const after = lowered.value.scene;
    expect(after.nodes.find((node) => node.semantics?.name === "a")?.id).toBe(focused.id);
    expect(controllers.get("a")).toBe(original);
    expect(releases).toEqual([]);
    await root.actionRegistry.dispatch(after, focused.id, { kind: "keyboard", key: "Enter" });
    expect(original?.snapshot.value).toBe("a!");
    expect(controllers.get("b")?.snapshot.value).toBe("b");
    root.unmount();
    expect(controllers.size).toBe(0);
    expect(releases.toSorted()).toEqual(["a", "b"]);
  });

  it("updates external stores and unsubscribes on store replacement and unmount", () => {
    const first = store("first");
    const second = store("second");
    const root = createRoot();
    root.render(<Reader source={first} />);
    expect(first.listeners.size).toBe(1);
    first.set("updated");
    root.flush();
    expect(textContent(root.snapshot.element)).toBe("updated");
    root.render(<Reader source={second} />);
    expect(first.listeners.size).toBe(0);
    expect(second.listeners.size).toBe(1);
    expect(textContent(root.snapshot.element)).toBe("second");
    root.unmount();
    expect(second.listeners.size).toBe(0);
  });
});
