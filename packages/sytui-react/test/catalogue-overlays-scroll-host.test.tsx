import { EventEmitter } from "node:events";
import { StrictMode, useState, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  Button,
  ConfirmDialog,
  Dialog,
  Input,
  SplitPane,
  ResizableRegion,
  ScrollArea,
  createRoot,
  type UIActionContext,
} from "@sytui/react";
import { TextInputController, VirtualizationController } from "@sytui/controllers";
import { lowerSemanticTreeWithMetadata } from "@sytui/jsx";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});
const key = (value: string) => ({
  key: value,
  modifiers: [],
  routeGeneration: "1",
  type: "key" as const,
});

it("preserves native nested-modal focus restoration and Escape precedence over task cancellation", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("COLORTERM", "");
  vi.stubEnv("NO_COLOR", "");
  const input = Object.assign(new EventEmitter(), {
    isTTY: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: false,
    columns: 80,
    rows: 24,
    write: (_bytes: Uint8Array): boolean => true,
  });
  const calls: string[] = [];
  const controller = new TextInputController();
  function Application(): ReactElement {
    const [outer, setOuter] = useState(false);
    const [inner, setInner] = useState(false);
    const record = (context: UIActionContext): void => {
      calls.push(context.commandId);
    };
    return (
      <view
        bindings={[{ commandId: "task.cancel", keyboardRoutes: [{ keys: ["Escape"] }] }]}
        onAction={record}
      >
        <Button
          id={1n}
          label="Open"
          commandId="outer.open"
          onAction={(context) => {
            record(context);
            setOuter(true);
          }}
        />
        <Dialog
          id={10n}
          open={outer}
          invokerId={1n}
          dismissible
          closeCommandId="outer.close"
          onAction={(context) => {
            record(context);
            setOuter(false);
          }}
        >
          <Button
            id={2n}
            label="Nested"
            commandId="inner.open"
            onAction={(context) => {
              record(context);
              setInner(true);
            }}
          />
          <ConfirmDialog
            id={20n}
            label="Nested confirmation"
            open={inner}
            invokerId={2n}
            dismissible
            confirmId={3n}
            cancelId={4n}
            cancelCommandId="inner.close"
            closeCommandId="inner.close"
            onAction={(context) => {
              record(context);
              setInner(false);
            }}
          />
          <Input controller={controller} />
        </Dialog>
      </view>
    );
  }
  const root = createRoot();
  root.render(
    <StrictMode>
      <Application />
    </StrictMode>,
  );
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  try {
    await app.start();
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(1n);
    await expect(app.interaction.dispatchAsync(key("enter"))).resolves.toMatchObject({ ok: true });
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(10n);
    expect(app.interaction.artifacts?.focusScopes.find((scope) => scope.modal)).toMatchObject({
      invokerId: 1n,
      parentId: "root",
    });
    await expect(app.interaction.dispatchAsync(key("tab"))).resolves.toMatchObject({ ok: true });
    expect(app.interaction.snapshot.focusedNodeId).toBe(2n);
    await expect(app.interaction.dispatchAsync(key("enter"))).resolves.toMatchObject({ ok: true });
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(20n);
    expect(app.interaction.artifacts?.focusScopes.at(-1)).toMatchObject({
      invokerId: 2n,
      parentId: "modal",
    });
    await expect(app.interaction.dispatchAsync(key("escape"))).resolves.toMatchObject({ ok: true });
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(2n);
    expect(calls).toEqual(["outer.open", "inner.open", "inner.close"]);
    await expect(app.interaction.dispatchAsync(key("escape"))).resolves.toMatchObject({ ok: true });
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(1n);
    expect(calls).toEqual(["outer.open", "inner.open", "inner.close", "outer.close"]);
    await expect(app.interaction.dispatchAsync(key("escape"))).resolves.toMatchObject({ ok: true });
    expect(calls).toEqual([
      "outer.open",
      "inner.open",
      "inner.close",
      "outer.close",
      "task.cancel",
    ]);
  } finally {
    await app.close();
    root.unmount();
  }
});

it("dismisses a root-only React ConfirmDialog with Escape through its native modal owner", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("COLORTERM", "");
  vi.stubEnv("NO_COLOR", "");
  const input = Object.assign(new EventEmitter(), {
    isTTY: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: false,
    columns: 80,
    rows: 24,
    write: (_bytes: Uint8Array): boolean => true,
  });
  const calls: string[] = [];
  function Application(): ReactElement {
    const [open, setOpen] = useState(true);
    return (
      <ConfirmDialog
        id={20n}
        open={open}
        label="Root confirmation"
        cancelCommandId="root.cancel"
        onAction={(context) => {
          calls.push(context.commandId);
          setOpen(false);
        }}
      />
    );
  }
  const root = createRoot();
  root.render(<Application />);
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  try {
    await app.start();
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(20n);
    await expect(app.interaction.dispatchAsync(key("escape"))).resolves.toMatchObject({
      ok: true,
    });
    await app.whenIdle();
    expect(calls).toEqual(["root.cancel"]);
    expect(app.interaction.snapshot.focusedNodeId).toBeNull();
  } finally {
    await app.close();
    root.unmount();
  }
});

