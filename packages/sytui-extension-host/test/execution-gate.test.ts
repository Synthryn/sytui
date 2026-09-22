import { normalizeJsonValue, serializeCanonicalJson, SYTUI_CORE_REVISION } from "@sytui/spec";
import { describe, expect, it } from "vitest";

import type { ComponentExecutionGate } from "../src/contracts.ts";
import type { ComponentSupervisor } from "../src/supervisor.ts";
import { captureExecutionGate, createComponentExecutionGate } from "../src/execution-gate.ts";
import { createComponentSupervisorForTest } from "./fixtures/supervisor.ts";
import { DeferredComponentRunner, HostileComponentRunner } from "./fixtures/hostile-component.ts";

interface MutableExecutionGate extends ComponentExecutionGate {
  readonly calls: number[];
}

function ownExecutionGate(): MutableExecutionGate {
  return {
    calls: [],
    run: async function (this: MutableExecutionGate, limitMicros, operation) {
      this.calls.push(limitMicros);
      return { kind: "completed", value: await operation() };
    },
  };
}

function requireCaptured(value: ComponentExecutionGate | null): ComponentExecutionGate {
  if (value === null) throw new Error("expected an execution gate capture");
  return value;
}

function requireDescriptor(
  value: PropertyDescriptor | undefined,
  message = "expected a property descriptor",
): PropertyDescriptor {
  if (value === undefined) throw new Error(message);
  return value;
}

function poisonArrayIterator(): () => void {
  const descriptor = requireDescriptor(
    Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator),
    "expected an Array iterator descriptor",
  );
  let restored = false;
  const restore = (): void => {
    if (restored) return;
    // oxlint-disable-next-line no-extend-native
    Object.defineProperty(Array.prototype, Symbol.iterator, descriptor);
    restored = true;
  };
  try {
    // oxlint-disable-next-line no-extend-native
    Object.defineProperty(Array.prototype, Symbol.iterator, {
      ...descriptor,
      value: () => ({
        next: () => ({ done: true, value: undefined }),
      }),
    });
  } catch (cause: unknown) {
    restore();
    throw cause;
  }
  return restore;
}

function arrayIteratorPoisoningExecutionGate(): ComponentExecutionGate {
  const delegate = createComponentExecutionGate();
  return {
    run(limitMicros, operation) {
      const restore = poisonArrayIterator();
      try {
        return delegate.run(limitMicros, operation);
      } finally {
        restore();
      }
    },
  };
}

function requireResult<Value>(value: Value | null): Value {
  if (value === null) throw new Error("execution gate did not return a promise");
  return value;
}

function defineOwnProperty(target: object, key: PropertyKey, descriptor: PropertyDescriptor): void {
  void Reflect.apply(Object.defineProperty, Object, [target, key, descriptor]);
}

function requireObjectPrototype(value: object | null): object {
  if (value === null) throw new Error("expected a Promise prototype");
  return value;
}

const objectGetPrototypeOf: (value: object) => object | null = Object.getPrototypeOf;

