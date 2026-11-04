import { EventEmitter } from "node:events";
import type { ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { createElement, type UIViewport } from "@sytui/jsx";
import { Button, Text } from "@sytui/ui";
import { createRoot, NativeSource, type NativeScreenSource } from "@sytui/react";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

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

function nativeButtons(): NativeScreenSource<null> {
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

function Inner(): ReactElement {
  return (
    <view>
      <text>above</text>
      <NativeSource source={nativeButtons()} />
    </view>
  );
}

it("reports the committed frame whose node ids are the host's, for id-less nodes nested in components and native sources", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const { input, output } = terminal(24, 6);
  const observed: Array<{ nodeIds: ReadonlySet<string>; viewport: UIViewport }> = [];
  const root = createRoot({
    actions: { "n.press": () => undefined },
    onCommitted: (frame) => {
      observed.push({ nodeIds: frame.nodeIds, viewport: frame.viewport });
    },
  });
  root.render(
    <view>
      <Inner />
    </view>,
  );
  const app = createSourceApp({
    source: reactRootFrameSource(root),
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
    // A non-TTY output reports the default terminal size.
    expect(last.viewport).toEqual({ columns: 80, rows: 24 });
    expect(last.nodeIds.has(String(focused))).toBe(true);
  } finally {
    await app.close();
    root.unmount();
  }
});
