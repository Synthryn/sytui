import { appTerminalLoan } from "./app-terminal-loan.ts";
import { requestInteractionClose } from "./host/render-publication-private.ts";
import type { SytuiApp } from "./index.ts";
import { adaptInteractionArtifacts } from "./artifact-boundary.ts";
import type { SytuiAppError } from "./errors.ts";
import type { DirectFrameHost } from "./host-source.ts";
import { adaptPublicFailure, isAggregateError, unknownPublicFailure } from "./error-boundary.ts";
import {
  adaptAppSnapshot,
  adaptCloseReport,
  adaptInteractionDispatchResult,
  adaptInteractionFocusResult,
  adaptInteractionSnapshot,
  adaptRunReceipt,
  adaptStepReceipt,
  adaptWriteReceipt,
} from "./receipt-boundary-issuance.ts";
import { adaptPublicArray } from "./receipt-boundary-validation.ts";

const SOURCE_CLEANUP_FAILURE_MESSAGES = new Set<string>([
  "SyTUI input attachment cleanup failed",
  "SyTUI source cleanup failed",
]);

/** Keep the public facade's asynchronous methods free of host error classes. */
export function adaptPublicPromise<Value>(operation: Promise<Value>): Promise<Value> {
  try {
    return operation.catch((cause: unknown) => {
      throw adaptThrownFailure(cause);
    });
  } catch (cause: unknown) {
    return Promise.reject(adaptThrownFailure(cause));
  }
}

function adaptPublicCall<Value>(
  operation: () => Promise<Value>,
  adaptRejection: (cause: unknown) => SytuiAppError | AggregateError = adaptThrownFailure,
): Promise<Value> {
  try {
    return operation().catch((cause: unknown) => {
      throw adaptRejection(cause);
    });
  } catch (cause: unknown) {
    return Promise.reject(adaptRejection(cause));
  }
}

function unlessRefused<Value>(
  refusal: SytuiAppError | null | undefined,
  operation: () => Promise<Value>,
): Promise<Value> {
  return refusal === null || refusal === undefined ? operation() : Promise.reject(refusal);
}

function adaptPublicResult<Value, Result>(
  operation: () => Promise<Value>,
  adapt: (value: Value) => Result,
  adaptRejection: (cause: unknown) => SytuiAppError | AggregateError = adaptThrownFailure,
): Promise<Result> {
  return adaptPublicCall(operation, adaptRejection).then((value) => {
    try {
      return adapt(value);
    } catch (cause: unknown) {
      throw adaptThrownFailure(cause);
    }
  });
}

function adaptPublicSync(operation: () => void): void {
  try {
    operation();
  } catch (cause: unknown) {
    throw adaptThrownFailure(cause);
  }
}

function adaptThrownFailure(cause: unknown): SytuiAppError | AggregateError {
  const adapted = adaptPublicFailure(cause);
  return adapted ?? unknownPublicFailure();
}

function adaptLifecycleFailure(cause: unknown): SytuiAppError | AggregateError {
  return adaptThrownFailure(unwrapSingleSourceCleanup(cause));
}

function unwrapSingleSourceCleanup(value: unknown): unknown {
  if (!isAggregateError(value)) return value;
  try {
    if (!SOURCE_CLEANUP_FAILURE_MESSAGES.has(value.message) || value.errors.length !== 1) {
      return value;
    }
    return value.errors[0];
  } catch {
    // An unreadable aggregate is reported as is.
    return value;
  }
}

