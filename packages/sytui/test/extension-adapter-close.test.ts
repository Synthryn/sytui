import { afterEach, describe, expect, it, vi } from "vitest";
import { serializeCanonicalJson } from "@sytui/spec";

import {
  componentFailure,
  componentSuccess,
  loadComponentRunnerHandle,
  type ComponentCloseReceipt,
  type ComponentExecutionGate,
  type ComponentHostResult,
  type ComponentRestartReceipt,
  type ComponentRunnerHandle,
  type ComponentStartReceipt,
  type ComponentSupervisor,
  type ComponentSupervisorSnapshot,
  type ComponentTaskReceipt,
  type ComponentTaskSettlementInput,
  type ComponentTurnReceipt,
} from "@sytui/extension-host";

import {
  createSytuiExtensionAdapter,
  type SytuiExtensionAdapter,
} from "../src/extension-adapter.ts";
import type { SytuiAdapterResult } from "../src/adapters.ts";

const mockState = vi.hoisted(() => {
  class MockComponentRunnerHandle {
    readonly kind = "mock" as const;
  }
  return {
    beforeSupervisorReturn: null as (() => void) | null,
    supervisorCreations: 0,
    supervisor: null as ComponentSupervisor | null,
    RunnerHandle: MockComponentRunnerHandle,
  };
});

vi.mock("@sytui/extension-host", () => {
  return {
    ComponentRunnerHandle: mockState.RunnerHandle,
    loadComponentRunnerHandle: () => ({
      ok: true as const,
      value: new mockState.RunnerHandle(),
    }),
    createComponentSupervisor: () => {
      mockState.supervisorCreations += 1;
      const supervisor = mockState.supervisor;
      if (supervisor === null) throw new Error("test supervisor is not configured");
      mockState.beforeSupervisorReturn?.();
      return { ok: true as const, value: supervisor };
    },
    componentSuccess: <Value>(value: Value) => ({ ok: true as const, value }),
    componentFailure: (
      code: string,
      errorClass: string,
      operation: string,
      expected: readonly string[],
      received: readonly string[],
      remedy: string,
      context: Readonly<{ readonly instanceId?: string; readonly generation?: string }> = {},
      retryability = "after-correction",
      terminalOutcome = "rejected",
    ) => ({
      ok: false as const,
      error: {
        code,
        class: errorClass,
        operation,
        instanceId: context.instanceId ?? null,
        generation: context.generation ?? null,
        expected,
        received,
        remedy,
        retryability,
        terminalOutcome,
        redacted: true as const,
      },
    }),
  };
});

const EMPTY_SNAPSHOT: ComponentSupervisorSnapshot = Object.freeze({
  phase: "running",
  instanceId: "sytui.extension-adapter-close-test",
  generation: "1",
  committedRevision: null,
  pendingTasks: 0,
  terminalTasks: Object.freeze([]),
  restartAttempts: 0,
  cleanupFailed: false,
  grantedCapabilities: Object.freeze([]),
  grantedCapabilityScopes: Object.freeze([]),
  presentation: Object.freeze({ kind: "empty" as const }),
});

function runnerHandle(): ComponentRunnerHandle {
  const result = loadComponentRunnerHandle(null);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function hostFailure<Value>(operation: string): ComponentHostResult<Value> {
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_STATE",
    "invalid-state",
    operation,
    ["an open test supervisor"],
    ["adapter close test"],
    "use the close test supervisor only for its close operation",
  );
}

class RetryableCloseSupervisor implements ComponentSupervisor {
  readonly snapshot = EMPTY_SNAPSHOT;
  #closeAttempts = 0;
  #resolveFirstClose: ((result: ComponentHostResult<ComponentCloseReceipt>) => void) | null = null;
  readonly #firstClose = new Promise<ComponentHostResult<ComponentCloseReceipt>>((resolve) => {
    this.#resolveFirstClose = resolve;
  });

  get closeAttempts(): number {
    return this.#closeAttempts;
  }

  start(): Promise<ComponentHostResult<ComponentStartReceipt>> {
    return Promise.resolve(hostFailure("component.start"));
  }

  dispatch(_value: string): Promise<ComponentHostResult<ComponentTurnReceipt>> {
    return Promise.resolve(hostFailure("component.turn"));
  }

  completeTask(_value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return hostFailure("component.task");
  }

  cancelTask(_value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return hostFailure("component.task");
  }

  restart(): Promise<ComponentHostResult<ComponentRestartReceipt>> {
    return Promise.resolve(hostFailure("component.restart"));
  }

  close(): Promise<ComponentHostResult<ComponentCloseReceipt>> {
    this.#closeAttempts += 1;
    if (this.#closeAttempts === 1) return this.#firstClose;
    return Promise.resolve(
      componentSuccess(Object.freeze({ alreadyClosed: false, cleanupFailed: true })),
    );
  }

  completeDelayedDisposal(): void {
    const resolve = this.#resolveFirstClose;
    if (resolve === null) throw new Error("first close is not pending");
    this.#resolveFirstClose = null;
    resolve(
      componentFailure(
        "SYTUI_COMPONENT_RUNNER_DIED",
        "host-failure",
        "component.close",
        ["runner cleanup acknowledgment"],
        ["rejected stop; delayed disposal pending"],
        "retry component.close after the isolated runner acknowledges cleanup",
        { instanceId: EMPTY_SNAPSHOT.instanceId, generation: EMPTY_SNAPSHOT.generation },
        "after-correction",
        "failed",
      ),
    );
  }
}

