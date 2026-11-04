import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type SytuiProcessFailureEvent,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
} from "../src/index.ts";
import { createSourceApp, runSourceApp } from "../src/host-app.ts";
import { staticSource } from "./support/frame-producer.ts";

class TestInput extends EventEmitter {
  readonly columns = 20;
  readonly isTTY = true;
  readonly rawCalls: boolean[] = [];
  readonly rows = 4;
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter {
  readonly bytes: number[] = [];
  readonly columns = 20;
  readonly isTTY = true;
  readonly rows = 4;

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

class TestProcessHooks implements SytuiProcessHooks {
  readonly #listeners = new Map<SytuiProcessSignal, Set<() => void>>();
  readonly #failureListeners = new Map<SytuiProcessFailureEvent, Set<(cause: unknown) => void>>();

  on(signal: SytuiProcessSignal, listener: () => void): this {
    const listeners = this.#listeners.get(signal) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(signal, listeners);
    return this;
  }

  removeListener(signal: SytuiProcessSignal, listener: () => void): this {
    this.#listeners.get(signal)?.delete(listener);
    return this;
  }

  raise(_signal: SytuiProcessSignal): void {}

  onFailure(event: SytuiProcessFailureEvent, listener: (cause: unknown) => void): this {
    const listeners = this.#failureListeners.get(event) ?? new Set<(cause: unknown) => void>();
    listeners.add(listener);
    this.#failureListeners.set(event, listeners);
    return this;
  }

  removeFailureListener(event: SytuiProcessFailureEvent, listener: (cause: unknown) => void): this {
    this.#failureListeners.get(event)?.delete(listener);
    return this;
  }

  rethrow(_cause: unknown): void {}

  emit(signal: SytuiProcessSignal): void {
    for (const listener of this.#listeners.get(signal) ?? []) listener();
  }

  listenerCount(signal: SytuiProcessSignal): number {
    return this.#listeners.get(signal)?.size ?? 0;
  }
}

async function withTimeout<Value>(operation: Promise<Value>): Promise<Value> {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => timeout.reject(new Error("run did not settle")), 100);
  try {
    return await Promise.race([operation, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitForInputListener(input: TestInput, running: Promise<unknown>): Promise<void> {
  const listenerCount = input.listenerCount("data");
  expect(listenerCount).toBeLessThanOrEqual(1);
  if (listenerCount === 1) return;

  const ready = Promise.withResolvers<void>();
  // `newListener` fires before insertion; this continuation runs after `.on` completes.
  const observeListener = (eventName: string | symbol): void => {
    if (eventName !== "data") return;
    input.removeListener("newListener", observeListener);
    ready.resolve();
  };
  input.on("newListener", observeListener);

  try {
    await Promise.race([
      ready.promise,
      running.then(
        () => {
          throw new Error("run settled before its input listener attached");
        },
        (cause: unknown) => {
          throw cause;
        },
      ),
    ]);
  } finally {
    input.removeListener("newListener", observeListener);
  }
  expect(input.listenerCount("data")).toBe(1);
}

describe("run cancellation input readiness", () => {
  it("accepts one listener already attached", async () => {
    const input = new TestInput();
    input.on("data", () => undefined);

    await expect(
      waitForInputListener(input, new Promise<never>(() => undefined)),
    ).resolves.toBeUndefined();
    expect(input.listenerCount("newListener")).toBe(0);
  });

  it("rejects duplicate listeners already attached", async () => {
    const input = new TestInput();
    input.on("data", () => undefined);
    input.on("data", () => undefined);

    await expect(
      waitForInputListener(input, new Promise<never>(() => undefined)),
    ).rejects.toBeInstanceOf(Error);
    expect(input.listenerCount("data")).toBe(2);
    expect(input.listenerCount("newListener")).toBe(0);
  });

  it("waits for delayed listener registration without a deadline", async () => {
    const input = new TestInput();
    const registerListener = Promise.withResolvers<void>();
    const running = (async () => {
      await registerListener.promise;
      input.on("data", () => undefined);
      return "started";
    })();
    const readiness = waitForInputListener(input, running);
    let readinessSettled = false;
    void readiness.then(
      () => (readinessSettled = true),
      () => (readinessSettled = true),
    );

    await Promise.resolve();
    const settledBeforeRegistration = readinessSettled;
    registerListener.resolve();

    await readiness;
    await expect(running).resolves.toBe("started");
    expect(settledBeforeRegistration).toBe(false);
    expect(input.listenerCount("data")).toBe(1);
    expect(input.listenerCount("newListener")).toBe(0);
  });

  it("fails when run resolves before listener registration", async () => {
    const input = new TestInput();
    const running = Promise.withResolvers<void>();
    const readiness = waitForInputListener(input, running.promise);

    running.resolve();

    await expect(readiness).rejects.toThrow("run settled before its input listener attached");
    expect(input.listenerCount("newListener")).toBe(0);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("preserves run rejection before listener registration without leaking observers", async () => {
    const input = new TestInput();
    const running = Promise.withResolvers<void>();
    const failure = new Error("run failed before input listener startup");
    const readiness = waitForInputListener(input, running.promise);

    running.reject(failure);

    await expect(readiness).rejects.toBe(failure);
    expect(input.listenerCount("newListener")).toBe(0);
    expect(input.listenerCount("data")).toBe(0);
  });
});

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
      label: "an uppercase base-layout key",
      sequence: "\u001b[97::67;5u",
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
      source: staticSource(<text>ready</text>),
    });

    await waitForInputListener(input, running);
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
      source: staticSource(<text>ready</text>),
    });

    await waitForInputListener(input, running);
    input.emit("data", Uint8Array.from([0x0d]));
    await handlerStarted.promise;

    await expect(withTimeout(running)).resolves.toMatchObject({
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
      source: staticSource(<text>ready</text>),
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
    await expect(withTimeout(running)).resolves.toMatchObject({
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
    // eslint-disable-next-line prefer-const -- assigned after createSourceApp returns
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
      source: staticSource(<text>ready</text>),
    });
    selfApp = app;

    const starting = app.start();
    const running = app.run();
    await starting;
    await waitForInputListener(input, running);
    input.emit("data", Uint8Array.from([0x0d]));
    await handlerStarted.promise;

    await expect(withTimeout(running)).resolves.toMatchObject({
      outcome: "terminated",
      signal: "terminate",
    });
  });
});