describe("execution gate admission", () => {
  it("bounds a pending operation and observes a completed operation", async () => {
    const gate = createComponentExecutionGate();
    const completed = await gate.run(100_000, () => Promise.resolve("completed"));

    expect(completed).toEqual({ kind: "completed", value: "completed" });

    let rejectPending: ((reason?: unknown) => void) | undefined;
    const pending = new Promise<never>((_resolve, reject) => {
      rejectPending = reject;
    });
    const deadline = await gate.run(1_000, () => pending);

    expect(deadline).toEqual({ kind: "deadline" });
    rejectPending?.(new Error("late operation failure"));
    await Promise.resolve();
  });

  it("settles a deadline without consulting the shared Array iterator", async () => {
    const gate = createComponentExecutionGate();
    let rejectPending: ((reason?: unknown) => void) | undefined;
    const pending = new Promise<never>((_resolve, reject) => {
      rejectPending = reject;
    });
    let result: Promise<Awaited<ReturnType<typeof gate.run>>> | null = null;
    const restore = poisonArrayIterator();
    try {
      result = gate.run(1_000, () => pending);
    } finally {
      restore();
    }
    await expect(requireResult(result)).resolves.toEqual({ kind: "deadline" });
    rejectPending?.(new Error("late operation failure"));
    await Promise.resolve();
  });

  it("does not invoke an operation for a non-positive deadline", async () => {
    const gate = createComponentExecutionGate();
    let calls = 0;

    const result = await gate.run(0, () => {
      calls += 1;
      return Promise.resolve("unreachable");
    });

    expect(result).toEqual({ kind: "deadline" });
    expect(calls).toBe(0);
  });

  it("retains captured Promise intrinsics when global methods are replaced", async () => {
    const gate = createComponentExecutionGate();
    let rejectPending: ((reason?: unknown) => void) | undefined;
    const pending = new Promise<never>((_resolve, reject) => {
      rejectPending = reject;
    });
    const promisePrototype = requireObjectPrototype(objectGetPrototypeOf(pending));
    const raceDescriptor = requireDescriptor(Object.getOwnPropertyDescriptor(Promise, "race"));
    const resolveDescriptor = requireDescriptor(
      Object.getOwnPropertyDescriptor(Promise, "resolve"),
    );
    const thenDescriptor = requireDescriptor(
      Object.getOwnPropertyDescriptor(promisePrototype, "then"),
    );

    Object.defineProperty(Promise, "race", {
      ...raceDescriptor,
      value: () => {
        throw new Error("tampered Promise.race was called");
      },
    });
    Object.defineProperty(Promise, "resolve", {
      ...resolveDescriptor,
      value: () => {
        throw new Error("tampered Promise.resolve was called");
      },
    });
    defineOwnProperty(promisePrototype, "then", {
      ...thenDescriptor,
      value: () => {
        throw new Error("tampered Promise.prototype.then was called");
      },
    });
    try {
      const result = gate.run(1_000, () => pending);
      Object.defineProperty(Promise, "race", raceDescriptor);
      Object.defineProperty(Promise, "resolve", resolveDescriptor);
      defineOwnProperty(promisePrototype, "then", thenDescriptor);
      await expect(result).resolves.toEqual({ kind: "deadline" });
    } finally {
      Object.defineProperty(Promise, "race", raceDescriptor);
      Object.defineProperty(Promise, "resolve", resolveDescriptor);
      defineOwnProperty(promisePrototype, "then", thenDescriptor);
      rejectPending?.(new Error("late operation failure"));
    }
  });

  it("captures an own data method and keeps its original receiver", async () => {
    const gate = ownExecutionGate();
    const captured = requireCaptured(captureExecutionGate(gate));
    gate.run = () => Promise.resolve({ kind: "deadline" });

    const result = await captured.run(37, () => Promise.resolve("completed"));

    expect(result).toEqual({ kind: "completed", value: "completed" });
    expect(gate.calls).toEqual([37]);
    expect(Object.getOwnPropertyDescriptor(captured, "run")?.value).not.toBe(
      Object.getOwnPropertyDescriptor(gate, "run")?.value,
    );
    expect(Object.getPrototypeOf(captured)).toBeNull();
    expect(Object.isFrozen(captured)).toBe(true);
  });

  it("rejects own accessors without invoking the getter", () => {
    let getterCalls = 0;
    const gate = {};
    Object.defineProperty(gate, "run", {
      configurable: true,
      get: () => {
        getterCalls += 1;
        return () => Promise.resolve({ kind: "deadline" as const });
      },
    });

    expect(captureExecutionGate(gate)).toBeNull();
    expect(getterCalls).toBe(0);
  });

  it("rejects inherited methods and accessors without invoking them", () => {
    let getterCalls = 0;
    let methodCalls = 0;
    const prototype = {
      run: () => {
        methodCalls += 1;
        return Promise.resolve({ kind: "deadline" as const });
      },
    };
    Object.defineProperty(prototype, "run", {
      configurable: true,
      get: () => {
        getterCalls += 1;
        return () => Promise.resolve({ kind: "deadline" as const });
      },
    });
    const gate: object = {};
    Object.setPrototypeOf(gate, prototype);

    expect(captureExecutionGate(gate)).toBeNull();
    expect(getterCalls).toBe(0);
    expect(methodCalls).toBe(0);
  });

  it("retains the captured method after own and inherited hook mutation", async () => {
    const prototype: Record<string, unknown> = {};
    let setterCalls = 0;
    Object.defineProperty(prototype, "run", {
      configurable: true,
      get: () => () => Promise.resolve({ kind: "deadline" as const }),
      set: () => {
        setterCalls += 1;
      },
    });
    const gate: Record<string, unknown> = {};
    Object.setPrototypeOf(gate, prototype);
    gate.calls = [];
    const originalGate = ownExecutionGate();
    Object.defineProperty(gate, "run", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: Object.getOwnPropertyDescriptor(originalGate, "run")?.value,
    });
    const captured = requireCaptured(captureExecutionGate(gate));

    gate.run = () => Promise.resolve({ kind: "deadline" as const });
    delete gate.run;
    gate.run = () => Promise.resolve({ kind: "deadline" as const });

    const result = await captured.run(19, () => Promise.resolve("original"));

    expect(result).toEqual({ kind: "completed", value: "original" });
    expect(setterCalls).toBe(1);
  });
});

function dispatchInput(host: ComponentSupervisor): string {
  const normalized = normalizeJsonValue({
    instanceId: host.snapshot.instanceId,
    generation: host.snapshot.generation,
    expectedRevision: host.snapshot.committedRevision,
    payload: { command: "refresh" },
  });
  if (!normalized.ok) throw new Error("component dispatch fixture is not canonical JSON");
  return serializeCanonicalJson(normalized.value);
}

