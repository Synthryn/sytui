import { EventEmitter } from "node:events";
import { useEffect, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Button, createRoot, useFocusRequest } from "@sytui/react";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

function terminal() {
  const input = Object.assign(new EventEmitter(), {
    isTTY: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: false,
    columns: 60,
    rows: 12,
    write: (_bytes: Uint8Array | string): boolean => true,
  });
  return { input, output };
}

function Application({ target }: { readonly target: bigint | string | null }): ReactElement {
  const requestFocus = useFocusRequest();
  useEffect(() => {
    if (target !== null) requestFocus(target);
  }, [requestFocus, target]);
  return (
    <view>
      <Button id={1n} label="first" onAction={() => undefined} />
      <Button id={2n} label="second" onAction={() => undefined} />
      <Button id={3n} label="third" onAction={() => undefined} />
    </view>
  );
}

it("focuses the requested node from an effect when the next frame commits", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const { input, output } = terminal();
  const root = createRoot();
  root.render(<Application target={null} />);
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  try {
    await app.start();
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(1n);

    root.render(<Application target={3n} />);
    root.flush();
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(3n);

    // An action context carries the id as a canonical decimal string.
    root.render(<Application target="2" />);
    root.flush();
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(2n);
  } finally {
    await app.close();
    root.unmount();
  }
});

it("refuses a focus request when the host does not accept them", () => {
  const root = createRoot();
  try {
    expect(() => root.render(<Application target={3n} />)).toThrow(/react-adapter-render-failed/u);
  } finally {
    root.unmount();
  }
});
