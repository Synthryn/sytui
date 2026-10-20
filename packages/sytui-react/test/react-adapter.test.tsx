import { execFileSync } from "node:child_process";
import { createElement, startTransition, useEffect, useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import {
  createActionRegistry,
  lowerSemanticTreeWithMetadata,
  semanticArtifactsForScene,
  type UIElement,
} from "@sytui/jsx";
import { ReactAdapterError, createRoot } from "@sytui/react";

function textContent(element: UIElement): string {
  if (element.kind === "text")
    return typeof element.props.text === "string" ? element.props.text : "";
  return element.children.map(textContent).join("");
}

function project(root: ReturnType<typeof createRoot>) {
  const projected = lowerSemanticTreeWithMetadata(root.source.element, {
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
    process.on("uncaughtException", () => failures.push("uncaughtException"));
    process.on("unhandledRejection", () => failures.push("unhandledRejection"));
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
    const root = createRoot();
    root.render(React.createElement(App));
    if (text(root.source.element) !== "before") throw new Error("initial transition render failed");
    startTransition(() => update?.("after"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    root.flush();
    if (text(root.source.element) !== "after") throw new Error("transition update failed");
    root.unmount();
    const next = createRoot();
    next.render(React.createElement("view", { id: 2n }, "next"));
    if (text(next.source.element) !== "next") throw new Error("next root failed");
    next.unmount();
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
    expect(textContent(root.source.element)).toBe("0");
    expect(lifecycle).toEqual(["mounted"]);

    await expect(
      root.actionRegistry.dispatch(projected.scene, "1", { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    expect(textContent(root.source.element)).toBe("1");

    projected = project(root);
    await expect(
      root.actionRegistry.dispatch(projected.scene, "1", {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });
    expect(textContent(root.source.element)).toBe("2");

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
    expect(root.source.element).toMatchObject({ kind: "fragment", props: {} });
    expect(root.source.element.children).toHaveLength(1);
    expect(root.source.element.children.filter((child) => child.kind === "view")).toHaveLength(1);
    expect(
      root.source.element.children.find(
        (child) => child.kind === "view" && child.props.id === hostProps.id,
      ),
    ).toMatchObject({
      kind: "view",
      props: { id: 5n, semantics: hostProps.semantics },
    });
    expect(textContent(root.source.element)).toBe("AB");

    root.render(
      <ItemList
        items={[
          { key: "second", label: "changed B" },
          { key: "first", label: "changed A" },
        ]}
      />,
    );
    expect(textContent(root.source.element)).toBe("BA");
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
      await Promise.resolve();
      await Promise.resolve();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      root.flush();
      expect(textContent(root.source.element)).toBe("1");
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
    expect(root.snapshot.error?.message).toMatch(/Error/u);
    root.unmount();
  });
});