class SuccessfulCloseSupervisor implements ComponentSupervisor {
  readonly snapshot = EMPTY_SNAPSHOT;
  #closeAttempts = 0;
  #dispatchInput: string | null = null;

  get closeAttempts(): number {
    return this.#closeAttempts;
  }

  get dispatchInput(): string | null {
    return this.#dispatchInput;
  }

  start(): Promise<ComponentHostResult<ComponentStartReceipt>> {
    return Promise.resolve(hostFailure("component.start"));
  }

  dispatch(value: string): Promise<ComponentHostResult<ComponentTurnReceipt>> {
    this.#dispatchInput = value;
    return Promise.resolve(hostFailure("component.turn"));
  }

  completeTask(_value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return hostFailure("component.task");
  }

  cancelTask(_value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return hostFailure("component.task");
  }

  restart(): Promise<ComponentHostResult<ComponentRestartReceipt>> {
    return Promise.resolve(hostFailure("component.restart"));
  }

  close(): Promise<ComponentHostResult<ComponentCloseReceipt>> {
    this.#closeAttempts += 1;
    return Promise.resolve(
      componentSuccess(Object.freeze({ alreadyClosed: false, cleanupFailed: false })),
    );
  }
}

class MalformedCloseSupervisor implements ComponentSupervisor {
  readonly snapshot = EMPTY_SNAPSHOT;
  #closeAttempts = 0;

  get closeAttempts(): number {
    return this.#closeAttempts;
  }

  start(): Promise<ComponentHostResult<ComponentStartReceipt>> {
    return Promise.resolve(hostFailure("component.start"));
  }

  dispatch(_value: string): Promise<ComponentHostResult<ComponentTurnReceipt>> {
    return Promise.resolve(hostFailure("component.turn"));
  }

  completeTask(_value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return hostFailure("component.task");
  }

  cancelTask(_value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return hostFailure("component.task");
  }

  restart(): Promise<ComponentHostResult<ComponentRestartReceipt>> {
    return Promise.resolve(hostFailure("component.restart"));
  }

  close(): Promise<ComponentHostResult<ComponentCloseReceipt>> {
    this.#closeAttempts += 1;
    if (this.#closeAttempts === 1) {
      return Promise.resolve(
        // Deliberately malformed host output exercises adapter retry after a rejected mapping.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        { ok: false } as unknown as ComponentHostResult<ComponentCloseReceipt>,
      );
    }
    return Promise.resolve(
      componentSuccess(Object.freeze({ alreadyClosed: false, cleanupFailed: false })),
    );
  }
}

