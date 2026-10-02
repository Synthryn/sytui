import {
  createComponentSupervisor,
  loadComponentRunnerHandle,
  ComponentRunnerHandle,
  type ComponentCapabilityGrant,
  type ComponentCapabilityGrantScope,
  type ComponentCapabilityRequest,
  type ComponentCapabilityRequestScope,
  type ComponentCloseReceipt,
  type ComponentDispatchInput,
  type ComponentExecutionGate,
  type ComponentHostAdmissionOptions,
  type ComponentHostResult,
  type ComponentManifest,
  type ComponentRestartReceipt,
  type ComponentRunner,
  type ComponentStartReceipt,
  type ComponentSupervisor,
  type ComponentSupervisorSnapshot,
  type ComponentTaskReceipt,
  type ComponentTaskSettlementInput,
  type ComponentTurnReceipt,
} from "@sytui/extension-host";
import { adapterFailure, isAbortSignal, success } from "./adapters-internals.ts";
import type { SytuiAdapterResult } from "./adapters.ts";
import type { SytuiError } from "./errors.ts";

/** Inputs required to admit one caller-owned extension instance. */
export interface SytuiExtensionAdapterOptions {
  /** Closed manifest and host policy values are validated before startup. */
  readonly manifest: unknown;
  readonly policy: unknown;
  /** Use loadComponentRunnerHandle; raw runner objects are not admitted. */
  readonly runner: ComponentRunnerHandle;
  readonly executionGate: ComponentExecutionGate;
  /** Optional compatibility witness for staged host migrations. */
  readonly admission?: ComponentHostAdmissionOptions;
  /** Aborting the owner signal closes the extension and prevents late calls. */
  readonly signal?: AbortSignal;
}

/**
 * Public extension lifecycle bridge used by application-owned registration adapters.
 * Admission, compatibility, capability, protocol, and resource refusals are
 * returned as redacted results before extension code is started.
 */
export interface SytuiExtensionAdapter {
  readonly snapshot: ComponentSupervisorSnapshot;
  start(): Promise<SytuiAdapterResult<ComponentStartReceipt>>;
  dispatch(value: string): Promise<SytuiAdapterResult<ComponentTurnReceipt>>;
  completeTask(input: ComponentTaskSettlementInput): SytuiAdapterResult<ComponentTaskReceipt>;
  cancelTask(input: ComponentTaskSettlementInput): SytuiAdapterResult<ComponentTaskReceipt>;
  restart(): Promise<SytuiAdapterResult<ComponentRestartReceipt>>;
  close(): Promise<SytuiAdapterResult<ComponentCloseReceipt>>;
  /** Begin asynchronous teardown without allowing new lifecycle calls. */
  dispose(): void;
}

/**
 * Admit one isolated extension through the supervised host boundary.
 *
 * This adapter does not import or grant authority to extension code itself.
 * The caller supplies an opaque handle from `loadComponentRunnerHandle` and a
 * bounded execution gate; the host validates the manifest, compatibility
 * range, capabilities, and lifecycle protocol before invoking either one.
 */
export function createSytuiExtensionAdapter(
  options: SytuiExtensionAdapterOptions,
): SytuiAdapterResult<SytuiExtensionAdapter> {
  let transaction: ReturnType<typeof createAdapterOwnershipTransaction> | undefined;
  try {
    if (!isExtensionOptions(options)) {
      return adapterFailure(
        "SYTUI_EXTENSION_ADAPTER_INPUT_INVALID",
        "sytui extension adapter options are malformed",
        "provide a closed manifest, policy, trusted runner handle, and execution gate",
      );
    }
    transaction = createAdapterOwnershipTransaction(options.signal);
    const supervisor = createComponentSupervisor(
      options.manifest,
      options.policy,
      options.runner,
      options.executionGate,
      options.admission,
    );
    if (!supervisor.ok) {
      transaction.rollback();
      return mapFailure(supervisor);
    }
    return success(transaction.commit(supervisor.value));
  } catch (cause: unknown) {
    transaction?.rollback();
    return adapterFailure(
      "SYTUI_EXTENSION_ADAPTER_INPUT_INVALID",
      "sytui extension adapter options are malformed",
      "provide a closed manifest, policy, trusted runner handle, and execution gate",
      cause,
    );
  }
}

type CloseState =
  | Readonly<{ readonly kind: "idle" }>
  | Readonly<{
      readonly kind: "in-flight" | "successful";
      readonly promise: Promise<SytuiAdapterResult<ComponentCloseReceipt>>;
    }>;

