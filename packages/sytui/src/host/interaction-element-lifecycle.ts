import { at } from "../runtime/indexed.ts";
import type { InteractionError, InteractionResult } from "../core/interaction-shared.ts";
import {
  type InputInteractionLifecycleMetadata,
  type InputInteractionLifecycleTarget,
} from "./interaction-artifacts.ts";

type LifecycleHook = "onBlur" | "onFocus" | "onPointerEnter" | "onPointerLeave";

interface LifecycleRegistration {
  readonly metadata: InputInteractionLifecycleMetadata;
  readonly unsubscribe: (() => void) | null;
  readonly nodes: Set<string>;
}

/**
 * Retains opaque element hooks at the host boundary. Scene props remain
 * terminal-safe; this registry owns subscription retirement and dispatch
 * admission for the current artifact publication.
 */
export class InputInteractionElementLifecycle {
  readonly #onInvalidate: (() => void) | undefined;
  readonly #registrations = new Map<InputInteractionLifecycleMetadata, LifecycleRegistration>();
  readonly #metadataByNode = new Map<string, InputInteractionLifecycleMetadata>();
  readonly #pendingSubscriptions = new Set<InputInteractionLifecycleMetadata>();
  #disposed = false;
  #failure: InteractionError | null = null;

  constructor(onInvalidate?: () => void) {
    this.#onInvalidate = onInvalidate;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  replace(
    targets: readonly InputInteractionLifecycleTarget[] | undefined,
  ): InteractionResult<boolean> {
    if (this.#disposed) return success(false);
    const nextByNode = new Map<string, InputInteractionLifecycleMetadata>();
    try {
      for (const target of targets ?? []) {
        const key = target.nodeId.toString(10);
        if (nextByNode.has(key)) return failure(lifecycleError("replace", key));
        nextByNode.set(key, target.metadata);
      }
    } catch (cause: unknown) {
      return failure(lifecycleError("replace", cause instanceof Error ? cause.message : "invalid"));
    }

    const nextMetadata = new Set(nextByNode.values());
    try {
      for (const metadata of nextMetadata) {
        if (this.#registrations.has(metadata)) continue;
        this.#pendingSubscriptions.add(metadata);
        let registration: LifecycleRegistration;
        try {
          registration = this.#subscribe(metadata);
        } finally {
          this.#pendingSubscriptions.delete(metadata);
        }
        this.#registrations.set(metadata, registration);
      }
    } catch (cause: unknown) {
      this.#retireAll();
      return failure(
        lifecycleError("subscribe", cause instanceof Error ? cause.message : "failed"),
      );
    }

    const removed = [...this.#registrations.values()].filter(
      (registration) => !nextMetadata.has(registration.metadata),
    );
    this.#metadataByNode.clear();
    for (const [key, metadata] of nextByNode) this.#metadataByNode.set(key, metadata);
    for (const registration of this.#registrations.values()) registration.nodes.clear();
    for (const [key, metadata] of nextByNode) this.#registrations.get(metadata)?.nodes.add(key);
    const failures: unknown[] = [];
    for (const registration of removed) {
      this.#registrations.delete(registration.metadata);
      this.#releaseRegistration(registration, true, failures);
    }
    if (failures.length > 0) return failure(lifecycleError("dispose", String(failures.length)));
    return success(true);
  }

  invoke(
    nodeId: bigint,
    hook: LifecycleHook,
    authorize?: () => InteractionResult<boolean>,
  ): InteractionResult<boolean> {
    if (this.#disposed) return success(false);
    const metadata = this.#metadataByNode.get(nodeId.toString(10));
    if (metadata === undefined) return success(false);
    const callback = metadata[hook];
    if (callback === undefined) return success(false);
    const allowed = authorize?.();
    if (allowed !== undefined && !allowed.ok) return allowed;
    try {
      callback.call(metadata);
      return success(true);
    } catch (cause: unknown) {
      return failure(lifecycleError(hook, cause instanceof Error ? cause.message : "callback"));
    }
  }

  transitionFocus(
    previous: bigint | null,
    next: bigint | null,
    authorize?: () => InteractionResult<boolean>,
  ): InteractionResult<boolean> {
    return this.#transition(previous, next, "onBlur", "onFocus", authorize);
  }

  transitionPointer(
    previous: bigint | null,
    next: bigint | null,
    authorize?: () => InteractionResult<boolean>,
  ): InteractionResult<boolean> {
    return this.#transition(previous, next, "onPointerLeave", "onPointerEnter", authorize);
  }

  /** Retire all current subscriptions and callbacks before host teardown. */
  dispose(): unknown[] {
    if (this.#disposed) return [];
    this.#disposed = true;
    this.#metadataByNode.clear();
    const failures: unknown[] = [];
    for (const registration of this.#registrations.values()) {
      this.#releaseRegistration(registration, true, failures);
    }
    this.#registrations.clear();
    return failures;
  }

  takeFailure(): InteractionError | null {
    const lifecycleFailure = this.#failure;
    this.#failure = null;
    return lifecycleFailure;
  }

  #subscribe(metadata: InputInteractionLifecycleMetadata): LifecycleRegistration {
    let unsubscribe: (() => void) | null = null;
    if (metadata.subscribe !== undefined) {
      const listener = (): void => {
        if (
          this.#disposed ||
          (!this.#registrations.has(metadata) && !this.#pendingSubscriptions.has(metadata))
        )
          return;
        try {
          this.#onInvalidate?.();
        } catch (cause: unknown) {
          this.#failure ??= lifecycleError(
            "invalidate",
            cause instanceof Error ? cause.message : "callback",
          );
        }
      };
      const candidate = metadata.subscribe.call(metadata, listener);
      if (typeof candidate !== "function") {
        throw new TypeError("element lifecycle subscribe must return a function");
      }
      unsubscribe = candidate;
    }
    return { metadata, nodes: new Set<string>(), unsubscribe };
  }

  #releaseRegistration(
    registration: LifecycleRegistration,
    dispose: boolean,
    failures: unknown[] = [],
  ): void {
    try {
      registration.unsubscribe?.call(registration.metadata);
    } catch (cause: unknown) {
      failures.push(cause);
    }
    if (!dispose) return;
    try {
      registration.metadata.dispose?.call(registration.metadata);
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }

  #retireAll(): readonly unknown[] {
    this.#metadataByNode.clear();
    const registrations = [...this.#registrations.values()];
    this.#registrations.clear();
    const failures: unknown[] = [];
    for (const registration of registrations) {
      this.#releaseRegistration(registration, true, failures);
    }
    return Object.freeze(failures);
  }

  #transition(
    previous: bigint | null,
    next: bigint | null,
    leave: LifecycleHook,
    enter: LifecycleHook,
    authorize?: () => InteractionResult<boolean>,
  ): InteractionResult<boolean> {
    if (this.#disposed || previous === next) return success(false);
    const failures: InteractionError[] = [];
    if (previous !== null) {
      const result = this.invoke(previous, leave, authorize);
      if (!result.ok) failures.push(result.error);
    }
    if (next !== null) {
      const result = this.invoke(next, enter, authorize);
      if (!result.ok) failures.push(result.error);
    }
    if (failures.length > 0) return failure(at(failures, 0));
    return success(true);
  }
}

function lifecycleError(operation: string, received: string): InteractionError {
  return Object.freeze({
    code: "interaction-event-failed",
    operation: `interaction.lifecycle.${operation}`,
    expected: Object.freeze(["non-throwing element lifecycle hooks"]),
    received: Object.freeze([received]),
    remedy: "repair the element lifecycle metadata before dispatching input again",
    severity: "error",
    redacted: true,
  });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
