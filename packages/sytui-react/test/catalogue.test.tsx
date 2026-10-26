import { StrictMode, Suspense, use, useEffect, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createActionRegistry, lowerSemanticTreeWithMetadata, type UIElement } from "@sytui/jsx";
import * as Native from "@sytui/ui";
import type { SceneSnapshot } from "@sytui/spec";
import {
  Box,
  Button,
  Column,
  Focusable,
  Panel,
  Row,
  Sidebar,
  Spacer,
  Stack,
  createRoot,
  type ReactRoot,
} from "@sytui/react";

function project(root: ReactRoot): SceneSnapshot {
  const result = lowerSemanticTreeWithMetadata(root.source.element, {
    baseRevision: null,
    focusedNodeId: 1n,
    revision: root.snapshot.revision,
    sessionGeneration: 1n,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.scene;
}

function first(element: UIElement): UIElement {
  const child = element.children[0];
  if (child === undefined) throw new Error("missing native catalogue root");
  return child;
}

describe("React catalogue bindings", () => {
  it("renders keyed catalogue declarations without reserved-prop warnings", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const root = createRoot();
    try {
      root.render(
        <Stack key="rows">
          <Button key="first" label="first" />
          <Button key="second" label="second" />
        </Stack>,
      );
      expect(
        project(root)
          .nodes.filter((node) => node.semantics?.role === "button")
          .map((node) => node.semantics?.name),
      ).toEqual(["first", "second"]);
      expect(error).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      root.unmount();
      error.mockRestore();
      warn.mockRestore();
    }
  });

  it("lowers every migrated declaration through the native factory", () => {
    const cases: readonly [ReactElement, UIElement][] = [
      [<Box label="box" />, Native.Box({ label: "box" })],
      [<Button label="button" />, Native.Button({ label: "button" })],
      [<Column gap={2} />, Native.Column({ gap: 2 })],
      [<Focusable label="focus" />, Native.Focusable({ label: "focus" })],
      [<Panel label="panel" />, Native.Panel({ label: "panel" })],
      [<Row gap={1} />, Native.Row({ gap: 1 })],
      [
        <Sidebar expanded={false} collapsedWidth={2} />,
        Native.Sidebar({ expanded: false, collapsedWidth: 2 }),
      ],
      [<Spacer />, Native.Spacer({})],
      [<Stack direction="row" />, Native.Stack({ direction: "row" })],
    ];
    for (const [react, native] of cases) {
      const root = createRoot();
      try {
        root.render(react);
        expect(first(root.source.element)).toMatchObject({
          kind: native.kind,
          props: native.props,
          children: native.children,
        });
      } finally {
        root.unmount();
      }
    }
  });

  it("keeps hooks, keyed host identity and native content-part styling", () => {
    const effects: string[] = [];
    function Item({ name }: { readonly name: string }): ReactElement {
      useEffect(() => {
        effects.push(name);
        return () => {
          effects.push(`unmount:${name}`);
        };
      }, [name]);
      return (
        <Button label={name}>
          <text>{name}</text>
        </Button>
      );
    }
    const root = createRoot();
    const render = (names: readonly string[]): void =>
      root.render(
        <Column partStyles={{ content: { className: "fg-muted" } }}>
          {names.map((name) => (
            <Item key={name} name={name} />
          ))}
        </Column>,
      );
    try {
      render(["a", "b"]);
      const beforeIds = new Map(
        project(root)
          .nodes.filter((node) => node.semantics?.name === "a" || node.semantics?.name === "b")
          .map((node) => [node.semantics?.name, node.id]),
      );
      render(["b", "a"]);
      const after = first(root.source.element).children;
      const afterIds = new Map(
        project(root)
          .nodes.filter((node) => node.semantics?.name === "a" || node.semantics?.name === "b")
          .map((node) => [node.semantics?.name, node.id]),
      );
      expect(beforeIds.size).toBe(2);
      expect(afterIds).toEqual(beforeIds);
      expect(
        after.every(
          (child) =>
            typeof child.props.className === "string" && child.props.className.includes("fg-muted"),
        ),
      ).toBe(true);
      expect(effects).toEqual(["a", "b"]);
    } finally {
      root.unmount();
    }
    expect(effects).toEqual(["a", "b", "unmount:b", "unmount:a"]);
  });

  it("dispatches native keyboard and pointer routes once with the latest committed closure", async () => {
    const root = createRoot();
    const calls: string[] = [];
    const render = (label: string): void =>
      root.render(
        <StrictMode>
          <Button
            id={1n}
            label="Save"
            commandId="save"
            onAction={(context) => {
              calls.push(`${label}:${context.commandId}:${context.inputRoute}`);
            }}
          >
            Save
          </Button>
        </StrictMode>,
      );
    try {
      render("before");
      const scene = project(root);
      render("after");
      await expect(
        root.actionRegistry.dispatch(scene, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        root.actionRegistry.dispatch(project(root), "1", {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(calls).toEqual(["after:save:keyboard", "after:save:pointer"]);
    } finally {
      root.unmount();
    }
  });

  it("retires disabled and removed generations without reviving stale scenes", async () => {
    const root = createRoot();
    const action = vi.fn<() => void>();
    const render = (disabled: boolean): void =>
      root.render(<Button id={1n} disabled={disabled} onAction={action} />);
    try {
      render(false);
      const stale = project(root);
      render(true);
      await expect(
        root.actionRegistry.dispatch(stale, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false });
      render(false);
      await expect(
        root.actionRegistry.dispatch(stale, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false });
      await expect(
        root.actionRegistry.dispatch(project(root), "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      root.render(null);
      await expect(
        root.actionRegistry.dispatch(stale, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false });
      expect(action).toHaveBeenCalledTimes(1);
    } finally {
      root.unmount();
    }
  });

  it("preserves callback admission through content-part restyling and retires changed parts", async () => {
    const root = createRoot();
    const action = vi.fn<() => void>();
    const render = (disabled: boolean): void =>
      root.render(
        <Box partStyles={{ content: { style: { interaction: { disabled } } } }}>
          <Button id={1n} onAction={action} />
        </Box>,
      );
    try {
      render(false);
      const stale = project(root);
      await expect(
        root.actionRegistry.dispatch(stale, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      render(true);
      await expect(
        root.actionRegistry.dispatch(stale, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false });
      await expect(
        root.actionRegistry.dispatch(project(root), "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false });
      render(false);
      await expect(
        root.actionRegistry.dispatch(project(root), "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      expect(action).toHaveBeenCalledTimes(2);
    } finally {
      root.unmount();
    }
  });

  it("does not register abandoned catalogue callbacks", () => {
    const registry = createActionRegistry();
    const register = vi.spyOn(registry, "registerLease");
    const root = createRoot({ actionRegistry: registry });
    const { promise } = Promise.withResolvers<never>();
    function Pending(): never {
      return use(promise);
    }
    try {
      root.render(
        <Suspense fallback={<text>Waiting</text>}>
          <Button onAction={() => undefined} />
          <Pending />
        </Suspense>,
      );
      expect(register).not.toHaveBeenCalled();
    } finally {
      root.unmount();
    }
  });
});
