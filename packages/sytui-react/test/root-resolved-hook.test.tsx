import { EventEmitter } from "node:events";
import type { ReactElement } from "react";
import { expect, it, vi } from "vitest";
import {
  collectSceneNodeIds,
  createElement,
  type AppSource,
  type UIElement,
  type UIViewport,
} from "@sytui/jsx";
import { Button, Text } from "@sytui/ui";
import { createRoot, NativeSource } from "@sytui/react";
import { createSourceApp } from "../../sytui/src/host-app.ts";

function terminal(columns: number, rows: number) {
  const input = Object.assign(new EventEmitter(), {
    isTTY: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: false,
    columns,
    rows,
    write: (): boolean => true,
  });
  return { input, output };
}

function nativeButtons(): AppSource<null> {
  return {
    getSnapshot: () => null,
    subscribe: () => () => undefined,
    // No explicit ids: the host derives them from the position in the whole tree.
    render: () =>
      createElement("view", {}, [
        Button({ label: "Native", commandId: "n.press", children: [Text({ text: "n" })] }),
      ]),
    dispose: () => undefined,
  };
}

function findKinds(tree: UIElement, kinds: string[] = []): string[] {
  kinds.push(tree.kind);
  for (const child of tree.children) findKinds(child, kinds);
  return kinds;
}

function Inner(): ReactElement {
  return (
    <view>
      <text>above</text>
      <NativeSource source={nativeButtons()} />
    </view>
  );
}

it("reports the resolved tree whose scene ids are the host's, for id-less nodes nested in components and native sources", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const { input, output } = terminal(24, 6);
  const observed: Array<{ tree: UIElement; viewport: UIViewport }> = [];
  const root = createRoot({
    actions: { "n.press": () => undefined },
    onResolved: (tree, context) => {
      observed.push({ tree, viewport: context.viewport });
    },
  });
  root.render(
    <view>
      <Inner />
    </view>,
  );
  const app = createSourceApp({
    source: root.source,
    actions: root.actionRegistry,
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  try {
    await app.start();
    await app.whenIdle();
    const focused = app.interaction.snapshot.focusedNodeId;
    expect(focused).not.toBeNull();
    const last = observed.at(-1);
    expect(last).toBeDefined();
    if (last === undefined) return;
    // Viewport factories (NativeSource) are already resolved in the observed tree.
    expect(findKinds(last.tree)).not.toContain("viewport");
    // A non-TTY output reports the default terminal size.
    expect(last.viewport).toEqual({ columns: 80, rows: 24 });
    expect(collectSceneNodeIds(last.tree).has(String(focused))).toBe(true);
  } finally {
    await app.close();
    root.unmount();
  }
});
