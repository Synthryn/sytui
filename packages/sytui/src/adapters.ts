import { SytuiAppError, type SytuiError } from "./errors.ts";
import {
  adapterFailure,
  DEFAULT_EDITOR_TIMEOUT_MS,
  editorAdapterClosed,
  editorCancelled,
  editorReceipt,
  createAuthLifecycle,
  isAbortSignal,
  readAuthSnapshot,
  readEditorHandoffOptions,
  readEditorRequest,
  readEditorTimeout,
  raceWithAbort,
  runAuthDispatch,
  sameAuthSnapshot,
  success,
  toPublicError,
  type EditorAbortReason,
  type ActiveEditorHandoff,
} from "./adapters-internals.ts";
import { createSytuiSettingsForm, parseSettings } from "./adapters-settings.ts";

export {
  runSytuiTransaction,
  type SytuiTransactionContext,
  type SytuiTransactionOptions,
  type SytuiTransactionReceipt,
  type SytuiTransactionRollbackOutcome,
} from "./adapters-transaction.ts";

type Listener<Value> = (next: Value) => void;

export { createSytuiSettingsForm };

function createListenerRegistry<Value>(subject: string) {
  let failure: SytuiError | null = null;
  const listeners = new Set<Listener<Value>>();
  return {
    get failure(): SytuiError | null {
      return failure;
    },
    clear: (): void => listeners.clear(),
    notify: (value: Value): void => {
      for (const listener of Array.from(listeners)) {
        try {
          listener(value);
        } catch (cause: unknown) {
          failure ??= toPublicError(
            "SYTUI_ADAPTER_LISTENER_FAILED",
            `sytui ${subject} listener failed after state commit`,
            `repair or remove the ${subject} listener before subscribing again`,
            cause,
          );
          listeners.delete(listener);
        }
      }
    },
    subscribe: (listener: Listener<Value>, isClosed: () => boolean): (() => void) => {
      if (isClosed()) return () => undefined;
      listeners.add(listener);
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
      };
    },
  };
}

const DEFAULT_AUTH_SNAPSHOT: SytuiAuthSnapshot = Object.freeze({
  status: "signed-out",
  principal: null,
  revision: 0,
  error: null,
});

/** Result returned by the public, side-effect-free adapter contracts. */
export type SytuiAdapterResult<Value> =
  | Readonly<{ ok: true; value: Value }>
  | Readonly<{ ok: false; error: SytuiError }>;

/** A bounded state snapshot owned by the embedding application. */
export interface SytuiAuthPrincipal {
  readonly id: string;
  readonly label: string;
  readonly provider?: string;
}

export type SytuiAuthStatus = "authenticating" | "error" | "signed-in" | "signed-out";

/** Public authentication state; credentials and provider tokens never cross this boundary. */
export interface SytuiAuthSnapshot {
  readonly error: SytuiError | null;
  readonly principal: SytuiAuthPrincipal | null;
  readonly revision: number;
  readonly status: SytuiAuthStatus;
}

export type SytuiAuthActionType = "cancel-login" | "login" | "logout";

/** A semantic auth request that an application may handle in its own domain. */
export interface SytuiAuthAction {
  readonly requestId?: string;
  readonly type: SytuiAuthActionType;
}

export interface SytuiAuthDispatchOptions {
  /** Cancel the action without allowing a late handler result to commit. */
  readonly signal?: AbortSignal;
  /** Apply the action only while the adapter is still at this revision. */
  readonly expectedRevision?: number;
}

export interface SytuiAuthActionContext {
  readonly signal: AbortSignal;
}

export type SytuiAuthActionOutcome = "accepted" | "cancelled" | "completed" | "rejected";

export interface SytuiAuthActionDecision {
  readonly error?: unknown;
  readonly outcome: SytuiAuthActionOutcome;
  readonly snapshot?: SytuiAuthSnapshot;
}

export type SytuiAuthActionHandler = (
  action: SytuiAuthAction,
  snapshot: SytuiAuthSnapshot,
  context?: SytuiAuthActionContext,
) => SytuiAuthActionDecision | Promise<SytuiAuthActionDecision>;