describe("execution gate supervisor integration", () => {
  const TEST_RESOURCE_PROFILE = {
    profileId: "component.test:0.1",
    revision: "0.1",
    memoryBytes: 64 * 1024 * 1024,
    stackBytes: 1024 * 1024,
    executionMicros: 1000,
    hostCallMicros: 500,
    messageBytes: 4096,
    sceneNodes: 8,
    sceneDepth: 8,
    pendingTasks: 2,
    eventsPerSecond: 8,
    outputBytes: 100_000,
    terminalOperations: 0,
    writeBoundaries: 0,
    persistentStateBytes: 0,
    restartsPerMinute: 2,
  };

  function testManifest(): unknown {
    return {
      manifestRevision: "0.1",
      packageId: "example.component",
      artifactVersion: "1.0.0",
      artifactDigest: "a".repeat(64),
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
      semanticHash: "b".repeat(64),
      extensionApi: ">=0.4 <0.5",
      contributionId: "example.surface",
      installationId: "install.test",
      instanceId: "instance.test",
      displayName: "Example component",
      extensionClass: "component",
      imports: [],
      capabilityRequests: [],
      resourceProfile: TEST_RESOURCE_PROFILE,
      stateSchemaRevision: "0",
      platforms: ["universal"],
      licenseExpression: "MIT",
      publisher: { name: "Example", source: "https://example.test/sytui" },
      provenanceDigest: null,
    };
  }

  function testPolicy(): unknown {
    return {
      importAllowlist: [],
      supportedCapabilities: [],
      applicationCapabilities: [],
      userCapabilities: [],
      resourceLimits: TEST_RESOURCE_PROFILE,
      extensionApiVersion: "0.4",
    };
  }

  function testHost(runner: HostileComponentRunner | DeferredComponentRunner): ComponentSupervisor {
    const result = createComponentSupervisorForTest(
      testManifest(),
      testPolicy(),
      runner,
      arrayIteratorPoisoningExecutionGate(),
    );
    if (!result.ok) throw new Error(`unexpected Component failure: ${result.error.code}`);
    return result.value;
  }

  it("settles pending start and cleanup reports with a poisoned Array iterator", async () => {
    const runner = new DeferredComponentRunner();
    const host = testHost(runner);
    const starting = host.start();
    await Promise.resolve();
    await Promise.resolve();

    expect(runner.starts).toHaveLength(1);
    expect(await starting).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_DEADLINE", operation: "component.execute" },
    });
    expect(host.snapshot).toMatchObject({ phase: "failed", cleanupFailed: false });
    runner.rejectStart(new Error("late start failure"));
    await Promise.resolve();
  });

  it("settles pending turn and cleanup reports with a poisoned Array iterator", async () => {
    const runner = new DeferredComponentRunner();
    const host = testHost(runner);
    const starting = host.start();
    await Promise.resolve();
    await Promise.resolve();
    runner.resolveStart();
    expect((await starting).ok).toBe(true);

    const turning = host.dispatch(dispatchInput(host));
    await Promise.resolve();
    await Promise.resolve();
    expect(runner.turns).toHaveLength(1);
    expect(await turning).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_DEADLINE", operation: "component.execute" },
    });
    expect(host.snapshot).toMatchObject({ phase: "failed", cleanupFailed: false });
    runner.rejectTurn(new Error("late turn failure"));
    await Promise.resolve();
  });

  it("settles pending stop and forced cleanup with a poisoned Array iterator", async () => {
    const runner = new HostileComponentRunner();
    runner.neverStop = true;
    const host = testHost(runner);
    expect((await host.start()).ok).toBe(true);

    expect(await host.close()).toEqual({
      ok: true,
      value: { alreadyClosed: false, cleanupFailed: true },
    });
    expect(runner.stops).toHaveLength(1);
    expect(runner.forcedDisposals).toHaveLength(1);
    expect(host.snapshot.phase).toBe("closed");
  });

  it("settles pending force disposal and cleanup errors with a poisoned Array iterator", async () => {
    const runner = new HostileComponentRunner();
    runner.neverStop = true;
    runner.neverForceDispose = true;
    const host = testHost(runner);
    expect((await host.start()).ok).toBe(true);

    expect(await host.close()).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_COMPONENT_RUNNER_DIED",
        operation: "component.close",
        terminalOutcome: "failed",
      },
    });
    expect(runner.stops).toHaveLength(1);
    expect(runner.forcedDisposals).toHaveLength(1);
    expect(host.snapshot).toMatchObject({
      phase: "failed",
      cleanupFailed: true,
      presentation: { restart: "close-pending" },
    });
  });
});
