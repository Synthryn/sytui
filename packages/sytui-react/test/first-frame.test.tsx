import { EventEmitter } from "node:events";
import { createElement, useEffect, useState, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Text as NativeText } from "@sytui/ui";
import { NativeSource, Text, createRoot, useRenderContext } from "@sytui/react";
import { createTestFrameSource } from "../../sytui/test/support/frame-producer.ts";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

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
    write: (_bytes: Uint8Array | string): boolean => true,
  });
  return { input, output };
}

/** Start `element` on a terminal whose size differs from the render context's default. */
async function startFrames(element: ReactElement, columns: number, rows: number) {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const frames: Array<{ columns: number; rows: number }> = [];
  const root = createRoot({ onCommitted: (frame) => frames.push(frame.viewport) });
  root.render(element);
  const { input, output } = terminal(columns, rows);
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    render: { defaultViewport: { columns, rows } },
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  await app.start();
  await app.whenIdle();
  return { app, root, frames };
}

function Viewport(): ReactElement {
  const { viewport } = useRenderContext();
  return createElement(Text, null, `${viewport.columns}x${viewport.rows}`);
}

it("publishes the first frame once with the host's viewport for a component that reads it", async () => {
  const { app, root, frames } = await startFrames(createElement(Viewport), 30, 8);
  try {
    expect(frames).toEqual([{ columns: 30, rows: 8 }]);
  } finally {
    await app.close();
    root.unmount();
  }
});

it("renders an embedded native source once, for the host's viewport, in the first frame", async () => {
  const rendered: Array<{ columns: number; rows: number }> = [];
  const source = createTestFrameSource({
    initialState: 0,
    render: (_state, context) => {
      rendered.push({ ...(context?.viewport ?? { columns: 0, rows: 0 }) });
      return NativeText({ text: "native" });
    },
  });
  const { app, root, frames } = await startFrames(createElement(NativeSource, { source }), 30, 8);
  try {
    expect(frames).toEqual([{ columns: 30, rows: 8 }]);
    expect(rendered).toEqual([{ columns: 30, rows: 8 }]);
  } finally {
    await app.close();
    root.unmount();
    source.dispose();
  }
});

it("renders state an effect keeps queueing while the first frame flushes", async () => {
  const shown: number[] = [];
  const STEPS = 20;
  function Cascade(): ReactElement {
    const { viewport } = useRenderContext();
    const [step, setStep] = useState(0);
    useEffect(() => {
      if (step < STEPS) setStep(step + 1);
    }, [step]);
    shown.push(step);
    return createElement(Text, null, `${viewport.columns} ${step}`);
  }
  const { app, root, frames } = await startFrames(createElement(Cascade), 30, 8);
  try {
    await vi.waitFor(() => expect(shown.at(-1)).toBe(STEPS));
    await app.whenIdle();
    // The effect chain is longer than one frame flushes, so the rest renders in later frames,
    // but the chain does not publish a frame per step.
    expect(frames.length).toBeLessThan(STEPS);
    expect(root.snapshot.status).toBe("active");
  } finally {
    await app.close();
    root.unmount();
  }
});