export interface SytuiAuthAdapterOptions {
  readonly initial?: SytuiAuthSnapshot;
  readonly onAction?: SytuiAuthActionHandler;
  readonly signal?: AbortSignal;
}

export interface SytuiAuthActionReceipt {
  readonly action: SytuiAuthAction;
  readonly error: SytuiError | null;
  readonly outcome: SytuiAuthActionOutcome;
  readonly revision: number;
}

/** Controlled auth state bridge. It never owns credentials, network, or process state. */
export interface SytuiAuthAdapter {
  readonly listenerFailure: SytuiError | null;
  readonly snapshot: SytuiAuthSnapshot;
  dispatch(
    action: SytuiAuthAction,
    options?: SytuiAuthDispatchOptions,
  ): Promise<SytuiAdapterResult<SytuiAuthActionReceipt>>;
  dispose(): void;
  setSnapshot(snapshot: SytuiAuthSnapshot): SytuiAdapterResult<SytuiAuthSnapshot>;
  subscribe(listener: (snapshot: SytuiAuthSnapshot) => void): () => void;
}

/** Create an application-owned login state bridge with fail-closed validation. */
export function createSytuiAuthAdapter(options: SytuiAuthAdapterOptions = {}): SytuiAuthAdapter {
  const initial = readAuthSnapshot(options.initial ?? DEFAULT_AUTH_SNAPSHOT);
  if (!initial.ok) throw new SytuiAppError(initial.error);
  let snapshot = initial.value;
  let disposed = false;
  const registry = createListenerRegistry<SytuiAuthSnapshot>("auth");
  const lifecycle = createAuthLifecycle(options.signal);
  const lifecycleController = lifecycle.controller;
  let detachExternalSignal: (() => void) | undefined = lifecycle.detach;
  const onAction = options.onAction;
  let dispatchTail: Promise<void> = Promise.resolve();

  const adapter: SytuiAuthAdapter = {
    get listenerFailure(): SytuiError | null {
      return registry.failure;
    },
    get snapshot(): SytuiAuthSnapshot {
      return snapshot;
    },
    dispatch(
      action: SytuiAuthAction,
      dispatchOptions: SytuiAuthDispatchOptions = {},
    ): Promise<SytuiAdapterResult<SytuiAuthActionReceipt>> {
      const run = (): Promise<SytuiAdapterResult<SytuiAuthActionReceipt>> =>
        runAuthDispatch({
          action,
          dispatchOptions,
          getSnapshot: () => snapshot,
          handler: onAction,
          isDisposed: () => disposed,
          lifecycleSignal: lifecycleController.signal,
          setSnapshot,
        });
      const result = dispatchTail.then(run, run);
      dispatchTail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      lifecycleController.abort();
      detachExternalSignal?.();
      detachExternalSignal = undefined;
      registry.clear();
    },
    setSnapshot(next: SytuiAuthSnapshot): SytuiAdapterResult<SytuiAuthSnapshot> {
      return setSnapshot(next);
    },
    subscribe(listener: (next: SytuiAuthSnapshot) => void): () => void {
      return registry.subscribe(listener, () => disposed);
    },
  };

  return Object.freeze(adapter);

  function setSnapshot(next: SytuiAuthSnapshot): SytuiAdapterResult<SytuiAuthSnapshot> {
    if (disposed) {
      return adapterFailure(
        "SYTUI_AUTH_ADAPTER_CLOSED",
        "sytui auth adapter is closed",
        "create a fresh auth adapter before setting state",
      );
    }
    const checked = readAuthSnapshot(next);
    if (!checked.ok) return checked;
    if (checked.value.revision < snapshot.revision) {
      return adapterFailure(
        "SYTUI_AUTH_STALE_SNAPSHOT",
        "sytui auth snapshot is stale",
        "publish an auth snapshot with a monotonic revision",
      );
    }
    if (
      checked.value.revision === snapshot.revision &&
      !sameAuthSnapshot(checked.value, snapshot)
    ) {
      return adapterFailure(
        "SYTUI_AUTH_STALE_SNAPSHOT",
        "sytui auth snapshot conflicts at the current revision",
        "publish the next auth revision for a changed snapshot",
      );
    }
    if (sameAuthSnapshot(checked.value, snapshot)) return success(snapshot);
    snapshot = checked.value;
    registry.notify(snapshot);
    return success(snapshot);
  }
}

