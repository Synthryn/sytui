import { createSemanticHost, type SemanticHost } from "@sytui/core";

import {
  componentFailure,
  componentSuccess,
  type ComponentFailurePlaceholder,
  type ComponentHostAdmission,
  type ComponentHostError,
  type ComponentHostResult,
  type ComponentPresentation,
  type ComponentRunner,
  type ComponentRunnerStopRequest,
  type ComponentSupervisorPhase,
  type ComponentSupervisorSnapshot,
  type ComponentTaskReceipt,
  type ComponentTaskRequest,
  type ComponentExecutionGate,
  type ComponentHostClock,
} from "./contracts.ts";
import { parseTaskSettlement } from "./protocol.ts";
import { SlidingWindowRateLimit } from "./rate-limit.ts";

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
type FunctionBind = (
  this: unknown,
  thisArg: unknown,
  ...argumentsList: unknown[]
) => (...argumentsList: unknown[]) => unknown;
const FUNCTION_PROTOTYPE_BIND: FunctionBind = (() => {
  const method: unknown = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(Function.prototype, "bind")?.value;
  if (!isFunctionBind(method)) throw new TypeError("Function.prototype.bind is unavailable");
  return method;
})();
const REFLECT_APPLY = Reflect.apply;

function isFunctionBind(value: unknown): value is FunctionBind {
  return typeof value === "function";
}

export const EMPTY_PRESENTATION: ComponentPresentation = Object.freeze({ kind: "empty" });

export type ComponentRunnerFactory = () => ComponentRunner;

export interface LifecycleToken {
  readonly id: number;
  readonly epoch: number;
}

export class SupervisedComponentBase {
  protected readonly admission: ComponentHostAdmission;
  protected runner: ComponentRunner;
  protected readonly executionGate: ComponentExecutionGate;
  protected semanticHost: SemanticHost;
  protected phase: ComponentSupervisorPhase = "stopped";
  protected generation = 1n;
  protected presentation: ComponentPresentation = EMPTY_PRESENTATION;
  protected pendingTasks = new Map<string, ComponentTaskRequest>();
  protected terminalTasks = new Map<string, ComponentTaskReceipt["outcome"]>();
  protected automaticTaskOutcomes: readonly ComponentTaskReceipt[] = Object.freeze([]);
  protected terminalTaskRevision: string | null = null;
  protected restartAttempts = 0;
  protected runnerActive = false;
  protected cleanupFailed = false;
  protected runnerForceDisposed = false;
  protected readonly eventRateLimit: SlidingWindowRateLimit;
  protected readonly restartRateLimit: SlidingWindowRateLimit;
  protected lifecycleTail: Promise<void> = Promise.resolve();
  protected nextLifecycleId = 0;
  protected lifecycleEpoch = 0;
  protected activeLifecycleId: number | null = null;
  protected queuedLifecycleCount = 0;
  protected closeRequested = false;
  protected forceDisposalRequired = false;
  protected forceDisposalConfirmed = false;
  private forceDisposalInFlight: Promise<void> | null = null;

  constructor(
    admission: ComponentHostAdmission,
    runner: ComponentRunner,
    executionGate: ComponentExecutionGate,
    clock: ComponentHostClock,
  ) {
    this.admission = admission;
    this.runner = runner;
    this.executionGate = executionGate;
    this.semanticHost = createSemanticHost(this.generation);
    this.eventRateLimit = SlidingWindowRateLimit.perSecond(
      clock,
      admission.manifest.resourceProfile.eventsPerSecond,
    );
    this.restartRateLimit = SlidingWindowRateLimit.perMinute(
      clock,
      admission.manifest.resourceProfile.restartsPerMinute,
    );
    bindSupervisedComponentBaseMethods(this);
  }

  get snapshot(): ComponentSupervisorSnapshot {
    return Object.freeze({
      phase: this.phase,
      instanceId: this.admission.manifest.instanceId,
      generation: this.generation.toString(),
      committedRevision: this.semanticHost.state.committedRevision?.toString() ?? null,
      pendingTasks: this.pendingTasks.size,
      terminalTasks: Object.freeze([
        ...this.automaticTaskOutcomes,
        ...[...this.terminalTasks].map(([taskId, outcome]) => Object.freeze({ taskId, outcome })),
      ]),
      restartAttempts: this.restartAttempts,
      cleanupFailed: this.cleanupFailed,
      grantedCapabilities: this.admission.grant.capabilities,
      grantedCapabilityScopes: this.admission.grant.capabilityScopes,
      presentation: this.presentation,
    });
  }

