import { EventEmitter } from "node:events";
import { createElement, useEffect, useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  Button,
  run,
  Text,
  type SytuiOwnedProcessHooks,
  type SytuiProcessFailureEvent,
  type SytuiProcessSignal,
} from "@synthryn/sytui";
import { createHostedApp } from "../../src/host-internal.ts";
import { useApp, useCapabilities, useClipboard } from "../../src/react/index.ts";

describe("React application ownership", () => {
  it("renders React state, receives terminal input and releases effects on close", async () => {
    const input = Object.assign(new EventEmitter(), {
      isTTY: false,
      pause: (): void => undefined,
      resume: (): void => undefined,
    });
    let terminal = "";
    let cleanups = 0;
    const output = Object.assign(new EventEmitter(), {
      isTTY: false,
      columns: 30,
      rows: 4,
      write: (bytes: Uint8Array): boolean => {
        terminal += Buffer.from(bytes).toString("utf8");
        return true;
      },
    });
    function Counter(): ReactElement {
      const [count, setCount] = useState(0);
      useEffect(() => () => void (cleanups += 1), []);
      return createElement(
        Button,
        { id: "counter", onPress: () => setCount((value) => value + 1) },
        `Count ${count}`,
      );
    }
    const app = createHostedApp({
      element: createElement(Counter),
      advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
    });
    try {
      await app.start();
      await app.whenIdle();
      expect(terminal).toContain("Count 0");
      terminal = "";
      input.emit("data", Buffer.from("\r"));
      const step = await app.step();
      await app.whenIdle();
      expect(step.outcome).toBe("events");
      expect(terminal).toContain("1");
      expect(
        app.interaction.artifacts?.accessibility.nodes.some((node) => node.name === "Count 1"),
      ).toBe(true);
    } finally {
      expect((await app.close()).outcome).toBe("closed");
    }
    expect(cleanups).toBe(1);
    await app.close();
    expect(cleanups).toBe(1);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("never mounts the React tree when host construction rejects its options", () => {
    let mounts = 0;
    let cleanups = 0;
    function Screen(): ReactElement {
      useEffect(() => {
        mounts += 1;
        return () => void (cleanups += 1);
      }, []);
      return createElement(Text, null, "ready");
    }
    expect(() =>
      createHostedApp({
        element: createElement(Screen),
        advanced: { footerHeight: 0, screenMode: "split-footer" },
      }),
    ).toThrow(Error);
    // The first render waits for the lazily built Tailwind compiler, so the rejected
    // tree never runs an effect; any effect that did run would be cleaned exactly once.
    expect(mounts).toBe(0);
    expect(cleanups).toBe(mounts);
  });

  describe("run process ownership", () => {
    class ProcessBoundary implements SytuiOwnedProcessHooks {
      readonly supportedSignals = ["SIGINT", "SIGTERM"] as const;
      readonly raised: SytuiProcessSignal[] = [];
      readonly rethrown: unknown[] = [];
      readonly signals = new Map<SytuiProcessSignal, Set<() => void>>();
      readonly failures = new Map<SytuiProcessFailureEvent, Set<(cause: unknown) => void>>();
      on(signal: SytuiProcessSignal, listener: () => void): this {
        this.signals.set(signal, (this.signals.get(signal) ?? new Set()).add(listener));
        return this;
      }
      removeListener(signal: SytuiProcessSignal, listener: () => void): this {
        this.signals.get(signal)?.delete(listener);
        return this;
      }
      raise(signal: SytuiProcessSignal): void {
        this.raised.push(signal);
      }
      onFailure(event: SytuiProcessFailureEvent, listener: (cause: unknown) => void): this {
        this.failures.set(event, (this.failures.get(event) ?? new Set()).add(listener));
        return this;
      }
      removeFailureListener(event: SytuiProcessFailureEvent, listener: (cause: unknown) => void) {
        this.failures.get(event)?.delete(listener);
        return this;
      }
      rethrow(cause: unknown): void {
        this.rethrown.push(cause);
      }
      emit(signal: SytuiProcessSignal): void {
        for (const listener of this.signals.get(signal) ?? []) listener();
      }
      emitFailure(event: SytuiProcessFailureEvent, cause: unknown): void {
        for (const listener of this.failures.get(event) ?? []) listener(cause);
      }
      count(signal: SytuiProcessSignal): number {
        return this.signals.get(signal)?.size ?? 0;
      }
      failureCount(event: SytuiProcessFailureEvent): number {
        return this.failures.get(event)?.size ?? 0;
      }
    }

    function harness() {
      const rawCalls: boolean[] = [];
      const input = Object.assign(new EventEmitter(), {
        isTTY: true,
        columns: 30,
        rows: 4,
        isRaw: false,
        pause: (): void => undefined,
        resume: (): void => undefined,
        setRawMode(enabled: boolean) {
          rawCalls.push(enabled);
          return input;
        },
      });
      const output = Object.assign(new EventEmitter(), {
        isTTY: true,
        columns: 30,
        rows: 4,
        write: (): boolean => true,
      });
      const process = new ProcessBoundary();
      const counters = { cleanups: 0 };
      function Screen(): ReactElement {
        useEffect(() => () => void (counters.cleanups += 1), []);
        return createElement(Text, null, "ready");
      }
      const exited = run(createElement(Screen), {
        advanced: {
          input,
          output,
          environment: {
            inputIsTTY: true,
            outputIsTTY: true,
            platform: "linux",
            rawModeAvailable: true,
            term: "xterm-256color",
          },
          interrupts: { process },
        },
      }).waitUntilExit();
      return { input, process, rawCalls, counters, exited };
    }

    it("restores the terminal, unmounts React and re-raises a fatal signal", async () => {
      const { input, process, rawCalls, counters, exited } = harness();
      await vi.waitFor(() => expect(input.listenerCount("data")).toBe(1), { timeout: 1000 });
      expect(process.count("SIGTERM")).toBe(1);
      process.emit("SIGTERM");

      await expect(exited).resolves.toMatchObject({
        outcome: "terminated",
        signal: "SIGTERM",
        close: { outcome: "closed" },
      });
      expect(rawCalls).toEqual([true, false]);
      expect(process.raised).toEqual(["SIGTERM"]);
      expect(counters.cleanups).toBe(1);
      expect(process.count("SIGTERM")).toBe(0);
      expect(input.listenerCount("data")).toBe(0);
    });

    it("restores the terminal before re-raising an uncaught failure", async () => {
      const { input, process, rawCalls, counters, exited } = harness();
      const failure = new Error("fatal react app failure");
      await vi.waitFor(() => expect(input.listenerCount("data")).toBe(1), { timeout: 1000 });
      expect(process.failureCount("uncaughtException")).toBe(1);
      process.emitFailure("uncaughtException", failure);

      await expect(exited).resolves.toMatchObject({ outcome: "closed" });
      expect(rawCalls).toEqual([true, false]);
      expect(process.rethrown).toEqual([failure]);
      expect(counters.cleanups).toBe(1);
      expect(process.failureCount("uncaughtException")).toBe(0);
    });

    it("rejects without mounting React when the host cannot be constructed", async () => {
      let cleanups = 0;
      function Screen(): ReactElement {
        useEffect(() => () => void (cleanups += 1), []);
        return createElement(Text, null, "ready");
      }
      await expect(
        run(createElement(Screen), {
          advanced: { footerHeight: 0, screenMode: "split-footer" },
        }).waitUntilExit(),
      ).rejects.toThrow(Error);
      // The tree first renders once the host exists, so nothing mounted and nothing leaks.
      expect(cleanups).toBe(0);
    });

    it("closes through useApp().exit() and serves the clipboard and capability hooks", async () => {
      const rawCalls: boolean[] = [];
      const input = Object.assign(new EventEmitter(), {
        isTTY: true,
        columns: 30,
        rows: 4,
        isRaw: false,
        pause: (): void => undefined,
        resume: (): void => undefined,
        setRawMode(enabled: boolean) {
          rawCalls.push(enabled);
          return input;
        },
      });
      const output = Object.assign(new EventEmitter(), {
        isTTY: true,
        columns: 30,
        rows: 4,
        write: (): boolean => true,
      });
      const seen: { clipboard?: unknown; pointer?: unknown } = {};
      function Screen(): ReactElement {
        const app = useApp();
        const clipboard = useClipboard();
        const capabilities = useCapabilities();
        useEffect(() => {
          void clipboard.write("copied").then((receipt) => {
            seen.clipboard = receipt;
            seen.pointer = capabilities.pointer.feature;
            app.exit();
            return undefined;
          });
        }, [app, clipboard, capabilities]);
        return createElement(Text, null, "ready");
      }
      const handle = run(createElement(Screen), {
        advanced: {
          input,
          output,
          environment: {
            inputIsTTY: true,
            outputIsTTY: true,
            platform: "linux",
            rawModeAvailable: true,
            term: "xterm-256color",
          },
          interrupts: { enabled: false },
        },
      });
      await expect(handle.waitUntilExit()).resolves.toMatchObject({ outcome: "closed" });
      expect(seen.pointer).toBe("mouse");
      expect(seen.clipboard).toHaveProperty("ok");
      expect(rawCalls).toEqual([true, false]);
      expect(input.listenerCount("data")).toBe(0);
    });

    it("suspends through useApp().suspend() and re-enters raw mode on continue", async () => {
      const rawCalls: boolean[] = [];
      const input = Object.assign(new EventEmitter(), {
        isTTY: true,
        columns: 30,
        rows: 4,
        isRaw: false,
        pause: (): void => undefined,
        resume: (): void => undefined,
        setRawMode(enabled: boolean) {
          rawCalls.push(enabled);
          return input;
        },
      });
      const output = Object.assign(new EventEmitter(), {
        isTTY: true,
        columns: 30,
        rows: 4,
        write: (): boolean => true,
      });
      const signals = new EventEmitter();
      const stop = vi.fn<() => void>();
      const controls: { suspend?: () => void } = {};
      function Screen(): ReactElement {
        const app = useApp();
        useEffect(() => {
          controls.suspend = () => app.suspend();
        }, [app]);
        return createElement(Text, null, "ready");
      }
      const handle = run(createElement(Screen), {
        advanced: {
          input,
          output,
          environment: {
            inputIsTTY: true,
            outputIsTTY: true,
            platform: "linux",
            rawModeAvailable: true,
            term: "xterm-256color",
          },
          interrupts: {
            enabled: false,
            jobControl: true,
            jobControlSource: signals,
            jobControlStop: stop,
          },
        },
      });
      await vi.waitFor(() => expect(controls.suspend).toBeTypeOf("function"), { timeout: 1000 });
      await handle.whenIdle();
      controls.suspend?.();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(rawCalls).toEqual([true, false]);
      signals.emit("SIGCONT");
      await handle.whenIdle();
      expect(rawCalls).toEqual([true, false, true]);
      handle.exit();
      await expect(handle.waitUntilExit()).resolves.toMatchObject({ outcome: "closed" });
    });
  });
});