/** Codec used to reject malformed settings before they reach an app source. */
export interface SytuiSettingsCodec<Value> {
  readonly parse: (value: unknown) => SytuiAdapterResult<Value>;
}

export interface SytuiSettingsSnapshot<Value> {
  readonly revision: number;
  readonly values: Value;
}

export interface SytuiSettingsSource<Value> {
  readonly listenerFailure: SytuiError | null;
  readonly snapshot: SytuiSettingsSnapshot<Value>;
  dispose(): void;
  setValues(next: Value): SytuiAdapterResult<SytuiSettingsSnapshot<Value>>;
  subscribe(listener: (snapshot: SytuiSettingsSnapshot<Value>) => void): () => void;
  update(updater: (current: Value) => Value): SytuiAdapterResult<SytuiSettingsSnapshot<Value>>;
}

export interface SytuiSettingsSourceOptions<Value> {
  readonly codec: SytuiSettingsCodec<Value>;
  readonly initialValues: Value;
}

export type SytuiSettingsFieldKind = "boolean" | "number" | "select" | "text";

export interface SytuiSettingsFieldDefinition<
  Value extends object,
  Key extends keyof Value & string,
> {
  readonly key: Key;
  readonly kind: SytuiSettingsFieldKind;
  readonly label: string;
  readonly parse: (input: string) => SytuiAdapterResult<Value[Key]>;
  readonly disabled?: boolean;
}

export type SytuiSettingsField<Value extends object> = {
  [Key in keyof Value & string]: SytuiSettingsFieldDefinition<Value, Key>;
}[keyof Value & string];

export interface SytuiSettingsFormSnapshot<Value> {
  readonly dirty: boolean;
  readonly revision: number;
  readonly values: Value;
}

export interface SytuiSettingsSubmitReceipt {
  readonly error: SytuiError | null;
  readonly outcome: "cancelled" | "completed" | "failed";
  readonly revision: number;
}

export interface SytuiSettingsSubmitOptions {
  /** Cancel a pending caller-owned persistence operation. */
  readonly signal?: AbortSignal;
}

export interface SytuiSettingsForm<Value extends object> {
  readonly fields: readonly SytuiSettingsField<Value>[];
  readonly snapshot: SytuiSettingsFormSnapshot<Value>;
  reset(): SytuiAdapterResult<SytuiSettingsSnapshot<Value>>;
  setField(
    key: keyof Value & string,
    input: string,
  ): SytuiAdapterResult<SytuiSettingsSnapshot<Value>>;
  submit(
    options?: SytuiSettingsSubmitOptions,
  ): Promise<SytuiAdapterResult<SytuiSettingsSubmitReceipt>>;
}

export interface SytuiSettingsFormOptions<Value extends object> {
  readonly fields: readonly SytuiSettingsField<Value>[];
  readonly onSubmit?: (values: Value) => void | Promise<void>;
  readonly source: SytuiSettingsSource<Value>;
}