  validateFreshness(
    instanceId: string,
    generation: string,
    expectedRevision: string | null,
    operation: string,
  ): ComponentHostResult<null> {
    const currentRevision = this.semanticHost.state.committedRevision?.toString() ?? null;
    if (
      instanceId === this.admission.manifest.instanceId &&
      generation === this.generation.toString() &&
      expectedRevision === currentRevision
    ) {
      return componentSuccess(null);
    }
    return componentFailure(
      "SYTUI_COMPONENT_STALE",
      "stale-generation",
      operation,
      [this.identityLabel(), `revision ${currentRevision ?? "null"}`],
      [`${instanceId}@${generation}`, `revision ${expectedRevision ?? "null"}`],
      "refresh the host-owned identity and committed revision before retrying",
      this.context(),
    );
  }

  settleTask(
    value: unknown,
    outcome: ComponentTaskReceipt["outcome"],
  ): ComponentHostResult<ComponentTaskReceipt> {
    if (this.queuedLifecycleCount !== 0) {
      return this.stateFailure("component.task", "no active lifecycle transition");
    }
    if (this.phase === "closed") return this.closedFailure("component.task");
    if (this.closeRequested) return this.closePendingFailure("component.task");
    if (this.phase !== "running") return this.stateFailure("component.task", "running");
    const input = parseTaskSettlement(value);
    if (!input.ok) return input;
    const freshness = this.validateFreshness(
      input.value.instanceId,
      input.value.generation,
      input.value.expectedRevision,
      "component.task",
    );
    if (!freshness.ok) return freshness;
    if (this.terminalTasks.has(input.value.taskId)) {
      return componentFailure(
        "SYTUI_COMPONENT_TASK_TERMINAL",
        "invalid-state",
        "component.task",
        ["a pending task"],
        [`terminal task ${input.value.taskId}`],
        "observe the existing terminal outcome instead of resolving twice",
        this.context(),
        "never",
      );
    }
    if (!this.pendingTasks.has(input.value.taskId)) {
      return componentFailure(
        "SYTUI_COMPONENT_INVALID_INPUT",
        "invalid-input",
        "component.task",
        ["a current pending task ID"],
        [`unknown task ${input.value.taskId}`],
        "settle only a host-admitted pending task",
        this.context(),
      );
    }
    this.pendingTasks.delete(input.value.taskId);
    this.terminalTasks.set(input.value.taskId, outcome);
    return componentSuccess(Object.freeze({ taskId: input.value.taskId, outcome }));
  }

  async fail<Value>(
    error: ComponentHostError,
    token: LifecycleToken,
  ): Promise<ComponentHostResult<Value>> {
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.execute");
    this.clearTasks(true);
    await this.stopRunner("failure");
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.execute");
    const breakerOpen = !this.restartRateLimit.hasCapacity();
    this.phase = breakerOpen ? "breaker-open" : "failed";
    this.presentation = failurePlaceholder(
      this.admission.manifest.instanceId,
      this.generation.toString(),
      error.code,
      breakerOpen,
    );
    return Object.freeze({ ok: false, error });
  }

  async stopRunner(reason: ComponentRunnerStopRequest["reason"]): Promise<boolean> {
    const request = createStopRequest(
      this.admission.manifest.instanceId,
      this.generation.toString(),
      reason,
    );
    if (!this.runnerActive) {
      if (reason !== "close") return true;
      this.runnerForceDisposed = true;
      const disposed = await this.runBoundedForceDispose(request);
      if (!disposed) this.cleanupFailed = true;
      return disposed;
    }
    try {
      const result = await this.executionGate.run(
        this.admission.manifest.resourceProfile.hostCallMicros,
        () => this.runner.stop(request),
      );
      if (result.kind === "deadline") {
        return await this.forceDispose(
          createStopRequest(this.admission.manifest.instanceId, this.generation.toString(), reason),
        );
      }
      this.runnerActive = false;
      return true;
    } catch {
      this.cleanupFailed = true;
      // A rejected stop cannot be treated as proof that guest execution ended.
      // Ask the isolated runner to dispose as a best-effort containment step,
      // but only accept a confirmed disposal that followed a missed deadline.
      const disposed = await this.bestEffortForceDispose(
        createStopRequest(this.admission.manifest.instanceId, this.generation.toString(), reason),
      );
      if (this.forceDisposalRequired && disposed && this.forceDisposalConfirmed) {
        this.runnerActive = false;
        return true;
      }
      return false;
    }
  }

