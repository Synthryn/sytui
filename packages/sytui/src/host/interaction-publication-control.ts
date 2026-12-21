import { failure } from "../runtime/result.ts";
import type { InteractionError, InteractionResult } from "../core/interaction-shared.ts";
import type {
  InputInteractionArtifactPreparation,
  InputInteractionArtifactSnapshot,
} from "./interaction-artifacts.ts";
import {
  createInteractionFinalization,
  retainInteractionWorkFailure,
  trackInteractionWork,
} from "./interaction-handlers.ts";
import type * as Handlers from "./interaction-handlers.ts";
import type { InputInteractionHost } from "./interaction-host.ts";
import {
  publicationAdmissionError,
  type InputInteractionHostOperations,
} from "./interaction-host-operations.ts";
import type { InputInteractionPublicationState } from "./interaction-publication-state.ts";

export interface RenderPublicationAttempt {
  readonly attempt: object;
  readonly hostWriteTransactionId: string;
  readonly targetFrameId: string;
  readonly sessionGeneration: string | null;
  readonly sceneRevision: string | null;
  readonly viewport: Handlers.InputInteractionViewport | null;
  readonly sourceArtifacts: InputInteractionArtifactSnapshot | null;
}

type RenderPublicationListener = (attempt: RenderPublicationAttempt) => void;

export interface RenderPublicationControl {
  readonly callbackOwner: object;
  readonly admission: () => InteractionError | null;
  readonly finalization: () => Promise<void> | null;
  readonly trackWork: (operation: Promise<unknown>) => void;
  readonly joinDispatches: () => Promise<void>;
  readonly preparing: () => RenderPublicationAttempt | null;
  readonly prepare: (attempt: RenderPublicationAttempt, operation: () => void) => void;
  readonly subscribe: (listener: RenderPublicationListener) => () => void;
  /** Watches accepted publications without consuming them; the one consumer stays `subscribe`'s. */
  readonly observe: (listener: RenderPublicationListener) => () => void;
  readonly notifyAccepted: (attempt: RenderPublicationAttempt) => void;
  readonly setFinalizing: (value: boolean) => void;
  readonly quarantine: () => Promise<void>;
  readonly quarantineAccepted: (attempt: RenderPublicationAttempt) => boolean;
  readonly cancelPointer: (
    preparation: InputInteractionArtifactPreparation,
  ) => Promise<InteractionResult<boolean>>;
  readonly check: (preparation: InputInteractionArtifactPreparation) => InteractionResult<boolean>;
  readonly commit: (preparation: InputInteractionArtifactPreparation) => InteractionResult<boolean>;
}

export function createRenderPublicationControl(
  host: InputInteractionHost,
  publication: InputInteractionPublicationState,
  operations: InputInteractionHostOperations,
  generation: () => number,
  dispatchAbort: AbortController,
  joinCallbacks: () => Promise<void>,
): RenderPublicationControl {
  let finalization: { readonly promise: Promise<void>; readonly resolve: () => void } | null = null;
  let poisoned = false;
  let preparing: RenderPublicationAttempt | null = null;
  let accepted: RenderPublicationAttempt | null = null;
  let subscriber: RenderPublicationListener | null = null;
  const observers = new Set<RenderPublicationListener>();
  let cancellation: Promise<void> | null = null;
  const dispatches = new Set<Promise<unknown>>();
  let queuedCancellation: Promise<void> | null = null;
  const poison = (): void => {
    poisoned = true;
    dispatchAbort.abort();
    if (queuedCancellation !== null) return;
    queuedCancellation = host.cancelPendingDispatches().catch((cause: unknown) => {
      retainInteractionWorkFailure(dispatchAbort.signal, cause);
      throw cause;
    });
    trackInteractionWork(dispatchAbort.signal, queuedCancellation);
  };
  const joinDispatches = async (): Promise<void> => {
    const pending = operations.pendingPointerCancellation;
    const results = await Promise.allSettled([
      ...dispatches,
      joinCallbacks(),
      ...(pending === null ? [] : [pending]),
    ]);
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );
    if (failures.length > 0)
      throw new AggregateError(failures, "interaction dispatch cleanup failed");
  };
  return {
    callbackOwner: dispatchAbort.signal,
    trackWork: (operation) => {
      dispatches.add(operation);
      const settled = (): boolean => dispatches.delete(operation);
      void operation.then(settled, settled);
    },
    joinDispatches,
    finalization: () => finalization?.promise ?? null,
    admission: () =>
      poisoned
        ? publicationAdmissionError("the interaction host is quarantined")
        : finalization !== null
          ? publicationAdmissionError("render publication is finalizing")
          : null,
    preparing: () => preparing,
    prepare: (attempt, operation) => {
      if (preparing !== null) throw new Error("render publication preparation is reentrant");
      preparing = attempt;
      try {
        operation();
      } finally {
        preparing = null;
      }
    },
    subscribe: (listener) => {
      if (subscriber !== null) throw new Error("render publication consumer already registered");
      subscriber = listener;
      let registered = true;
      return () => {
        if (!registered) return;
        registered = false;
        if (subscriber === listener) subscriber = null;
      };
    },
    observe: (listener) => {
      observers.add(listener);
      return () => void observers.delete(listener);
    },
    notifyAccepted: (attempt) => {
      accepted = attempt;
      subscriber?.(attempt);
      for (const observer of observers) observer(attempt);
    },
    setFinalizing: (value) => {
      if (value) {
        finalization ??= createInteractionFinalization();
      } else {
        finalization?.resolve();
        finalization = null;
      }
    },
    quarantine: () => {
      poison();
      return (cancellation ??= joinDispatches());
    },
    quarantineAccepted: (attempt) => {
      if (accepted === null || accepted !== attempt) return false;
      poison();
      return true;
    },
    cancelPointer: (preparation) => operations.cancelPreparedPointer(preparation, generation()),
    check: (preparation) => publication.checkArtifactPreparation(preparation),
    commit: (preparation) =>
      operations.requiresPointerCancellation(preparation)
        ? failure(
            publicationAdmissionError("pointer eligibility changed during the terminal write"),
          )
        : operations.commitArtifacts(preparation, false),
  };
}
