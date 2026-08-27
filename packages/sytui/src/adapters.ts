import { SytuiAppError, type SytuiError } from "./errors.ts";
import {
  adapterFailure,
  DEFAULT_EDITOR_TIMEOUT_MS,
  editorAdapterClosed,
  editorCancelled,
  editorReceipt,
  createAuthLifecycle,
  isAbortSignal,
  isSafeIdentifier,
  parseSettings,
  readAbortSignalOption,
  readAdapterResult,
  readAuthSnapshot,
  readEditorHandoffOptions,
  readEditorRequest,
  readEditorTimeout,
  readSettingsFields,
  runAuthDispatch,
  sameAuthSnapshot,
  sameSettingsValue,
  success,
  toPublicError,
  type EditorAbortReason,
  type ActiveEditorHandoff,
} from "./adapters-internals.ts";

type Listener<Value> = (next: Value) => void;

const DEFAULT_AUTH_SNAPSHOT: SytuiAuthSnapshot = Object.freeze({
  status: "signed-out",
  principal: null,
  revision: 0,
  error: null,
});
const MAX_SETTINGS_FIELDS = 128;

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
  let listenerFailure: SytuiError | null = null;
  const listeners = new Set<Listener<SytuiAuthSnapshot>>();
  const lifecycle = createAuthLifecycle(options.signal);
  const lifecycleController = lifecycle.controller;
  let detachExternalSignal: (() => void) | undefined = lifecycle.detach;
  const onAction = options.onAction;
  let dispatchTail: Promise<void> = Promise.resolve();

  const adapter: SytuiAuthAdapter = {
    get listenerFailure(): SytuiError | null {
      return listenerFailure;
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
      listeners.clear();
    },
    setSnapshot(next: SytuiAuthSnapshot): SytuiAdapterResult<SytuiAuthSnapshot> {
      return setSnapshot(next);
    },
    subscribe(listener: (next: SytuiAuthSnapshot) => void): () => void {
      if (disposed) return () => undefined;
      listeners.add(listener);
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
      };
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
    for (const listener of Array.from(listeners)) {
      try {
        listener(snapshot);
      } catch (cause: unknown) {
        listenerFailure ??= toPublicError(
          "SYTUI_ADAPTER_LISTENER_FAILED",
          "sytui auth listener failed after state commit",
          "repair or remove the auth listener before subscribing again",
          cause,
        );
        listeners.delete(listener);
      }
    }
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

/** Compose typed fields over a validated settings source without owning storage. */
export function createSytuiSettingsForm<Value extends object>(
  options: SytuiSettingsFormOptions<Value>,
): SytuiSettingsForm<Value> {
  const checkedFields = readSettingsFields<Value>(options.fields, MAX_SETTINGS_FIELDS);
  if (!checkedFields.ok) throw new SytuiAppError(checkedFields.error);
  const fields = checkedFields.value;
  let baseline = options.source.snapshot.values;
  const form: SytuiSettingsForm<Value> = {
    fields,
    get snapshot(): SytuiSettingsFormSnapshot<Value> {
      const current = options.source.snapshot;
      return Object.freeze({
        dirty: !sameSettingsValue(current.values, baseline),
        revision: current.revision,
        values: current.values,
      });
    },
    reset: (): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> => {
      const reset = options.source.setValues(baseline);
      if (reset.ok) baseline = reset.value.values;
      return reset;
    },
    setField: (
      key: keyof Value & string,
      input: string,
    ): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> => {
      const field = fields.find((candidate) => candidate.key === key);
      if (field === undefined) {
        return adapterFailure(
          "SYTUI_SETTINGS_FIELD_UNKNOWN",
          "sytui settings field is unknown",
          "choose a field declared by the settings form",
        );
      }
      if (field.disabled === true) {
        return adapterFailure(
          "SYTUI_SETTINGS_FIELD_DISABLED",
          "sytui settings field is disabled",
          "enable the field before editing its value",
        );
      }
      let parsed: SytuiAdapterResult<Value[keyof Value & string]>;
      try {
        parsed = readAdapterResult<Value[keyof Value & string]>(
          field.parse(input),
          "settings field parser",
        );
      } catch (cause: unknown) {
        return adapterFailure(
          "SYTUI_SETTINGS_FIELD_INVALID",
          "sytui settings field rejected input",
          "provide a value accepted by the field parser",
          cause,
        );
      }
      if (!parsed.ok) return parsed;
      return options.source.update((current) => {
        const next = { ...current };
        Object.defineProperty(next, key, {
          configurable: true,
          enumerable: true,
          value: parsed.value,
          writable: true,
        });
        return next;
      });
    },
    submit: async (
      submitOptions: SytuiSettingsSubmitOptions = {},
    ): Promise<SytuiAdapterResult<SytuiSettingsSubmitReceipt>> => {
      if (options.onSubmit === undefined) {
        return adapterFailure(
          "SYTUI_SETTINGS_SUBMIT_UNAVAILABLE",
          "sytui settings form has no submit handler",
          "provide onSubmit or persist the source from application code",
        );
      }
      const checkedSignal = readAbortSignalOption(submitOptions, "settings submit options");
      if (!checkedSignal.ok) return checkedSignal;
      const submitted = options.source.snapshot;
      const revision = submitted.revision;
      const signal = checkedSignal.value;
      let detachAbort: (() => void) | undefined;
      const abortPromise =
        signal === undefined
          ? null
          : new Promise<"aborted">((resolve) => {
              if (signal.aborted) resolve("aborted");
              else {
                const abort = (): void => resolve("aborted");
                signal.addEventListener("abort", abort, { once: true });
                detachAbort = () => signal.removeEventListener("abort", abort);
              }
            });
      if (abortPromise !== null && signal?.aborted) {
        return success(Object.freeze({ error: null, outcome: "cancelled" as const, revision }));
      }
      const submitPromise = Promise.resolve()
        .then(() => options.onSubmit?.(submitted.values))
        .then(
          () => ({ ok: true as const }),
          (cause: unknown) => ({ ok: false as const, cause }),
        );
      try {
        const result =
          abortPromise === null
            ? await submitPromise
            : await Promise.race([submitPromise, abortPromise]);
        if (result === "aborted") {
          return success(Object.freeze({ error: null, outcome: "cancelled" as const, revision }));
        }
        if (!result.ok) {
          return success(
            Object.freeze({
              error: toPublicError(
                "SYTUI_SETTINGS_SUBMIT_FAILED",
                "sytui settings submit failed",
                "repair the application settings handler and retry",
                result.cause,
              ),
              outcome: "failed" as const,
              revision,
            }),
          );
        }
      } catch (cause: unknown) {
        return success(
          Object.freeze({
            error: toPublicError(
              "SYTUI_SETTINGS_SUBMIT_FAILED",
              "sytui settings submit failed",
              "repair the application settings handler and retry",
              cause,
            ),
            outcome: "failed" as const,
            revision,
          }),
        );
      } finally {
        detachAbort?.();
      }
      const current = options.source.snapshot;
      if (current.revision !== revision || !sameSettingsValue(current.values, submitted.values)) {
        return success(
          Object.freeze({
            error: toPublicError(
              "SYTUI_SETTINGS_SUBMIT_CONFLICT",
              "sytui settings changed during submit",
              "review the latest settings and submit again",
            ),
            outcome: "failed" as const,
            revision: current.revision,
          }),
        );
      }
      baseline = current.values;
      return success(Object.freeze({ error: null, outcome: "completed" as const, revision }));
    },
  };
  return Object.freeze(form);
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
  let abortPromiseDetach: () => void = () => undefined;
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
      const controller = new AbortController();
      const abortReason: { value: EditorAbortReason | null } = { value: null };
      const detachSignals: Array<() => void> = [];
      const linkSignal = (signal: AbortSignal, reason: EditorAbortReason): void => {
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
      };
      if (options.signal !== undefined) linkSignal(options.signal, "cancelled");
      if (checkedOptions.value.signal !== undefined) {
        linkSignal(checkedOptions.value.signal, "cancelled");
      }
      const timeoutHandle = setTimeout(() => {
        abortReason.value ??= "timeout";
        controller.abort();
      }, checkedOptions.value.timeoutMs);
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
      const abortPromise = new Promise<"aborted">((resolve) => {
        if (controller.signal.aborted) resolve("aborted");
        else {
          const abort = (): void => resolve("aborted");
          controller.signal.addEventListener("abort", abort, { once: true });
          abortPromiseDetach = () => controller.signal.removeEventListener("abort", abort);
        }
      });
      try {
        const result = await Promise.race([completionPromise, abortPromise]);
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
        abortPromiseDetach();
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

/** Run one caller-owned action and always return a bounded rollback receipt. */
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
  const skipped = Symbol("transaction execution skipped");
  const executePromise = Promise.resolve()
    .then(() => {
      if (controller.signal.aborted) return skipped;
      started = true;
      return execute(context);
    })
    .then(
      (value) => ({ ok: true as const, value }),
      (cause: unknown) => ({ ok: false as const, cause }),
    );
  const abortPromise = new Promise<"aborted">((resolve) => {
    if (controller.signal.aborted) resolve("aborted");
    else controller.signal.addEventListener("abort", () => resolve("aborted"), { once: true });
  });
  try {
    const result = await Promise.race([executePromise, abortPromise]);
    if (result === "aborted" || (result.ok === false && controller.signal.aborted)) {
      return await transactionCancelledWithRollback(
        action,
        transactionId,
        controller.signal,
        rollback,
        started,
      );
    }
    if (result.ok === true && result.value === skipped) {
      return transactionCancelled(action, transactionId, "not-requested");
    }
    if (!result.ok) {
      return await transactionFailed(
        action,
        transactionId,
        controller.signal,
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
      return await transactionCancelledWithRollback(
        action,
        transactionId,
        controller.signal,
        rollback,
        true,
      );
    }
    return success<SytuiTransactionReceipt<Value>>(
      Object.freeze({
        action,
        error: null,
        outcome: "committed",
        rollback: "not-requested",
        rollbackError: null,
        transactionId,
        value: result.value as Value,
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
  signal: AbortSignal,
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
    signal,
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
  signal: AbortSignal,
  rollback: SytuiTransactionOptions<Value>["rollback"],
  error: SytuiError,
  cancelledOutcome: "cancelled" | undefined = undefined,
): Promise<SytuiAdapterResult<SytuiTransactionReceipt<Value>>> {
  if (rollback === undefined) {
    return success(
      Object.freeze({
        action,
        error,
        outcome: (cancelledOutcome ?? "failed") as "cancelled" | "failed",
        rollback: "unavailable" as const,
        rollbackError: null,
        transactionId,
        value: null,
      }),
    );
  }
  const rollbackContext = Object.freeze({ action, failure: error, signal, transactionId });
  try {
    await rollback(rollbackContext);
    return success(
      Object.freeze({
        action,
        error,
        outcome: (cancelledOutcome ?? "rolled-back") as "cancelled" | "rolled-back",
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