/** Create a validated, caller-owned settings source with synchronous updates. */
export function createSytuiSettingsSource<Value>(
  options: SytuiSettingsSourceOptions<Value>,
): SytuiSettingsSource<Value> {
  const initial = parseSettings(options.codec, options.initialValues);
  if (!initial.ok) throw new SytuiAppError(initial.error);
  let snapshot: SytuiSettingsSnapshot<Value> = Object.freeze({
    revision: 0,
    values: initial.value,
  });
  let disposed = false;
  let listenerFailure: SytuiError | null = null;
  const listeners = new Set<Listener<SytuiSettingsSnapshot<Value>>>();
  const source: SytuiSettingsSource<Value> = {
    get listenerFailure(): SytuiError | null {
      return listenerFailure;
    },
    get snapshot(): SytuiSettingsSnapshot<Value> {
      return snapshot;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      listeners.clear();
    },
    setValues(next: Value): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> {
      if (disposed) {
        return adapterFailure(
          "SYTUI_SETTINGS_SOURCE_CLOSED",
          "sytui settings source is closed",
          "create a fresh settings source before updating values",
        );
      }
      const parsed = parseSettings(options.codec, next);
      if (!parsed.ok) return parsed;
      snapshot = Object.freeze({ revision: snapshot.revision + 1, values: parsed.value });
      for (const listener of Array.from(listeners)) {
        try {
          listener(snapshot);
        } catch (cause: unknown) {
          listenerFailure ??= toPublicError(
            "SYTUI_ADAPTER_LISTENER_FAILED",
            "sytui settings listener failed after state commit",
            "repair or remove the settings listener before subscribing again",
            cause,
          );
          listeners.delete(listener);
        }
      }
      return success(snapshot);
    },
    subscribe(listener: (next: SytuiSettingsSnapshot<Value>) => void): () => void {
      if (disposed) return () => undefined;
      listeners.add(listener);
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
      };
    },
    update(updater: (current: Value) => Value): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> {
      if (disposed) {
        return adapterFailure(
          "SYTUI_SETTINGS_SOURCE_CLOSED",
          "sytui settings source is closed",
          "create a fresh settings source before updating values",
        );
      }
      let next: Value;
      try {
        next = updater(snapshot.values);
      } catch (cause: unknown) {
        return adapterFailure(
          "SYTUI_SETTINGS_UPDATE_FAILED",
          "sytui settings update failed",
          "repair the settings updater and retry",
          cause,
        );
      }
      return source.setValues(next);
    },
  };
  return Object.freeze(source);
}

export type SytuiExternalEditorMode = "open" | "save";

export interface SytuiExternalEditorRequest {
  readonly content: string;
  readonly filePath: string;
  readonly maxBytes?: number;
  readonly mode: SytuiExternalEditorMode;
  readonly requestId: string;
}

export type SytuiExternalEditorOutcome = "cancelled" | "completed" | "failed";

export interface SytuiExternalEditorCompletion {
  readonly content?: string;
  readonly error?: unknown;
  readonly outcome: SytuiExternalEditorOutcome;
}

export interface SytuiExternalEditorHandoffContext {
  readonly signal: AbortSignal;
}

export interface SytuiExternalEditorHandoffOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface SytuiExternalEditorReceipt {
  readonly bytes: number;
  readonly content: string | null;
  readonly error: SytuiError | null;
  readonly filePath: string;
  readonly outcome: SytuiExternalEditorOutcome;
  readonly requestId: string;
}

export type SytuiExternalEditorHandoff = (
  request: SytuiExternalEditorRequest,
  context?: SytuiExternalEditorHandoffContext,
) => SytuiExternalEditorCompletion | Promise<SytuiExternalEditorCompletion>;

export interface SytuiExternalEditorAdapter {
  handoff(
    request: SytuiExternalEditorRequest,
    options?: SytuiExternalEditorHandoffOptions,
  ): Promise<SytuiAdapterResult<SytuiExternalEditorReceipt>>;
  dispose(): void;
}

export interface SytuiExternalEditorAdapterOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

function linkEditorSignal(
  signal: AbortSignal,
  reason: EditorAbortReason,
  controller: AbortController,
  abortReason: { value: EditorAbortReason | null },
  detachSignals: Array<() => void>,
): void {
  if (signal.aborted) {
    abortReason.value ??= reason;
    controller.abort();
    return;
  }
  const abort = (): void => {
    abortReason.value ??= reason;
    controller.abort();
  };
  signal.addEventListener("abort", abort, { once: true });
  detachSignals.push(() => signal.removeEventListener("abort", abort));
}

function scheduleEditorTimeout(
  controller: AbortController,
  abortReason: { value: EditorAbortReason | null },
  timeoutMs: number,
): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    abortReason.value ??= "timeout";
    controller.abort();
  }, timeoutMs);
}

function createEditorAbortState(
  adapterSignal: AbortSignal | undefined,
  handoffSignal: AbortSignal | undefined,
): {
  readonly abortReason: { value: EditorAbortReason | null };
  readonly controller: AbortController;
  readonly detachSignals: Array<() => void>;
} {
  const controller = new AbortController();
  const abortReason: { value: EditorAbortReason | null } = { value: null };
  const detachSignals: Array<() => void> = [];
  if (adapterSignal !== undefined) {
    linkEditorSignal(adapterSignal, "cancelled", controller, abortReason, detachSignals);
  }
  if (handoffSignal !== undefined) {
    linkEditorSignal(handoffSignal, "cancelled", controller, abortReason, detachSignals);
  }
  return { abortReason, controller, detachSignals };
}