it.each(["split", "region"] as const)(
  "keeps %s drag capture native-owned through a keyed React rerender",
  async (kind) => {
    vi.stubEnv("TERM", "xterm-256color");
    vi.stubEnv("COLORTERM", "");
    vi.stubEnv("NO_COLOR", "");
    const input = Object.assign(new EventEmitter(), {
      isTTY: false,
      pause: (): void => undefined,
      resume: (): void => undefined,
    });
    const output = Object.assign(new EventEmitter(), {
      isTTY: false,
      columns: 80,
      rows: 24,
      write: (_bytes: Uint8Array): boolean => true,
    });
    const calls: UIActionContext[] = [];
    const onAction = (context: UIActionContext): void => {
      calls.push(context);
    };
    const root = createRoot();
    const render = (reversed: boolean): void => {
      const content = (reversed ? ["b", "a"] : ["a", "b"]).map((name) => (
        <text key={name}>{name}</text>
      ));
      root.render(
        <StrictMode>
          <view
            style={{
              layout: { width: { kind: "cells", value: 80 }, height: { kind: "cells", value: 24 } },
            }}
          >
            {kind === "split" ? (
              <SplitPane
                id={10n}
                columns={80}
                rows={4}
                compact={false}
                style={{ layout: { height: { kind: "cells", value: 4 } } }}
                primary={content}
                secondary={<text>Other</text>}
                onAction={onAction}
              />
            ) : (
              <ResizableRegion
                id={10n}
                columns={80}
                rows={4}
                style={{
                  layout: { padding: 0, height: { kind: "cells", value: 4 } },
                  paint: { border: "none" },
                }}
                size={12}
                content={content}
                onAction={onAction}
              />
            )}
          </view>
        </StrictMode>,
      );
    };
    render(false);
    const app = createSourceApp({
      source: reactRootFrameSource(root),
      actions: root.actionRegistry,
      advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
    });
    try {
      await app.start();
      await app.whenIdle();
      const command = kind === "split" ? "split-pane.resize" : "resizable-region.resize";
      const projected = lowerSemanticTreeWithMetadata(root.snapshot.element, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 80, rows: 24 },
      });
      if (!projected.ok) throw new Error(projected.error.code);
      const target = projected.value.scene.nodes.find(
        (node) => node.semantics?.role === "separator",
      );
      const region = app.interaction.artifacts?.hitRegions.find(
        (entry) => String(entry.ownerId) === target?.id,
      );
      if (target === undefined || region === undefined)
        throw new Error("missing native resize hit region");
      const pointer = {
        type: "mouse",
        button: "primary",
        column: region.rect.column,
        row: region.rect.row,
        delta: 0,
        modifiers: [],
        routeGeneration: "1",
      } as const;
      expect(region).toMatchObject({ visible: true, pointerEvents: "auto" });
      expect(region.rect.width).toBeGreaterThan(0);
      expect(region.rect.height).toBeGreaterThan(0);
      await expect(
        app.interaction.dispatchAsync({ ...pointer, action: "press" }),
      ).resolves.toMatchObject({
        ok: true,
        value: { targetId: region.targetId, handled: true, command: { gesture: "drag" } },
      });
      render(true);
      await app.whenIdle();
      await expect(
        app.interaction.dispatchAsync({ ...pointer, action: "move", column: pointer.column + 5 }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        app.interaction.dispatchAsync({
          ...pointer,
          action: "release",
          column: pointer.column + 5,
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(calls.map((context) => [context.commandId, context.pointer?.phase])).toEqual([
        [command, "press"],
        [command, "move"],
        [command, "release"],
      ]);
      expect(calls.every((context) => context.nodeId === target.id)).toBe(true);
      expect(calls[1]?.pointer).toMatchObject({
        dx: 5,
        dy: 0,
        x: pointer.column + 5,
        y: pointer.row,
      });
      // Release clears native capture: a later move cannot redispatch the resize.
      await app.interaction.dispatchAsync({
        ...pointer,
        action: "move",
        column: pointer.column + 6,
      });
      expect(calls).toHaveLength(3);
    } finally {
      await app.close();
      root.unmount();
    }
  },
);

it("preserves native focus and scroll position across keyed React content insertion and reorder", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("COLORTERM", "");
  vi.stubEnv("NO_COLOR", "");
  const input = Object.assign(new EventEmitter(), {
    isTTY: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: false,
    columns: 40,
    rows: 10,
    write: (_bytes: Uint8Array): boolean => true,
  });
  const controller = new VirtualizationController({ itemCount: 100, viewportSize: 5, offset: 3 });
  const root = createRoot();
  const render = (names: readonly string[]): void =>
    root.render(
      <ScrollArea
        id={10n}
        controller={controller}
        style={{ layout: { height: { kind: "cells", value: 5 } } }}
      >
        {names.map((name) => (
          <Button key={name} label={name} />
        ))}
      </ScrollArea>,
    );
  render(["a", "b", "c", "d", "e", "f", "g", "h"]);
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  try {
    await app.start();
    await app.whenIdle();
    const tab = { type: "key", key: "tab", modifiers: [], routeGeneration: "1" } as const;
    await app.interaction.dispatchAsync(tab);
    const focused = app.interaction.snapshot.focusedNodeId;
    expect(focused).not.toBeNull();
    expect(focused).not.toBe(10n);
    render(["new", "b", "a", "c", "d", "e", "f", "g", "h"]);
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(focused);
    expect(controller.snapshot.offset).toBe(3);
    const area = root.snapshot.element;
    expect(area.props.offsetRow).toBe(3);
  } finally {
    await app.close();
    root.unmount();
    controller.dispose();
  }
});