  async bestEffortForceDispose(request: ComponentRunnerStopRequest): Promise<boolean> {
    this.runnerForceDisposed = true;
    this.forceDisposalRequired = true;
    return await this.runBoundedForceDispose(request);
  }

  async forceDispose(request: ComponentRunnerStopRequest): Promise<boolean> {
    this.cleanupFailed = true;
    this.runnerForceDisposed = true;
    this.forceDisposalRequired = true;
    const disposed = await this.runBoundedForceDispose(request);
    if (disposed) this.runnerActive = false;
    return disposed;
  }

  private async runBoundedForceDispose(request: ComponentRunnerStopRequest): Promise<boolean> {
    let disposalResolved = false;
    try {
      const result = await this.executionGate.run(
        this.admission.manifest.resourceProfile.hostCallMicros,
        () => {
          const forceDisposal = this.startForceDisposal(request);
          const disposal = (async (): Promise<void> => {
            await forceDisposal;
            disposalResolved = true;
          })();
          void disposal.catch(() => undefined);
          return disposal;
        },
      );
      return result.kind === "completed" && disposalResolved;
    } catch {
      return false;
    }
  }

  private startForceDisposal(request: ComponentRunnerStopRequest): Promise<void> {
    if (this.forceDisposalInFlight !== null) return this.forceDisposalInFlight;
    const attempt = Promise.resolve().then(() => this.runner.forceDispose(request));
    this.forceDisposalInFlight = attempt;
    void attempt.then(
      () => {
        if (this.forceDisposalInFlight === attempt) this.forceDisposalInFlight = null;
        this.forceDisposalConfirmed = true;
        return undefined;
      },
      () => {
        if (this.forceDisposalInFlight === attempt) this.forceDisposalInFlight = null;
        return undefined;
      },
    );
    return attempt;
  }

  cancelPendingForRevisionChange(revision: string): void {
    this.automaticTaskOutcomes = Object.freeze(
      [...this.pendingTasks.keys()].map((taskId) =>
        Object.freeze({ taskId, outcome: "cancelled" as const }),
      ),
    );
    this.pendingTasks.clear();
    if (this.terminalTaskRevision !== revision) {
      this.terminalTasks.clear();
      this.terminalTaskRevision = revision;
    }
  }

  clearTasks(recordCancellation: boolean): void {
    if (recordCancellation) {
      const newCancellations = [...this.pendingTasks.keys()]
        .filter(
          (taskId) => !this.automaticTaskOutcomes.some((outcome) => outcome.taskId === taskId),
        )
        .map((taskId) => Object.freeze({ taskId, outcome: "cancelled" as const }));
      this.automaticTaskOutcomes = Object.freeze([
        ...this.automaticTaskOutcomes,
        ...newCancellations,
      ]);
    } else {
      this.automaticTaskOutcomes = Object.freeze([]);
    }
    this.pendingTasks.clear();
    this.terminalTasks.clear();
    this.terminalTaskRevision = null;
  }

  openBreaker(): void {
    this.phase = "breaker-open";
    this.presentation = failurePlaceholder(
      this.admission.manifest.instanceId,
      this.generation.toString(),
      "SYTUI_COMPONENT_BREAKER_OPEN",
      true,
    );
  }

