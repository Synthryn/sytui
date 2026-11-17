import type { ClipboardOperationOptions } from "./controllers/index.ts";
import type { SytuiInputBinding, SytuiTextInputController } from "./input-binding.ts";
import type {
  ClipboardBindingLifecycle,
  PendingClipboardOperation,
  SytuiInputClipboard,
  SytuiInputClipboardOperationOptions,
} from "./input-clipboard.ts";
import {
  isObjectLike,
  malformedClipboardCapabilityFailure,
  normalizePublicClipboardRoute,
  type ValidatedClipboardCapability,
} from "./input-clipboard-boundary.ts";

const MAX_CLIPBOARD_CLEANUP_FAILURES = 16;
const CLIPBOARD_CLEANUP_FAILURE_MESSAGE = "SyTUI clipboard binding cleanup failed";
const CLIPBOARD_LIFECYCLES = new WeakMap<object, ClipboardBindingLifecycle>();
const CLIPBOARD_SIGNAL_CLEANUPS = new WeakMap<object, () => void>();

export function clipboardOperationOptions(
  clipboard: SytuiInputClipboard,
  capability: ValidatedClipboardCapability,
  routeGeneration: string,
  pending: PendingClipboardOperation,
): ClipboardOperationOptions | null {
  let defaults: SytuiInputClipboardOperationOptions | undefined;
  try {
    defaults = clipboard.options;
  } catch {
    // A throwing options getter is the malformed capability; its error is the hostile object's.
    throw malformedClipboardCapabilityFailure();
  }
  if (defaults !== undefined && defaults !== null && !isObjectLike(defaults)) {
    throw malformedClipboardCapabilityFailure();
  }
  const configuredRouteValue = defaults?.route ?? capability.route ?? undefined;
  const configuredRoute =
    configuredRouteValue === undefined || configuredRouteValue === null
      ? undefined
      : normalizePublicClipboardRoute(configuredRouteValue);
  if (configuredRouteValue !== undefined && configuredRouteValue !== null) {
    if (configuredRoute === undefined || configuredRoute === null) {
      throw malformedClipboardCapabilityFailure();
    }
    if (configuredRoute.routeGeneration !== routeGeneration) return null;
  }
  const externalSignal = defaults?.signal;
  if (externalSignal !== undefined && !isAbortSignal(externalSignal)) {
    throw malformedClipboardCapabilityFailure();
  }
  const signal = compositeClipboardSignal(pending, externalSignal);
  return Object.freeze({
    ...defaults,
    ...(configuredRoute === undefined || configuredRoute === null
      ? {}
      : { route: configuredRoute }),
    signal,
    userGesture: true,
  });
}

function isAbortSignal(value: unknown): value is AbortSignal {
  if (!isObjectLike(value)) return false;
  try {
    const candidate = value as {
      readonly aborted?: unknown;
      readonly addEventListener?: unknown;
      readonly removeEventListener?: unknown;
    };
    return (
      typeof candidate.aborted === "boolean" &&
      typeof candidate.addEventListener === "function" &&
      typeof candidate.removeEventListener === "function"
    );
  } catch {
    return false;
  }
}

function compositeClipboardSignal(
  pending: PendingClipboardOperation,
  external: AbortSignal | undefined,
): AbortSignal {
  if (external === undefined) return pending.controller.signal;
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  const removePending = (): void => pending.controller.signal.removeEventListener("abort", abort);
  const removeExternal = (): void => external.removeEventListener("abort", abort);
  pending.controller.signal.addEventListener("abort", abort, { once: true });
  external.addEventListener("abort", abort, { once: true });
  if (pending.controller.signal.aborted || external.aborted) controller.abort();
  CLIPBOARD_SIGNAL_CLEANUPS.set(pending, () => {
    removePending();
    removeExternal();
  });
  return controller.signal;
}

