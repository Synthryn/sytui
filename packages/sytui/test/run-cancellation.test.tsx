import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSourceApp } from "../src/host-app.ts";
import { runSourceApp } from "../src/host-run.ts";
import { TestInput, TestOutput, TestProcessHooks, waitForInput } from "./public-facade-fixtures.ts";
import { staticSource } from "./support/host-source.ts";

describe("sytui run lifecycle cancellation", () => {
  beforeEach(() => {
    vi.stubEnv("COLORTERM", "");
    vi.stubEnv("NO_COLOR", "");
    vi.stubEnv("TERM", "xterm-256color");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    {
      label: "an uppercase primary key",
      sequence: "\u001b[67;5u",
    },
    {
      // 1089 is the Cyrillic letter on the physical C key.
      label: "an uppercase base-layout key of a Cyrillic letter",
      sequence: "\u001b[1089::67;5u",
    },
  ])("closes and restores terminal modes for Kitty Ctrl-C from $label", async ({ sequence }) => {
    const input = new TestInput();
    const output = new TestOutput();
    let keyCalls = 0;
    const running = runSourceApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        output,
      },
      interactionOptions: {
        onKey: () => {
          keyCalls += 1;
        },
      },
      source: staticSource(<span>ready</span>),
    });

    await waitForInput(input);
    input.emit("data", new TextEncoder().encode(sequence));

    await expect(running).resolves.toMatchObject({ outcome: "closed", inputEvents: 1 });
    expect(input.rawCalls).toEqual([true, false]);
    expect(keyCalls).toBe(0);
    expect(new TextDecoder().decode(Uint8Array.from(output.bytes))).toContain("\u001b[?1049l");
  });

  it("closes runSourceApp when an async key handler never settles", async () => {
    const input = new TestInput();
    const processHooks = new TestProcessHooks();
    const handlerStarted = Promise.withResolvers<void>();
    const never = new Promise<boolean>(() => undefined);
    const running = runSourceApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        interrupts: { process: processHooks },
        output: new TestOutput(),
      },
      interactionOptions: {
        onKeyAsync: () => {
          handlerStarted.resolve();
          processHooks.emit("SIGTERM");
          return never;
        },
      },
      source: staticSource(<span>ready</span>),
    });

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x0d]));
    await handlerStarted.promise;

    await expect(running).resolves.toMatchObject({
      outcome: "terminated",
      signal: "SIGTERM",
      close: { outcome: "uncertain" },
    });
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("returns a typed termination receipt for a terminate interaction", async () => {
    const input = new TestInput();
    const processHooks = new TestProcessHooks();
    const app = createSourceApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        interrupts: { process: processHooks },
        output: new TestOutput(),
      },
      source: staticSource(<span>ready</span>),
    });

    const starting = app.start();
    const running = app.run();
    await starting;
    expect(input.listenerCount("data")).toBe(1);
    const dispatch = app.interaction.dispatch({
      routeGeneration: "1",
      signal: "terminate",
      type: "signal",
    });
    expect(dispatch).toMatchObject({ ok: true });
    await expect(running).resolves.toMatchObject({
      outcome: "terminated",
      signal: "terminate",
      close: { outcome: "closed" },
    });
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("closes an owned run from a callback-issued signal without waiting on its own queue slot", async () => {
    const input = new TestInput();
    const processHooks = new TestProcessHooks();
    const handlerStarted = Promise.withResolvers<void>();
    let selfApp: ReturnType<typeof createSourceApp> | undefined;
    const app = createSourceApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        interrupts: { process: processHooks },
        output: new TestOutput(),
      },
      interactionOptions: {
        onKeyAsync: async () => {
          handlerStarted.resolve();
          await selfApp?.interaction
            .dispatchAsync({ routeGeneration: "1", signal: "terminate", type: "signal" })
            .catch(() => undefined);
          return true;
        },
      },
      source: staticSource(<span>ready</span>),
    });
    selfApp = app;

    const starting = app.start();
    const running = app.run();
    await starting;
    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x0d]));
    await handlerStarted.promise;

    await expect(running).resolves.toMatchObject({
      outcome: "terminated",
      signal: "terminate",
    });
  });
});