  stateFailure<Value>(operation: string, expected: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_INVALID_STATE",
      "invalid-state",
      operation,
      [expected],
      [this.phase],
      "complete or recover the current lifecycle transition first",
      this.context(),
    );
  }

  cancelled<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_CANCELLED",
      "cancelled",
      operation,
      ["the current lifecycle operation"],
      ["superseded lifecycle operation"],
      "retry after the active lifecycle transition completes",
      this.context(),
      "after-correction",
      "cancelled",
    );
  }

  isCurrentLifecycle(token: LifecycleToken): boolean {
    return this.activeLifecycleId === token.id && this.lifecycleEpoch === token.epoch;
  }

  enqueueLifecycle<Value>(
    operation: (token: LifecycleToken) => Promise<ComponentHostResult<Value>>,
  ): Promise<ComponentHostResult<Value>> {
    this.queuedLifecycleCount += 1;
    const token = Object.freeze({
      id: ++this.nextLifecycleId,
      epoch: this.lifecycleEpoch,
    });
    const execute = async (): Promise<ComponentHostResult<Value>> => {
      this.activeLifecycleId = token.id;
      try {
        return await operation(token);
      } finally {
        this.queuedLifecycleCount -= 1;
        if (this.activeLifecycleId === token.id) this.activeLifecycleId = null;
      }
    };
    const result = this.lifecycleTail.then(execute, execute);
    this.lifecycleTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  closedFailure<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_CLOSED",
      "invalid-state",
      operation,
      ["an open Component supervisor"],
      ["closed"],
      "create a new supervised instance",
      this.context(),
      "never",
    );
  }

  closePendingFailure<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_INVALID_STATE",
      "invalid-state",
      operation,
      ["a supervisor without a pending close"],
      ["close cleanup pending"],
      "retry component.close until runner cleanup is acknowledged",
      this.context(),
      "after-correction",
      "failed",
    );
  }

  breakerFailure<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_BREAKER_OPEN",
      "host-failure",
      operation,
      ["restart budget available"],
      [`restartAttempts:${this.restartAttempts}`],
      "leave the host-owned failure placeholder and require an owner reset",
      this.context(),
      "never",
      "failed",
    );
  }

  identityLabel(): string {
    return `${this.admission.manifest.instanceId}@${this.generation.toString()}`;
  }

  context(): Readonly<{ readonly instanceId: string; readonly generation: string }> {
    return Object.freeze({
      instanceId: this.admission.manifest.instanceId,
      generation: this.generation.toString(),
    });
  }
}

type SupervisedComponentBaseMethodName =
  | "validateFreshness"
  | "settleTask"
  | "fail"
  | "stopRunner"
  | "bestEffortForceDispose"
  | "forceDispose"
  | "cancelPendingForRevisionChange"
  | "clearTasks"
  | "openBreaker"
  | "stateFailure"
  | "cancelled"
  | "isCurrentLifecycle"
  | "enqueueLifecycle"
  | "closedFailure"
  | "closePendingFailure"
  | "breakerFailure"
  | "identityLabel"
  | "context"
  | "runBoundedForceDispose"
  | "startForceDisposal";

function captureSupervisedComponentBaseMethod(name: SupervisedComponentBaseMethodName): unknown {
  const method: unknown = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(
    SupervisedComponentBase.prototype,
    name,
  )?.value;
  if (typeof method !== "function") {
    throw new TypeError(`the supervised Component base ${name} method is unavailable`);
  }
  return method;
}

const SUPERVISED_COMPONENT_BASE_METHODS: Readonly<
  Record<SupervisedComponentBaseMethodName, unknown>
> = {
  validateFreshness: captureSupervisedComponentBaseMethod("validateFreshness"),
  settleTask: captureSupervisedComponentBaseMethod("settleTask"),
  fail: captureSupervisedComponentBaseMethod("fail"),
  stopRunner: captureSupervisedComponentBaseMethod("stopRunner"),
  bestEffortForceDispose: captureSupervisedComponentBaseMethod("bestEffortForceDispose"),
  forceDispose: captureSupervisedComponentBaseMethod("forceDispose"),
  cancelPendingForRevisionChange: captureSupervisedComponentBaseMethod(
    "cancelPendingForRevisionChange",
  ),
  clearTasks: captureSupervisedComponentBaseMethod("clearTasks"),
  openBreaker: captureSupervisedComponentBaseMethod("openBreaker"),
  stateFailure: captureSupervisedComponentBaseMethod("stateFailure"),
  cancelled: captureSupervisedComponentBaseMethod("cancelled"),
  isCurrentLifecycle: captureSupervisedComponentBaseMethod("isCurrentLifecycle"),
  enqueueLifecycle: captureSupervisedComponentBaseMethod("enqueueLifecycle"),
  closedFailure: captureSupervisedComponentBaseMethod("closedFailure"),
  closePendingFailure: captureSupervisedComponentBaseMethod("closePendingFailure"),
  breakerFailure: captureSupervisedComponentBaseMethod("breakerFailure"),
  identityLabel: captureSupervisedComponentBaseMethod("identityLabel"),
  context: captureSupervisedComponentBaseMethod("context"),
  runBoundedForceDispose: captureSupervisedComponentBaseMethod("runBoundedForceDispose"),
  startForceDisposal: captureSupervisedComponentBaseMethod("startForceDisposal"),
};
const SUPERVISED_COMPONENT_BASE_METHOD_NAMES: readonly SupervisedComponentBaseMethodName[] = [
  "validateFreshness",
  "settleTask",
  "fail",
  "stopRunner",
  "bestEffortForceDispose",
  "forceDispose",
  "cancelPendingForRevisionChange",
  "clearTasks",
  "openBreaker",
  "stateFailure",
  "cancelled",
  "isCurrentLifecycle",
  "enqueueLifecycle",
  "closedFailure",
  "closePendingFailure",
  "breakerFailure",
  "identityLabel",
  "context",
  "runBoundedForceDispose",
  "startForceDisposal",
];

