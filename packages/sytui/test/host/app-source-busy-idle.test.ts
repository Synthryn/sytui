import { describe, expect, it } from "vitest";

import { createTerminalAppFacade, type TerminalFrameSource } from "../../src/host/index.ts";
import { fixture, resource } from "./app-fixture.ts";
import { frame } from "./frame-fixture.ts";

/** Frames after which a wait is taken to have no end. */
const ENDLESS = 40;

/** An app whose source changes again while each of its frames is drawn, up to `ENDLESS` frames. */
function busyApp() {
  const listeners = new Set<() => void>();
  const endless = Promise.withResolvers<void>();
  const drawn: string[] = [];
  let value = "start";
  const source: TerminalFrameSource<string, string> = {
    getSnapshot: () => value,
    render: (state) => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const change = (next: string): void => {
    value = next;
    for (const listener of listeners) listener();
  };
  let ticking = false;
  const state = fixture();
  const app = createTerminalAppFacade({
    host: state.host,
    interaction: state.interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    source,
    renderRoot: (root) => {
      drawn.push(root);
      if (drawn.length >= ENDLESS) endless.resolve();
      else if (ticking) queueMicrotask(() => change(`tick ${drawn.length}`));
      return frame(String(drawn.length), root.slice(0, 4).padEnd(4));
    },
  });
  return {
    app,
    change,
    drawn,
    endless: endless.promise.then(() => "has no end"),
    tick: () => {
      ticking = true;
      change("tick 0");
    },
  };
}

describe("waiting for an app that always has a next frame", () => {
  it("ends once what was asked for by then is drawn", async () => {
    const { app, change, drawn, endless, tick } = busyApp();
    await app.start();
    tick();
    change("asked");

    const idle = app.whenIdle().then(() => "ended");

    await expect(Promise.race([idle, endless])).resolves.toBe("ended");
    expect(drawn).toContain("asked");
    await endless;
    await app.close();
  });

  it("draws a change made while a frame was under way before it ends", async () => {
    const { app, change, drawn } = busyApp();
    await app.start();
    change("first");
    const first = app.whenIdle();
    await Promise.resolve();
    change("second");

    await app.whenIdle();

    expect(drawn.at(-1)).toBe("second");
    await first;
    await app.close();
  });
});