function createAdapterOwnershipTransaction(signal: AbortSignal | undefined) {
  let supervisor: ComponentSupervisor | null = null;
  let disposed = false;
  let abortRequested = signal?.aborted ?? false;
  let closeState: CloseState = { kind: "idle" };
  let detachSignal: (() => void) | undefined;

  const adapter: SytuiExtensionAdapter = {
    get snapshot(): ComponentSupervisorSnapshot {
      return ownedSupervisor().snapshot;
    },
    start: (): Promise<SytuiAdapterResult<ComponentStartReceipt>> =>
      invokeAdapterOperation(disposed, "start", () => ownedSupervisor().start()),
    dispatch: (value: string): Promise<SytuiAdapterResult<ComponentTurnReceipt>> =>
      invokeAdapterOperation(disposed, "dispatch", () => ownedSupervisor().dispatch(value), false),
    completeTask: (
      input: ComponentTaskSettlementInput,
    ): SytuiAdapterResult<ComponentTaskReceipt> =>
      disposed ? closedFailure() : mapResult(ownedSupervisor().completeTask(input), "completeTask"),
    cancelTask: (input: ComponentTaskSettlementInput): SytuiAdapterResult<ComponentTaskReceipt> =>
      disposed ? closedFailure() : mapResult(ownedSupervisor().cancelTask(input), "cancelTask"),
    restart: (): Promise<SytuiAdapterResult<ComponentRestartReceipt>> =>
      invokeAdapterOperation(disposed, "restart", () => ownedSupervisor().restart()),
    close: (): Promise<SytuiAdapterResult<ComponentCloseReceipt>> => close(),
    dispose: (): void => {
      void close();
    },
  };

  const frozenAdapter = Object.freeze(adapter);
  if (signal !== undefined && !abortRequested) {
    const abort = (): void => {
      abortRequested = true;
      if (supervisor !== null) void close();
    };
    try {
      signal.addEventListener("abort", abort, { once: true });
      detachSignal = (): void => signal.removeEventListener("abort", abort);
    } catch (cause: unknown) {
      try {
        signal.removeEventListener("abort", abort);
      } catch {
        // No supervisor authority has been acquired yet.
      }
      throw cause;
    }
  }
  return {
    commit: (nextSupervisor: ComponentSupervisor): SytuiExtensionAdapter => {
      supervisor = nextSupervisor;
      if (abortRequested) void close();
      return frozenAdapter;
    },
    rollback: (): void => {
      if (supervisor !== null) {
        void close();
        return;
      }
      const detach = detachSignal;
      detachSignal = undefined;
      if (detach === undefined) return;
      try {
        detach();
      } catch {
        // Registration rollback is best-effort and owns no supervisor authority.
      }
    },
  };

  function close(): Promise<SytuiAdapterResult<ComponentCloseReceipt>> {
    if (closeState.kind !== "idle") return closeState.promise;
    disposed = true;
    const detach = detachSignal;
    detachSignal = undefined;
    const attempt = invokeAdapterOperation(disposed, "close", () => ownedSupervisor().close());
    closeState = { kind: "in-flight", promise: attempt };
    if (detach !== undefined) {
      try {
        detach();
      } catch (cause: unknown) {
        // Owner signal teardown is advisory; preserve the supervisor receipt.
        void cause;
      }
    }
    void attempt.then(
      (result) => {
        if (closeState.kind !== "in-flight" || closeState.promise !== attempt) return undefined;
        closeState = result.ok ? { kind: "successful", promise: attempt } : { kind: "idle" };
        return undefined;
      },
      () => {
        if (closeState.kind === "in-flight" && closeState.promise === attempt) {
          closeState = { kind: "idle" };
        }
        return undefined;
      },
    );
    return attempt;
  }

  function ownedSupervisor(): ComponentSupervisor {
    if (supervisor === null) throw new Error("the extension supervisor is not owned");
    return supervisor;
  }
}

function invokeAdapterOperation<Value>(
  disposed: boolean,
  operation: string,
  action: () => Promise<ComponentHostResult<Value>>,
  defer = true,
): Promise<SytuiAdapterResult<Value>> {
  if (disposed && operation !== "close") return Promise.resolve(closedFailure());
  let pending: Promise<ComponentHostResult<Value>>;
  try {
    pending = defer ? Promise.resolve().then(action) : Promise.resolve(action());
  } catch (cause: unknown) {
    pending = Promise.reject(cause);
  }
  return pending.then(
    (result) => mapResult(result, operation),
    (cause: unknown) =>
      adapterFailure(
        "SYTUI_EXTENSION_BRIDGE_FAILED",
        "sytui extension bridge failed",
        "repair the isolated extension host and retry",
        cause,
      ),
  );
}

function mapResult<Value>(
  result: ComponentHostResult<Value>,
  operation: string,
): SytuiAdapterResult<Value> {
  if (result.ok) return success(result.value);
  return adapterFailure(
    result.error.code,
    `sytui extension ${operation} was refused`,
    result.error.remedy,
  );
}

function mapFailure<Value>(result: ComponentHostResult<Value>): SytuiAdapterResult<Value> {
  if (result.ok) return success(result.value);
  return adapterFailure(
    result.error.code,
    "sytui extension admission was refused",
    result.error.remedy,
  );
}

function closedFailure<Value = never>(): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_EXTENSION_ADAPTER_CLOSED",
    "sytui extension adapter is closed",
    "create a fresh extension adapter before dispatching another operation",
  );
}

function isExtensionOptions(value: unknown): value is SytuiExtensionAdapterOptions {
  if (!isRecord(value)) return false;
  if (!(value.runner instanceof ComponentRunnerHandle)) return false;
  if (!isRecord(value.executionGate) || typeof value.executionGate.run !== "function") return false;
  return value.signal === undefined || isAbortSignal(value.signal);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export type {
  ComponentCapabilityGrant,
  ComponentCapabilityGrantScope,
  ComponentCapabilityRequest,
  ComponentCapabilityRequestScope,
  ComponentCloseReceipt,
  ComponentDispatchInput,
  ComponentExecutionGate,
  ComponentHostAdmissionOptions,
  ComponentManifest,
  ComponentRestartReceipt,
  ComponentRunner,
  ComponentRunnerHandle,
  ComponentStartReceipt,
  ComponentSupervisorSnapshot,
  ComponentTaskReceipt,
  ComponentTaskSettlementInput,
  ComponentTurnReceipt,
};

export type SytuiExtensionError = SytuiError;

export { loadComponentRunnerHandle };