function requireAdapter(result: SytuiAdapterResult<SytuiExtensionAdapter>): SytuiExtensionAdapter {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function executionGate(): ComponentExecutionGate {
  return {
    run: async (_limitMicros, operation) => ({
      kind: "completed" as const,
      value: await operation(),
    }),
  };
}

function structuralSignal(
  onRemove: (listener: (() => void) | null, removed: () => void) => void,
  onAdd?: (listener: () => void) => void,
): AbortSignal {
  let listener: (() => void) | null = null;
  const signal = {
    aborted: false,
    addEventListener: (_type: string, next: () => void): void => {
      listener = next;
      onAdd?.(next);
    },
    removeEventListener: (_type: string, removed: () => void): void => {
      onRemove(listener, removed);
    },
  };
  // Deliberately provide a structural signal to exercise the untrusted boundary.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return signal as unknown as AbortSignal;
}

function throwingRegistrationSignal(onRemove: (sameListener: boolean) => void): AbortSignal {
  let listener: (() => void) | null = null;
  const signal = {
    aborted: false,
    addEventListener: (_type: string, next: () => void): never => {
      listener = next;
      throw new Error("signal registration failed");
    },
    removeEventListener: (_type: string, current: () => void): void => {
      onRemove(current === listener);
      listener = null;
    },
  };
  // Deliberately provide a structural signal to exercise the untrusted boundary.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return signal as unknown as AbortSignal;
}

function invokeRegisteredListener(listener: (() => void) | null): void {
  if (listener === null) throw new Error("owner signal was not registered");
  listener();
}

describe("public extension adapter close retry", () => {
  afterEach(() => {
    mockState.beforeSupervisorReturn = null;
    mockState.supervisorCreations = 0;
    mockState.supervisor = null;
  });

  it("forwards dispatch JSON text immediately to the private supervisor", async () => {
    const supervisor = new SuccessfulCloseSupervisor();
    mockState.supervisor = supervisor;
    const adapter = requireAdapter(
      createSytuiExtensionAdapter({
        manifest: null,
        policy: null,
        runner: runnerHandle(),
        executionGate: executionGate(),
      }),
    );
    const value =
      '{"expectedRevision":null,"generation":"1","instanceId":"instance.test","payload":{}}';

    const dispatched = adapter.dispatch(value);

    expect(supervisor.dispatchInput).toBe(value);
    await dispatched;
  });

  it("registers the owner signal before acquiring supervisor authority", () => {
    const supervisor = new SuccessfulCloseSupervisor();
    mockState.supervisor = supervisor;
    let removedRegisteredListener = false;

    const result = createSytuiExtensionAdapter({
      manifest: null,
      policy: null,
      runner: runnerHandle(),
      executionGate: executionGate(),
      signal: throwingRegistrationSignal((sameListener) => {
        removedRegisteredListener = sameListener;
      }),
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_INPUT_INVALID", redacted: true },
    });
    expect(removedRegisteredListener).toBe(true);
    expect(mockState.supervisorCreations).toBe(0);
    expect(supervisor.closeAttempts).toBe(0);
  });

  it("rolls back owner signal registration when supervisor creation fails", () => {
    let removed = false;

    const result = createSytuiExtensionAdapter({
      manifest: null,
      policy: null,
      runner: runnerHandle(),
      executionGate: executionGate(),
      signal: structuralSignal(() => {
        removed = true;
      }),
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_INPUT_INVALID", redacted: true },
    });
    expect(mockState.supervisorCreations).toBe(1);
    expect(removed).toBe(true);
  });

  it("closes once when the owner aborts during supervisor acquisition", async () => {
    const supervisor = new SuccessfulCloseSupervisor();
    let abort: (() => void) | null = null;
    let removeCalls = 0;
    const signal = structuralSignal(
      (listener, removed) => {
        expect(listener).toBe(abort);
        expect(removed).toBe(abort);
        removeCalls += 1;
      },
      (listener) => {
        abort = listener;
      },
    );
    mockState.supervisor = supervisor;
    mockState.beforeSupervisorReturn = () => invokeRegisteredListener(abort);

    const adapter = requireAdapter(
      createSytuiExtensionAdapter({
        manifest: null,
        policy: null,
        runner: runnerHandle(),
        executionGate: executionGate(),
        signal,
      }),
    );
    const settlement: ComponentTaskSettlementInput = {
      taskId: "task.one",
      instanceId: EMPTY_SNAPSHOT.instanceId,
      generation: EMPTY_SNAPSHOT.generation,
      expectedRevision: "1",
    };
    const closed = {
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_CLOSED", redacted: true },
    };

    expect(
      await Promise.all([
        adapter.start(),
        adapter.dispatch(
          serializeCanonicalJson({
            instanceId: EMPTY_SNAPSHOT.instanceId,
            generation: EMPTY_SNAPSHOT.generation,
            expectedRevision: null,
            payload: {},
          }),
        ),
        adapter.restart(),
      ]),
    ).toMatchObject([closed, closed, closed]);
    expect([adapter.completeTask(settlement), adapter.cancelTask(settlement)]).toMatchObject([
      closed,
      closed,
    ]);
    expect(removeCalls).toBe(1);
    await expect(adapter.close()).resolves.toEqual({
      ok: true,
      value: { alreadyClosed: false, cleanupFailed: false },
    });
    expect(supervisor.closeAttempts).toBe(1);
  });

  it("coalesces an in-flight failure, then retries delayed disposal and caches success", async () => {
    const supervisor = new RetryableCloseSupervisor();
    mockState.supervisor = supervisor;
    const adapter = requireAdapter(
      createSytuiExtensionAdapter({
        manifest: null,
        policy: null,
        runner: runnerHandle(),
        executionGate: executionGate(),
      }),
    );

    const first = adapter.close();
    const concurrent = adapter.close();
    expect(concurrent).toBe(first);
    await Promise.resolve();
    expect(supervisor.closeAttempts).toBe(1);

    supervisor.completeDelayedDisposal();
    await expect(first).resolves.toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_RUNNER_DIED", redacted: true },
    });
    await Promise.resolve();
    const settlement: ComponentTaskSettlementInput = {
      taskId: "task.one",
      instanceId: EMPTY_SNAPSHOT.instanceId,
      generation: EMPTY_SNAPSHOT.generation,
      expectedRevision: "1",
    };
    expect(await adapter.start()).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_CLOSED", redacted: true },
    });
    expect(
      await adapter.dispatch(
        serializeCanonicalJson({
          instanceId: EMPTY_SNAPSHOT.instanceId,
          generation: EMPTY_SNAPSHOT.generation,
          expectedRevision: null,
          payload: {},
        }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_CLOSED", redacted: true },
    });
    expect(adapter.completeTask(settlement)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_CLOSED", redacted: true },
    });
    expect(adapter.cancelTask(settlement)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_CLOSED", redacted: true },
    });
    expect(await adapter.restart()).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_CLOSED", redacted: true },
    });

    const retry = adapter.close();
    expect(retry).not.toBe(first);
    await Promise.resolve();
    expect(supervisor.closeAttempts).toBe(2);
    await expect(retry).resolves.toEqual({
      ok: true,
      value: { alreadyClosed: false, cleanupFailed: true },
    });
    expect(adapter.close()).toBe(retry);
    expect(supervisor.closeAttempts).toBe(2);
  });

  it("clears a close promise rejected while mapping malformed host output", async () => {
    const supervisor = new MalformedCloseSupervisor();
    mockState.supervisor = supervisor;
    const adapter = requireAdapter(
      createSytuiExtensionAdapter({
        manifest: null,
        policy: null,
        runner: runnerHandle(),
        executionGate: executionGate(),
      }),
    );

    const first = adapter.close();
    await expect(first).rejects.toBeInstanceOf(TypeError);
    await Promise.resolve();

    const retry = adapter.close();
    expect(retry).not.toBe(first);
    await expect(retry).resolves.toEqual({
      ok: true,
      value: { alreadyClosed: false, cleanupFailed: false },
    });
    expect(supervisor.closeAttempts).toBe(2);
    expect(adapter.close()).toBe(retry);
  });

  it("still closes when signal detachment throws", async () => {
    const supervisor = new SuccessfulCloseSupervisor();
    mockState.supervisor = supervisor;
    const signal = structuralSignal(() => {
      throw new Error("signal detachment failed");
    });
    const adapter = requireAdapter(
      createSytuiExtensionAdapter({
        manifest: null,
        policy: null,
        runner: runnerHandle(),
        executionGate: executionGate(),
        signal,
      }),
    );

    const close = adapter.close();
    expect(close).toBeInstanceOf(Promise);
    await expect(close).resolves.toEqual({
      ok: true,
      value: { alreadyClosed: false, cleanupFailed: false },
    });
    expect(supervisor.closeAttempts).toBe(1);
    expect(adapter.close()).toBe(close);
  });

  it("coalesces a reentrant signal detachment with the reserved close", async () => {
    const supervisor = new SuccessfulCloseSupervisor();
    mockState.supervisor = supervisor;
    let removeCalls = 0;
    let reentrantClose: ReturnType<SytuiExtensionAdapter["close"]> | undefined;
    let adapter: SytuiExtensionAdapter | null = null;
    const signal = structuralSignal((listener) => {
      removeCalls += 1;
      reentrantClose = adapter?.close();
      listener?.();
    });
    adapter = requireAdapter(
      createSytuiExtensionAdapter({
        manifest: null,
        policy: null,
        runner: runnerHandle(),
        executionGate: executionGate(),
        signal,
      }),
    );

    const close = adapter.close();
    expect(close).toBeInstanceOf(Promise);
    expect(reentrantClose).toBe(close);
    expect(removeCalls).toBe(1);
    await expect(close).resolves.toEqual({
      ok: true,
      value: { alreadyClosed: false, cleanupFailed: false },
    });
    expect(supervisor.closeAttempts).toBe(1);
    expect(adapter.close()).toBe(close);
  });
});