export function createClipboardBindingLifecycle(
  getInputBindings: () => readonly SytuiInputBinding[],
): ClipboardBindingLifecycle {
  const pending = new Map<SytuiTextInputController, PendingClipboardOperation>();
  const unsubscribe = new Map<SytuiTextInputController, () => void>();
  let currentRouteGeneration: string | null = null;
  let currentFocused: SytuiInputBinding | undefined;
  let disposed = false;
  const ensureSubscriptions = (): void => {
    for (const binding of getInputBindings()) {
      if (binding.clipboard?.capability === undefined || unsubscribe.has(binding.controller)) {
        continue;
      }
      const listener = (): void => {
        if (binding.controller.snapshot.focused) return;
        pending.get(binding.controller)?.controller.abort();
      };
      const remove = binding.controller.subscribe?.(listener);
      if (remove !== undefined) unsubscribe.set(binding.controller, remove);
    }
  };
  const lifecycle: ClipboardBindingLifecycle = {
    get hasAsyncCapability(): boolean {
      ensureSubscriptions();
      return getInputBindings().some((binding) => binding.clipboard?.capability !== undefined);
    },
    synchronize: (routeGeneration, focused) => {
      if (disposed) return;
      ensureSubscriptions();
      const routeChanged =
        currentRouteGeneration !== null && currentRouteGeneration !== routeGeneration;
      currentRouteGeneration = routeGeneration;
      currentFocused = focused;
      for (const operation of pending.values()) {
        if (
          routeChanged ||
          operation.routeGeneration !== routeGeneration ||
          !sameInputBinding(operation.binding, focused)
        ) {
          operation.controller.abort();
        }
      }
    },
    begin: (binding, routeGeneration) => {
      if (disposed || binding.clipboard?.capability === undefined) return null;
      ensureSubscriptions();
      pending.get(binding.controller)?.controller.abort();
      const snapshot = binding.controller.snapshot;
      const operation: PendingClipboardOperation = {
        binding,
        routeGeneration,
        revision: typeof snapshot.revision === "bigint" ? snapshot.revision : null,
        selectionStart:
          typeof snapshot.selectionStart === "number" ? snapshot.selectionStart : null,
        selectionEnd: typeof snapshot.selectionEnd === "number" ? snapshot.selectionEnd : null,
        wasFocused: snapshot.focused,
        controller: new AbortController(),
      };
      pending.set(binding.controller, operation);
      return operation;
    },
    finish: (operation) => {
      if (pending.get(operation.binding.controller) === operation) {
        pending.delete(operation.binding.controller);
      }
      CLIPBOARD_SIGNAL_CLEANUPS.get(operation)?.();
      CLIPBOARD_SIGNAL_CLEANUPS.delete(operation);
    },
    isCurrent: (operation) => {
      if (disposed || operation.controller.signal.aborted) return false;
      if (pending.get(operation.binding.controller) !== operation) return false;
      if (currentRouteGeneration !== operation.routeGeneration) return false;
      if (!sameInputBinding(currentFocused, operation.binding)) return false;
      const snapshot = operation.binding.controller.snapshot;
      if (operation.revision !== null && snapshot.revision !== operation.revision) return false;
      if (
        operation.selectionStart !== null &&
        snapshot.selectionStart !== operation.selectionStart
      ) {
        return false;
      }
      if (operation.selectionEnd !== null && snapshot.selectionEnd !== operation.selectionEnd) {
        return false;
      }
      return !operation.wasFocused || snapshot.focused;
    },
    dispose: () => {
      const failures: unknown[] = [];
      if (!disposed) {
        disposed = true;
        for (const operation of pending.values()) {
          try {
            operation.controller.abort();
          } catch (cause: unknown) {
            if (failures.length < MAX_CLIPBOARD_CLEANUP_FAILURES) failures.push(cause);
          }
        }
        pending.clear();
        currentFocused = undefined;
        currentRouteGeneration = null;
      }
      for (const [controller, remove] of unsubscribe) {
        try {
          remove();
          unsubscribe.delete(controller);
        } catch (cause: unknown) {
          if (failures.length < MAX_CLIPBOARD_CLEANUP_FAILURES) failures.push(cause);
        }
      }
      if (failures.length > 0) {
        throw new AggregateError(failures, CLIPBOARD_CLEANUP_FAILURE_MESSAGE);
      }
    },
  };
  return lifecycle;
}

export function registerClipboardBindingLifecycle(
  interactionOptions: object,
  lifecycle: ClipboardBindingLifecycle,
): void {
  if (lifecycle.hasAsyncCapability) CLIPBOARD_LIFECYCLES.set(interactionOptions, lifecycle);
}

/**
 * Makes wrapping options own the cleanup of the lifecycle registered on the
 * options they were derived from, so cleanup is never dropped by a re-wrap.
 */
export function inheritClipboardBindingLifecycle(
  interactionOptions: object,
  inheritedFrom: object | undefined,
): void {
  if (inheritedFrom === undefined) return;
  const inherited = CLIPBOARD_LIFECYCLES.get(inheritedFrom);
  if (inherited === undefined) return;
  const own = CLIPBOARD_LIFECYCLES.get(interactionOptions);
  if (own === undefined) {
    CLIPBOARD_LIFECYCLES.set(interactionOptions, inherited);
    return;
  }
  CLIPBOARD_LIFECYCLES.set(interactionOptions, {
    ...own,
    get hasAsyncCapability(): boolean {
      return own.hasAsyncCapability || inherited.hasAsyncCapability;
    },
    dispose: () => {
      const failures: unknown[] = [];
      for (const lifecycle of [own, inherited]) {
        try {
          lifecycle.dispose();
        } catch (cause: unknown) {
          failures.push(cause);
        }
      }
      if (failures.length > 0) {
        throw new AggregateError(
          failures.slice(0, MAX_CLIPBOARD_CLEANUP_FAILURES),
          CLIPBOARD_CLEANUP_FAILURE_MESSAGE,
        );
      }
    },
  });
}

function sameInputBinding(
  left: SytuiInputBinding | undefined,
  right: SytuiInputBinding | undefined,
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.nodeId === right.nodeId &&
    left.controller === right.controller
  );
}

export function cleanupInputBindingOperations(interactionOptions: object | undefined): void {
  if (interactionOptions === undefined) return;
  CLIPBOARD_LIFECYCLES.get(interactionOptions)?.dispose();
}
