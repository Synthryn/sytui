/** @jsxImportSource @sytui/react */

import { createElement, startTransition, useEffect, useState } from "react";
import { describe, expect, it } from "vitest";
import {
  createActionRegistry,
  lowerSemanticTreeWithMetadata,
  semanticArtifactsForScene,
  type UIElement,
} from "@sytui/jsx";
import { ReactAdapterError, createRoot } from "../src/index.ts";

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
