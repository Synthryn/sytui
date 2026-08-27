import type { SytuiError } from "./errors.ts";
import {
  adapterFailure,
  isSafeIdentifier,
  readAbortSignalOption,
  raceWithAbort,
  success,
  toPublicError,
} from "./adapters-internals.ts";
import type { SytuiAdapterResult } from "./adapters.ts";

export interface SytuiTransactionContext {
  readonly action: string;
  readonly failure: SytuiError;
  readonly signal: AbortSignal;
  readonly transactionId: string;
}

export type SytuiTransactionRollbackOutcome =
  | "completed"
  | "failed"
  | "not-requested"
  | "unavailable";

export interface SytuiTransactionReceipt<Value> {
  readonly action: string;
  readonly error: SytuiError | null;
  readonly outcome: "cancelled" | "committed" | "failed" | "rolled-back";
  readonly rollback: SytuiTransactionRollbackOutcome;
  readonly rollbackError: SytuiError | null;
  readonly transactionId: string;
  readonly value: Value | null;
}

export interface SytuiTransactionOptions<Value> {
  readonly action: string;
  readonly execute: (
    context: Readonly<{ action: string; signal: AbortSignal; transactionId: string }>,
  ) => Value | Promise<Value>;
  readonly rollback?: (context: SytuiTransactionContext) => void | Promise<void>;
  readonly signal?: AbortSignal;
  readonly transactionId: string;
}

/** Run one caller-owned action and return a rollback receipt after cleanup settles. */
export async function runSytuiTransaction<Value>(
  options: SytuiTransactionOptions<Value>,
): Promise<SytuiAdapterResult<SytuiTransactionReceipt<Value>>> {
  let action: string;
  let transactionId: string;
  let execute: SytuiTransactionOptions<Value>["execute"];
  let rollback: SytuiTransactionOptions<Value>["rollback"];
  let externalSignal: AbortSignal | undefined;
  try {
    action = options.action;
    transactionId = options.transactionId;
    execute = options.execute;
    rollback = options.rollback;
    externalSignal = options.signal;
  } catch {
    return adapterFailure(
      "SYTUI_TRANSACTION_INPUT_INVALID",
      "sytui transaction options are unreadable",
      "provide bounded transaction options and callbacks",
    );
  }
  if (!isSafeIdentifier(transactionId) || !isSafeIdentifier(action)) {
    return adapterFailure(
      "SYTUI_TRANSACTION_INPUT_INVALID",
      "sytui transaction identity is invalid",
      "use bounded non-control transaction and action identifiers",
    );
  }
  if (typeof execute !== "function" || (rollback !== undefined && typeof rollback !== "function")) {
    return adapterFailure(
      "SYTUI_TRANSACTION_INPUT_INVALID",
      "sytui transaction callback is invalid",
      "provide an execute function and an optional rollback function",
    );
  }
  const checkedSignal = readAbortSignalOption({ signal: externalSignal }, "transaction options");
  if (!checkedSignal.ok) return checkedSignal;

  const controller = new AbortController();
  const detachSignals: Array<() => void> = [];
  if (checkedSignal.value !== undefined) {
    const signal = checkedSignal.value;
    if (signal.aborted) return transactionCancelled(action, transactionId, "not-requested");
    const abort = (): void => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    detachSignals.push(() => signal.removeEventListener("abort", abort));
  }
  const context = Object.freeze({
    action,
    signal: controller.signal,
    transactionId,
  });
  let started = false;
  const executePromise = Promise.resolve()
    .then(async () => {
      if (controller.signal.aborted) return { ok: "skipped" as const };
      started = true;
      return { ok: true as const, value: await execute(context) };
    })
    .then(
      (value) => value,
      (cause: unknown) => ({ ok: false as const, cause }),
    );
  try {
    const result = await raceWithAbort(executePromise, controller.signal);
    if (result === "aborted" || (!result.ok && controller.signal.aborted)) {
      // A cancellation receipt must not race execution cleanup. Joining the
      // operation here fences any late completion before rollback is exposed.
      await executePromise;
      return await transactionCancelledWithRollback(action, transactionId, rollback, started);
    }
    if (result.ok === "skipped") {
      return transactionCancelled(action, transactionId, "not-requested");
    }
    if (!result.ok) {
      return await transactionFailed(
        action,
        transactionId,
        rollback,
        toPublicError(
          "SYTUI_TRANSACTION_FAILED",
          "sytui transaction action failed",
          "repair the action and retry",
          result.cause,
        ),
      );
    }
    if (controller.signal.aborted) {
      return await transactionCancelledWithRollback(action, transactionId, rollback, true);
    }
    return success<SytuiTransactionReceipt<Value>>(
      Object.freeze({
        action,
        error: null,
        outcome: "committed",
        rollback: "not-requested",
        rollbackError: null,
        transactionId,
        value: result.value,
      }),
    );
  } finally {
    for (const detach of detachSignals) detach();
  }
}

function transactionCancelled<Value>(
  action: string,
  transactionId: string,
  rollback: SytuiTransactionRollbackOutcome,
): SytuiAdapterResult<SytuiTransactionReceipt<Value>> {
  return success(
    Object.freeze({
      action,
      error: null,
      outcome: "cancelled" as const,
      rollback,
      rollbackError: null,
      transactionId,
      value: null,
    }),
  );
}

async function transactionCancelledWithRollback<Value>(
  action: string,
  transactionId: string,
  rollback: SytuiTransactionOptions<Value>["rollback"],
  started: boolean,
): Promise<SytuiAdapterResult<SytuiTransactionReceipt<Value>>> {
  if (!started || rollback === undefined) {
    return transactionCancelled(
      action,
      transactionId,
      rollback === undefined ? "not-requested" : "unavailable",
    );
  }
  return transactionFailed(
    action,
    transactionId,
    rollback,
    toPublicError(
      "SYTUI_TRANSACTION_CANCELLED",
      "sytui transaction action was cancelled",
      "restore application state before retrying the action",
    ),
    "cancelled",
  );
}

async function transactionFailed<Value>(
  action: string,
  transactionId: string,
  rollback: SytuiTransactionOptions<Value>["rollback"],
  error: SytuiError,
  cancelledOutcome?: "cancelled",
): Promise<SytuiAdapterResult<SytuiTransactionReceipt<Value>>> {
  if (rollback === undefined) {
    return success(
      Object.freeze({
        action,
        error,
        outcome: cancelledOutcome ?? "failed",
        rollback: "unavailable" as const,
        rollbackError: null,
        transactionId,
        value: null,
      }),
    );
  }
  // Rollback is cleanup, not another execution attempt. Keep it independent
  // from the already-aborted execution signal so cleanup can actually settle.
  const rollbackSignal = new AbortController().signal;
  const rollbackContext = Object.freeze({
    action,
    failure: error,
    signal: rollbackSignal,
    transactionId,
  });
  try {
    await rollback(rollbackContext);
    return success(
      Object.freeze({
        action,
        error,
        outcome: cancelledOutcome ?? "rolled-back",
        rollback: "completed" as const,
        rollbackError: null,
        transactionId,
        value: null,
      }),
    );
  } catch (rollbackCause: unknown) {
    const rollbackError = toPublicError(
      "SYTUI_TRANSACTION_ROLLBACK_FAILED",
      "sytui transaction rollback failed",
      "restore application state before retrying the action",
      rollbackCause,
    );
    return success(
      Object.freeze({
        action,
        error,
        outcome: "failed" as const,
        rollback: "failed" as const,
        rollbackError,
        transactionId,
        value: null,
      }),
    );
  }
}
