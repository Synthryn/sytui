import { EventEmitter } from "node:events";
import type { ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { createElement, type UIActionContext } from "@sytui/jsx";
import { Button, Text } from "@sytui/ui";
import {
  createRoot,
  NativeElement,
  NativeSource,
  useRenderContext,
  type NativeScreenSource,
} from "@sytui/react";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

function terminal(columns: number) {
  const input = Object.assign(new EventEmitter(), {
    isTTY: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
  });
  let written = "";
  const output = Object.assign(new EventEmitter(), {
    isTTY: false,
    columns,
    rows: 4,
    write: (bytes: Uint8Array | string): boolean => {
      written += typeof bytes === "string" ? bytes : Buffer.from(bytes).toString("utf8");
      return true;
    },
  });
  // Visible text only: drop CSI sequences.
  // oxlint-disable-next-line no-control-regex
  const screen = (): string => written.replaceAll(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, "");
  return { input, output, screen };
}

it("keeps a native element's own action handler when placed in React", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const { input, output } = terminal(20);
  const calls: UIActionContext[] = [];
  // Native elements route commands by id; the app's action registry owns the handler.
  const nativeButton = Button({
    id: 7n,
    label: "Native",
    commandId: "native.press",
    children: [Text({ text: "native" })],
  });
  function Shell(): ReactElement {
    return (
      <view>
        <NativeElement element={nativeButton} />
      </view>
    );
  }
  const root = createRoot();
  root.registerAction("native.press", (context) => {
    calls.push(context);
  });
  root.render(<Shell />);
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  try {
    await app.start();
    await app.whenIdle();
    await app.interaction.dispatchAsync({
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    expect(calls.map((context) => context.commandId)).toEqual(["native.press"]);
  } finally {
    await app.close();
    root.unmount();
  }
});

it("renders a native source with the live viewport and follows its updates", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const { input, output, screen } = terminal(30);
  let count = 0;
  let disposed = false;
  const hostFields: string[] = [];
  const listeners = new Set<() => void>();
  const source: NativeScreenSource<number> = {
    getSnapshot: () => count,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    render: (value, context) => {
      hostFields.push(
        Object.keys(context ?? {})
          .toSorted()
          .join(","),
      );
      return createElement("text", { text: `cols=${context?.viewport.columns} count=${value}` });
    },
    dispose: () => {
      disposed = true;
    },
  };
  const root = createRoot();
  root.render(
    <view>
      <NativeSource source={source} />
      <NativeSource source={source} viewport={{ columns: 12, rows: 1 }} />
    </view>,
  );
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    render: { defaultViewport: { columns: 30, rows: 4 } },
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  try {
    await app.start();
    await app.whenIdle();
    expect(screen()).toContain("cols=30 count=0");
    // An embedder can give the source a smaller viewport than the frame's.
    expect(screen()).toContain("cols=12 count=0");
    // The host's own render-context fields reach the source, not only the viewport.
    expect(hostFields.at(-1)).toContain("measuredScrollFor");
    count = 1;
    for (const listener of listeners) listener();
    // React schedules the re-render; the next frame carries the new snapshot.
    await vi.waitFor(async () => {
      await app.whenIdle();
      expect(screen()).toContain("cols=30 count=1");
    });
  } finally {
    await app.close();
    root.unmount();
  }
  // The embedder owns the source: the component unsubscribed but did not dispose it.
  expect(listeners.size).toBe(0);
  expect(disposed).toBe(false);
});

function Width(): ReactElement {
  const { viewport } = useRenderContext();
  return <text>{`width=${viewport.columns}`}</text>;
}

it("gives components the viewport the host renders with", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const { input, output, screen } = terminal(30);
  const root = createRoot();
  root.render(<Width />);
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    render: { defaultViewport: { columns: 30, rows: 4 } },
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  try {
    await app.start();
    await app.whenIdle();
    // The first frame already carries the host viewport, not the 80-column default.
    expect(screen()).toContain("width=30");
    expect(screen()).not.toContain("width=80");
  } finally {
    await app.close();
    root.unmount();
  }
});

it("keys embedded native trees by their React position, not their own keys", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const { input, output, screen } = terminal(30);
  // Trees prepared by other roots can carry the same keys as this root's nodes.
  const first = createElement("text", { text: "first" }, undefined, "react-1");
  const second = createElement("text", { text: "second" }, undefined, "react-1");
  const root = createRoot();
  root.render(
    <view>
      <NativeElement element={first} />
      <NativeElement element={second} />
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
    expect(screen()).toContain("first");
    expect(screen()).toContain("second");
  } finally {
    await app.close();
    root.unmount();
  }
});
