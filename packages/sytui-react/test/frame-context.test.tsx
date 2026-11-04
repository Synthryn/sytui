import { EventEmitter } from "node:events";
import { useRef, useState, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { VirtualizationController } from "@sytui/controllers";
import { Button, ScrollArea, createRoot, useRenderContext } from "@sytui/react";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const AREA_ID = 10n;

function terminal() {
  const input = Object.assign(new EventEmitter(), {
    isTTY: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: false,
    columns: 30,
    rows: 8,
    write: (_bytes: Uint8Array | string): boolean => true,
  });
  return { input, output };
}

/** A log view that applies a queued scroll in render, as a chat transcript does. */
function setup() {
  const controller = new VirtualizationController({ itemCount: 40, viewportSize: 5 });
  const probe = {
    queued: null as number | null,
    bump: (): void => undefined,
    /** Renders that had a scroll queued but no current geometry to apply it with. */
    blindRenders: 0,
    appliedWith: 0,
    lastTransaction: null as string | null,
  };
  function Log(): ReactElement {
    const [tick, setTick] = useState(0);
    const bump = useRef(setTick);
    probe.bump = () => bump.current((value) => value + 1);
    const { measuredScrollFor } = useRenderContext();
    const measured = measuredScrollFor?.(AREA_ID.toString(10)) ?? null;
    // The hook's own type must carry a commit the controller accepts, without a cast.
    const commit: Parameters<VirtualizationController["syncMeasuredCommit"]>[0] | null =
      measured?.commit ?? null;
    probe.lastTransaction = commit?.transaction ?? null;
    if (probe.queued !== null) {
      if (measured === null) probe.blindRenders += 1;
      else {
        controller.scrollTo(probe.queued);
        probe.queued = null;
        probe.appliedWith += 1;
      }
    }
    return (
      <view>
        <Button
          id={1n}
          label={`Queue ${tick}`}
          commandId="log.queue"
          onAction={() => {
            probe.queued = 12;
            probe.bump();
          }}
        />
        <ScrollArea
          id={AREA_ID}
          controller={controller}
          style={{ layout: { height: { kind: "cells", value: 5 } } }}
        >
          {Array.from({ length: 40 }, (_, index) => (
            <Button key={index} label={`line ${index}`} />
          ))}
        </ScrollArea>
      </view>
    );
  }
  return { controller, probe, Log };
}

async function start(element: ReactElement) {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const { input, output } = terminal();
  const root = createRoot();
  root.render(element);
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  await app.start();
  await app.whenIdle();
  return { app, root };
}

it("renders a state change of an unrelated source with the next frame's measured scroll", async () => {
  const { controller, probe, Log } = setup();
  const { app, root } = await start(<Log />);
  try {
    expect(controller.snapshot.offset).toBe(0);
    // A timer, store or effect changes state while a scroll is queued.
    probe.queued = 12;
    probe.bump();
    await vi.waitFor(async () => {
      await app.whenIdle();
      expect(probe.queued).toBeNull();
    });
    expect(probe.blindRenders).toBe(0);
    expect(probe.appliedWith).toBe(1);
    expect(controller.snapshot.offset).toBe(12);
  } finally {
    await app.close();
    root.unmount();
    controller.dispose();
  }
});

it("applies a scroll queued by an action in the action's own render", async () => {
  const { controller, probe, Log } = setup();
  const { app, root } = await start(<Log />);
  try {
    await app.interaction.dispatchAsync({
      type: "key",
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
    });
    await vi.waitFor(async () => {
      await app.whenIdle();
      expect(probe.queued).toBeNull();
    });
    // The action's render runs between frames with the previous frame's
    // reader, which resolves against the latest accepted commit, so it is not
    // blind and consumes the queued scroll itself.
    expect(probe.blindRenders).toBe(0);
    expect(probe.appliedWith).toBe(1);
    expect(probe.lastTransaction).not.toBeNull();
    expect(controller.snapshot.offset).toBe(12);
  } finally {
    await app.close();
    root.unmount();
    controller.dispose();
  }
});
