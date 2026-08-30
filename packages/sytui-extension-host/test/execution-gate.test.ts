import { describe, expect, it } from "vitest";

import type { ComponentExecutionGate } from "../src/contracts.ts";
import { captureExecutionGate, createComponentExecutionGate } from "../src/execution-gate.ts";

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

function requireDescriptor(value: PropertyDescriptor | undefined): PropertyDescriptor {
  if (value === undefined) throw new Error("expected a Promise.race descriptor");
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