/**
 * Create a bounded editor handoff. The callback is caller-owned: SyTUI never
 * spawns a process, opens a path, touches the network, or mutates a file.
 */
export function createSytuiExternalEditorAdapter(
  handoff: SytuiExternalEditorHandoff,
  options: SytuiExternalEditorAdapterOptions = {},
): SytuiExternalEditorAdapter {
  if (typeof handoff !== "function") {
    throw new SytuiAppError({
      code: "SYTUI_EDITOR_HANDOFF_INVALID",
      message: "sytui external editor handoff is invalid",
      remedy: "provide a caller-owned editor handoff function",
    });
  }
  const timeout = readEditorTimeout(options.timeoutMs ?? DEFAULT_EDITOR_TIMEOUT_MS);
  if (!timeout.ok) throw new SytuiAppError(timeout.error);
  if (options.signal !== undefined && !isAbortSignal(options.signal)) {
    throw new SytuiAppError({
      code: "SYTUI_EDITOR_SIGNAL_INVALID",
      message: "sytui external editor signal is invalid",
      remedy: "provide a standard AbortSignal or omit the signal",
    });
  }
  let disposed = false;
  let active: ActiveEditorHandoff | null = null;
  const adapter: SytuiExternalEditorAdapter = {
    async handoff(
      request: SytuiExternalEditorRequest,
      handoffOptions: SytuiExternalEditorHandoffOptions = {},
    ): Promise<SytuiAdapterResult<SytuiExternalEditorReceipt>> {
      const checked = readEditorRequest(request);
      if (!checked.ok) return checked;
      if (disposed) return editorAdapterClosed();
      if (active !== null) {
        return adapterFailure(
          "SYTUI_EDITOR_BUSY",
          "sytui external editor already has an active handoff",
          "wait for the active editor handoff to finish before retrying",
        );
      }
      const checkedOptions = readEditorHandoffOptions(handoffOptions, timeout.value);
      if (!checkedOptions.ok) return checkedOptions;
      const { abortReason, controller, detachSignals } = createEditorAbortState(
        options.signal,
        checkedOptions.value.signal,
      );
      const timeoutHandle = scheduleEditorTimeout(
        controller,
        abortReason,
        checkedOptions.value.timeoutMs,
      );
      const completionPromise = Promise.resolve()
        .then(() => handoff(checked.value, { signal: controller.signal }))
        .then(
          (completion) => ({ ok: true as const, completion }),
          (cause: unknown) => ({ ok: false as const, cause }),
        );
      const current: ActiveEditorHandoff = {
        abortReason,
        controller,
        completion: completionPromise,
      };
      active = current;
      void completionPromise.then(() => release(current));
      try {
        const result = await raceWithAbort(completionPromise, controller.signal);
        if (result === "aborted") {
          if (disposed || abortReason.value === "disposed") return editorAdapterClosed();
          if (abortReason.value === "timeout") {
            return adapterFailure(
              "SYTUI_EDITOR_TIMEOUT",
              "sytui external editor handoff timed out",
              "finish or cancel the editor handoff before retrying",
            );
          }
          return editorCancelled(checked.value);
        }
        if (disposed) return editorAdapterClosed();
        release(current);
        if (!result.ok) {
          return adapterFailure(
            "SYTUI_EDITOR_HANDOFF_FAILED",
            "sytui external editor handoff failed",
            "repair the caller-owned editor bridge and retry",
            result.cause,
          );
        }
        try {
          return editorReceipt(checked.value, result.completion);
        } catch (cause: unknown) {
          return adapterFailure(
            "SYTUI_EDITOR_HANDOFF_FAILED",
            "sytui external editor handoff failed",
            "repair the caller-owned editor bridge and retry",
            cause,
          );
        }
      } finally {
        clearTimeout(timeoutHandle);
        for (const detach of detachSignals) detach();
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (active !== null) {
        active.abortReason.value ??= "disposed";
        active.controller.abort();
      }
    },
  };
  return Object.freeze(adapter);

  function release(current: ActiveEditorHandoff): void {
    if (active === current) active = null;
  }
}