type SupervisedComponentSnapshotGetter = (
  this: SupervisedComponentBase,
) => ComponentSupervisorSnapshot;
const SUPERVISED_COMPONENT_SNAPSHOT_DESCRIPTOR = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(
  SupervisedComponentBase.prototype,
  "snapshot",
);
const SUPERVISED_COMPONENT_SNAPSHOT_GETTER_DESCRIPTOR =
  SUPERVISED_COMPONENT_SNAPSHOT_DESCRIPTOR === undefined
    ? undefined
    : OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(SUPERVISED_COMPONENT_SNAPSHOT_DESCRIPTOR, "get");
const SUPERVISED_COMPONENT_SNAPSHOT_GETTER: unknown =
  SUPERVISED_COMPONENT_SNAPSHOT_GETTER_DESCRIPTOR?.value;
if (!isSupervisedComponentSnapshotGetter(SUPERVISED_COMPONENT_SNAPSHOT_GETTER)) {
  throw new TypeError("the supervised Component snapshot getter is unavailable");
}

/** Captured by the defining module before a consumer can replace the prototype getter. */
export const SUPERVISED_COMPONENT_SNAPSHOT: SupervisedComponentSnapshotGetter =
  SUPERVISED_COMPONENT_SNAPSHOT_GETTER;

function bindSupervisedComponentBaseMethods(component: SupervisedComponentBase): void {
  for (const methodName of SUPERVISED_COMPONENT_BASE_METHOD_NAMES) {
    defineBoundMethod(component, methodName, SUPERVISED_COMPONENT_BASE_METHODS[methodName]);
  }
  OBJECT_DEFINE_PROPERTY(component, "snapshot", {
    configurable: false,
    enumerable: false,
    get: () => REFLECT_APPLY(SUPERVISED_COMPONENT_SNAPSHOT, component, []),
  });
}

function defineBoundMethod(
  component: SupervisedComponentBase,
  name: string,
  method: unknown,
): void {
  if (typeof method !== "function") {
    throw new TypeError(`the supervised Component base ${name} method is unavailable`);
  }
  const bound: unknown = REFLECT_APPLY(FUNCTION_PROTOTYPE_BIND, method, [component]);
  if (typeof bound !== "function") {
    throw new TypeError(`the supervised Component base ${name} method could not be bound`);
  }
  OBJECT_DEFINE_PROPERTY(component, name, {
    configurable: false,
    enumerable: false,
    writable: false,
    value: bound,
  });
}

function isSupervisedComponentSnapshotGetter(
  value: unknown,
): value is SupervisedComponentSnapshotGetter {
  return typeof value === "function";
}

function createStopRequest(
  instanceId: string,
  generation: string,
  reason: ComponentRunnerStopRequest["reason"],
): ComponentRunnerStopRequest {
  return {
    instanceId,
    generation,
    reason,
  };
}

export function failurePlaceholder(
  instanceId: string,
  generation: string,
  code: ComponentHostError["code"],
  breakerOpen: boolean,
  closePending = false,
): ComponentFailurePlaceholder {
  return Object.freeze({
    kind: "component-failure-placeholder",
    owner: "host",
    instanceId,
    generation,
    code,
    message: "component unavailable",
    restart: closePending ? "close-pending" : breakerOpen ? "breaker-open" : "available",
  });
}

export function failureError(result: ComponentHostResult<never>): ComponentHostError {
  if (result.ok) throw new Error("failure helper returned success");
  return result.error;
}

export function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value) => right.includes(value));
}
