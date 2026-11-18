import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installInterruptHandlers, SHUTDOWN_WATCHDOG_MS } from "../src/app-process-boundary.ts";
import type { SytuiOwnedProcessHooks, SytuiProcessSignal } from "../src/index.ts";

interface Boundary {
  readonly hooks: SytuiOwnedProcessHooks;
  readonly raised: SytuiProcessSignal[];
  readonly listening: () => number;
  readonly deliver: (signal: SytuiProcessSignal) => void;
}

function boundary(): Boundary {
  const listeners = new Map<SytuiProcessSignal, Set<() => void>>();
  const raised: SytuiProcessSignal[] = [];
  const hooks: SytuiOwnedProcessHooks = {
    on: (signal, listener): void => {
      const set = listeners.get(signal) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(signal, set);
    },
    removeListener: (signal, listener): void => {
      listeners.get(signal)?.delete(listener);
    },
    supportedSignals: ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"],
    raise: (signal): void => {
      raised.push(signal);
    },
    onFailure: (): void => undefined,
    removeFailureListener: (): void => undefined,
    rethrow: (): void => undefined,
  };
  return {
    hooks,
    raised,
    listening: () => [...listeners.values()].reduce((count, set) => count + set.size, 0),
    deliver: (signal): void => {
      for (const listener of listeners.get(signal) ?? []) listener();
    },
  };
}

/** An app whose cleanup never finishes, as when restoring a dead terminal blocks. */
const hungApp = { close: (): Promise<never> => new Promise<never>(() => undefined) };

describe("shutdown watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends the process with the signal when cleanup outlives the bound", () => {
    const process = boundary();
    installInterruptHandlers(hungApp, undefined, undefined, process.hooks);
    process.deliver("SIGTERM");
    vi.advanceTimersByTime(SHUTDOWN_WATCHDOG_MS - 1);
    expect(process.raised).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(process.raised).toEqual(["SIGTERM"]);
    expect(process.listening()).toBe(0);
  });

  it("raises the most forceful signal seen while cleanup was pending", () => {
    const process = boundary();
    installInterruptHandlers(hungApp, undefined, undefined, process.hooks);
    process.deliver("SIGHUP");
    process.deliver("SIGQUIT");
    vi.advanceTimersByTime(SHUTDOWN_WATCHDOG_MS);
    expect(process.raised).toEqual(["SIGQUIT"]);
  });

  it("stands down when cleanup finishes in time", () => {
    const process = boundary();
    const remove = installInterruptHandlers(hungApp, undefined, undefined, process.hooks);
    process.deliver("SIGTERM");
    remove();
    vi.advanceTimersByTime(SHUTDOWN_WATCHDOG_MS * 2);
    expect(process.raised).toEqual([]);
  });

  it("never bounds an interactive interrupt, which may be waiting on the user", () => {
    const process = boundary();
    installInterruptHandlers(hungApp, undefined, undefined, process.hooks);
    process.deliver("SIGINT");
    vi.advanceTimersByTime(SHUTDOWN_WATCHDOG_MS * 2);
    expect(process.raised).toEqual([]);
    expect(process.listening()).toBeGreaterThan(0);
  });
});