function adaptPublicInteraction<State>(app: SytuiApp<State>): SytuiApp<State>["interaction"] {
  const artifactCache = new WeakMap<object, SytuiApp<State>["interaction"]["artifacts"]>();
  return Object.freeze({
    get artifacts(): SytuiApp<State>["interaction"]["artifacts"] {
      try {
        const artifacts = app.interaction.artifacts;
        if (artifacts === null) return null;
        const cached = artifactCache.get(artifacts);
        if (cached !== undefined) return cached;
        const detached = adaptInteractionArtifacts(artifacts);
        artifactCache.set(artifacts, detached);
        return detached;
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    get snapshot(): SytuiApp<State>["interaction"]["snapshot"] {
      try {
        return adaptInteractionSnapshot(app.interaction.snapshot);
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    dispatch: (event: Parameters<SytuiApp<State>["interaction"]["dispatch"]>[0]) => {
      try {
        return adaptInteractionDispatchResult(app.interaction.dispatch(event));
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    dispatchAsync: (
      event: Parameters<SytuiApp<State>["interaction"]["dispatchAsync"]>[0],
    ): Promise<Awaited<ReturnType<SytuiApp<State>["interaction"]["dispatchAsync"]>>> =>
      adaptPublicResult(() => app.interaction.dispatchAsync(event), adaptInteractionDispatchResult),
    dispatchBatchAsync: (
      events: Parameters<SytuiApp<State>["interaction"]["dispatchBatchAsync"]>[0],
    ): Promise<Awaited<ReturnType<SytuiApp<State>["interaction"]["dispatchBatchAsync"]>>> =>
      adaptPublicResult(
        () => app.interaction.dispatchBatchAsync(events),
        (results) => adaptPublicArray(results, adaptInteractionDispatchResult, "dispatch results"),
      ),
    focus: (nodeId: bigint) => {
      try {
        return adaptInteractionFocusResult(app.interaction.focus(nodeId));
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    focusOnPublish: (nodeId: bigint) => {
      try {
        app.interaction.focusOnPublish(nodeId);
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
  } satisfies SytuiApp<State>["interaction"]);
}

function noop(): void {}

/**
 * The public view of an assembled app, with host failures and receipts adapted.
 * `start` and `run` wait for the direct source's `prepare` before the first frame.
 */
export function adaptPublicApp<State>(
  app: SytuiApp<State>,
  direct?: Pick<DirectFrameHost, "prepare">,
): SytuiApp<State> {
  const prepare = (): Promise<void> => direct?.prepare() ?? Promise.resolve();
  let admitted: Promise<void> | null = null;
  const interaction = adaptPublicInteraction(app);
  // Refused here because the layers below close the app when one of these calls fails.
  const loan = appTerminalLoan(app);

  return Object.freeze({
    get snapshot(): SytuiApp<State>["snapshot"] {
      try {
        return adaptAppSnapshot(app.snapshot);
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    interaction,
    ...(app.textSelection === undefined ? {} : { textSelection: app.textSelection }),
    capabilities: app.capabilities,
    clipboard: app.clipboard,
    notify: app.notify,
    terminalTitle: app.terminalTitle,
    writeSequence: app.writeSequence,
    programStatusSupport: app.programStatusSupport,
    terminalProgress: app.terminalProgress,
    terminalColors: app.terminalColors,
    get keymap(): SytuiApp<State>["keymap"] {
      return app.keymap;
    },
    setKeymap: (keymap): void => {
      try {
        app.setKeymap(keymap);
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    get styleEnvironment(): SytuiApp<State>["styleEnvironment"] {
      try {
        return app.styleEnvironment;
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    get lastError(): unknown {
      try {
        const failure = app.lastError;
        return failure === null ? null : adaptLifecycleFailure(failure);
      } catch (cause: unknown) {
        return adaptThrownFailure(cause);
      }
    },
    start: (): ReturnType<SytuiApp<State>["start"]> =>
      adaptPublicResult(() => prepare().then(() => app.start()), adaptAppSnapshot),
    step: (): ReturnType<SytuiApp<State>["step"]> =>
      adaptPublicResult(
        () => unlessRefused(loan?.inputRefusal(), () => app.step()),
        adaptStepReceipt,
      ),
    run: (): ReturnType<SytuiApp<State>["run"]> => {
      const refusal = loan?.inputRefusal() ?? null;
      if (refusal !== null) return Promise.reject(refusal);
      const ready = prepare();
      const running = ready.then(() => app.run());
      // Registered after the line above: settles once `app.run()` was called, or preparing failed.
      admitted ??= ready.then(noop, noop);
      return adaptPublicResult(() => running, adaptRunReceipt, adaptLifecycleFailure);
    },
    close: (): ReturnType<SytuiApp<State>["close"]> =>
      requestInteractionClose(null, () =>
        adaptPublicResult(
          // Closing an app whose run is still preparing would close it before it starts.
          () => (admitted === null ? app.close() : admitted.then(() => app.close())),
          adaptCloseReport,
          adaptLifecycleFailure,
        ),
      ),
    invalidate: (): ReturnType<SytuiApp<State>["invalidate"]> =>
      adaptPublicResult(
        () => unlessRefused(loan?.frameRefusal(), () => app.invalidate()),
        (receipt) => (receipt === null ? null : adaptWriteReceipt(receipt)),
      ),
    suspend: (): void => adaptPublicSync(() => app.suspend()),
    repaint: (): void => adaptPublicSync(() => app.repaint()),
    // Not adapted: a failure of the caller's own work has to reach the caller as it was thrown.
    withTerminal: (work) => app.withTerminal(work),
    setMouseReporting: (reporting): void => adaptPublicSync(() => app.setMouseReporting(reporting)),
    whenIdle: (): ReturnType<SytuiApp<State>["whenIdle"]> =>
      adaptPublicCall(() =>
        unlessRefused(loan?.frameRefusal(), () =>
          admitted === null ? app.whenIdle() : admitted.then(() => app.whenIdle()),
        ),
      ),
    dispose: (): ReturnType<SytuiApp<State>["dispose"]> =>
      requestInteractionClose(null, () =>
        adaptPublicResult(() => app.dispose(), adaptCloseReport, adaptLifecycleFailure),
      ),
  });
}
