import { sanitizeSytuiReceiptText } from "@sytui/core";
// Namespace import: the compatibility check must run before a missing export
// in an unsupported React could fail module linking.
import * as React from "react";
import type { ReactNode } from "react";
import {
  createActionRegistry,
  createElement,
  type UIActionError,
  type UIActionHandler,
  type UIActionRegistrationLease,
  type UIActionRegistry,
  type UIActionResult,
  type UIElement,
  type RenderContext,
} from "@sytui/jsx";
import { collectSceneNodeIds, resolveViewportTree } from "@sytui/jsx/_internal/semantic-projection";
import { createReactHostRoot, type ReactHostRootController } from "./renderer.ts";
import {
  RenderContextProvider,
  type AppServices,
  RenderContextStore,
  type ReactActionScope,
} from "./root-context.ts";
import { attachReactRootHost, type ReactRootHost } from "./root-host.ts";

const EMPTY_ROOT = createElement("fragment", {});
const MAX_LISTENERS = 1_024;
const MAX_ERROR_NAME_LENGTH = 128;
/** Flushes one host frame runs while React work keeps queueing more of it. */
const MAX_FRAME_FLUSH_PASSES = 8;
const COMMAND_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
let nextCallbackGeneration = 0n;

export type ReactRootStatus = "active" | "disposed" | "failed";

export interface ReactRootSnapshot {
  readonly status: ReactRootStatus;
  readonly revision: bigint;
  readonly element: UIElement;
  readonly error: ReactAdapterError | null;
}

export interface ReactRootOptions {
  /** Register stable semantic command handlers outside the React tree. */
  readonly actions?: Readonly<Record<string, UIActionHandler>>;
  /** Reuse an application-owned action registry when one already exists. */
  readonly actionRegistry?: UIActionRegistry;
  readonly maxListeners?: number;
  /** The owning application; enables `useApp`, `useClipboard` and `useCapabilities` for the tree. */
  readonly app?: AppServices;
  /**
   * Observe each frame the host lowers: the viewport it resolved with and the
   * node ids the committed tree carries, including path-derived ids of nodes
   * without an explicit `id`. Runs synchronously after React has committed and
   * before the host lowers the frame. Must not render, mutate React state or
   * throw; a throw fails the frame.
   */
  readonly onCommitted?: ReactRootCommittedObserver;
}

/** What the host will lower for one frame. */
export interface ReactCommittedFrame {
  readonly viewport: RenderContext["viewport"];
  /** Canonical decimal node ids of the committed tree. */
  readonly nodeIds: ReadonlySet<string>;
}

export type ReactRootCommittedObserver = (frame: ReactCommittedFrame) => void;

export type ReactRootListener = (snapshot: ReactRootSnapshot) => void | Promise<void>;

export type ReactAdapterErrorCode =
  | "react-adapter-disposed"
  | "react-adapter-invalid-input"
  | "react-adapter-listener-failed"
  | "react-adapter-render-failed";

export class ReactAdapterError extends Error {
  readonly code: ReactAdapterErrorCode;
  readonly remedy: string;

  constructor(code: ReactAdapterErrorCode, message: string, remedy: string) {
    super(`${code}: ${message}`);
    this.name = "ReactAdapterError";
    this.code = code;
    this.remedy = remedy;
  }
}

export interface ReactRoot {
  readonly actionRegistry: UIActionRegistry;
  readonly snapshot: ReactRootSnapshot;
  render(element: ReactNode): void;
  flush(): void;
  registerAction(commandId: string, handler: UIActionHandler): UIActionResult<null>;
  /** Retire the handler `registerAction` or `useAction` installed for `commandId`. */
  unregisterAction(commandId: string): void;
  subscribe(listener: ReactRootListener): () => void;
  unmount(): void;
}

interface OwnedAction {
  readonly wrapper: UIActionHandler;
  lease: UIActionRegistrationLease | null;
  handler: UIActionHandler;
}

interface ListenerEntry {
  readonly listener: ReactRootListener;
  /** The listener is the host's frame subscription (`source.subscribe`). */
  readonly host: boolean;
  active: boolean;
}

export function createRoot(options: ReactRootOptions = {}): ReactRoot {
  return new SytuiReactRoot(options);
}

class SytuiReactRoot implements ReactRoot {
  readonly #maxListeners: number;
  readonly #listeners: ListenerEntry[] = [];
  readonly #host: ReactHostRootController;
  readonly #actionRegistry: UIActionRegistry;
  readonly #ownedActions = new Map<string, OwnedAction>();
  readonly #callbackCommands = new Map<object, string>();
  readonly #context = new RenderContextStore();
  readonly #app: AppServices | null;
  readonly #actionScope: ReactActionScope = Object.freeze({
    register: (commandId: string, handler: UIActionHandler) =>
      this.registerAction(commandId, handler),
    unregister: (commandId: string) => this.unregisterAction(commandId),
  });
  #status: ReactRootStatus = "active";
  #revision = 0n;
  #element: UIElement = EMPTY_ROOT;
  #error: ReactAdapterError | null = null;
  #hostClosed = false;
  #failureCleanupAttempts = 0;
  /** React is rendering inside a host frame, which lowers its commits itself. */
  #frameFlushing = false;
  /** React queued more work while the frame flushed. */
  #frameWake = false;

  constructor(options: ReactRootOptions) {
    this.#maxListeners = checkedListenerLimit(options.maxListeners);
    this.#app = options.app ?? null;
    const actionEntries = checkedActionEntries(options.actions);
    this.#actionRegistry = options.actionRegistry ?? createActionRegistry();
    this.#host = createReactHostRoot(
      () => this.#commit(),
      (error) => this.#captureFailure(error),
      {
        active: () => this.#frameGated(),
        requestFrame: () => this.#requestFrame(),
      },
    );
    const onCommitted = options.onCommitted;
    attachReactRootHost(this, {
      subscribe: (listener: () => void): (() => void) => this.#subscribe(() => listener(), true),
      render: (context: RenderContext | undefined): UIElement => {
        // The frame's host context is adopted before React renders, and all
        // work React held for the frame (state changes, a new viewport) renders
        // against it before this frame is lowered.
        this.#renderFrame(context);
        const element = this.currentElement();
        if (onCommitted === undefined) return element;
        const { viewport, textWrap, measureLayout } = this.#context.get();
        const tree = resolveViewportTree(element, {
          viewport,
          ...(textWrap === undefined ? {} : { textWrap }),
          ...(measureLayout === undefined ? {} : { measureLayout }),
        });
        onCommitted(Object.freeze({ viewport, nodeIds: collectSceneNodeIds(tree) }));
        return tree;
      },
      dispose: (): void => this.unmount(),
    } satisfies ReactRootHost);
    try {
      for (const [commandId, handler] of actionEntries) {
        const registered = this.registerAction(commandId, handler);
        if (!registered.ok) throw actionRegistrationError(registered.error);
      }
    } catch (cause: unknown) {
      this.#status = "disposed";
      this.#releaseOwnedActions();
      try {
        this.#host.unmount();
        this.#hostClosed = true;
      } catch {
        // Constructor failure is already terminal; cleanup remains best effort.
      }
      throw cause;
    }
  }

  get actionRegistry(): UIActionRegistry {
    return this.#actionRegistry;
  }

  get snapshot(): ReactRootSnapshot {
    return Object.freeze({
      error: this.#error,
      element: this.#element,
      revision: this.#revision,
      status: this.#status,
    });
  }

  render(element: ReactNode): void {
    this.assertActive("render");
    try {
      this.#context.runRender("eager", () =>
        this.#host.render(withRenderContext(this.#context, this.#actionScope, this.#app, element)),
      );
    } catch (cause: unknown) {
      const error = this.fail("render", cause);
      this.#closeFailedHost();
      throw error;
    }
    if (this.#status === "failed") {
      this.#closeFailedHost();
      throw this.#error ?? adapterError("render", null);
    }
  }

  flush(): void {
    this.assertActive("flush");
    try {
      this.#context.runRender("eager", () => this.#host.flush());
    } catch (cause: unknown) {
      const error = this.fail("flush", cause);
      this.#closeFailedHost();
      throw error;
    }
    if (this.#status === "failed") {
      this.#closeFailedHost();
      throw this.#error ?? adapterError("flush", null);
    }
  }

  registerAction(commandId: string, handler: UIActionHandler): UIActionResult<null> {
    if (this.#status !== "active") return inactiveActionRegistration(this.#status);
    if (!isValidAction(commandId, handler)) return invalidActionRegistration(commandId, handler);

    const existing = this.#ownedActions.get(commandId);
    if (existing !== undefined) {
      existing.handler = handler;
      return success(null);
    }

    let owned: OwnedAction | undefined;
    const wrapper: UIActionHandler = async (context) => {
      if (this.#status !== "active") throw this.disposedError("action");
      const current = owned;
      if (current === undefined || this.#ownedActions.get(commandId) !== current) {
        throw this.disposedError("action");
      }
      let pending: Promise<void> = Promise.resolve();
      this.#context.runRender("eager", () =>
        this.#host.flushSync(() => {
          pending = Promise.resolve(current.handler(context));
        }),
      );
      if (this.#status !== "active") {
        this.#closeFailedHost();
        throw this.#error ?? adapterError("action", null);
      }
      await pending;
      if (this.#status !== "active") throw this.disposedError("action");
      this.#context.runRender("eager", () => this.#host.flush());
      if (this.#status !== "active") throw this.disposedError("action");
    };
    owned = { handler, lease: null, wrapper };
    const registered = this.#actionRegistry.registerLease(commandId, wrapper);
    if (!registered.ok) return failure(registered.error);
    owned.lease = registered.value;
    this.#ownedActions.set(commandId, owned);
    return success(null);
  }

  unregisterAction(commandId: string): void {
    const owned = this.#ownedActions.get(commandId);
    if (owned === undefined) return;
    owned.lease?.release();
    this.#ownedActions.delete(commandId);
  }

  subscribe(listener: ReactRootListener): () => void {
    return this.#subscribe(listener, false);
  }

  #subscribe(listener: ReactRootListener, host: boolean): () => void {
    if (this.#status !== "active") return () => undefined;
    if (typeof listener !== "function") {
      throw new ReactAdapterError(
        "react-adapter-invalid-input",
        "root listener must be a function",
        "subscribe a function that observes committed snapshots",
      );
    }
    if (this.#listeners.length >= this.#maxListeners) {
      throw new ReactAdapterError(
        "react-adapter-invalid-input",
        `at most ${String(this.#maxListeners)} root listeners are supported`,
        "remove an existing listener before subscribing again",
      );
    }
    const entry: ListenerEntry = { listener, host, active: true };
    this.#listeners.push(entry);
    return () => {
      if (!entry.active) return;
      entry.active = false;
      const index = this.#listeners.indexOf(entry);
      if (index >= 0) this.#listeners.splice(index, 1);
    };
  }

  unmount(): void {
    if (this.#status === "disposed") return;
    this.#status = "disposed";
    try {
      if (!this.#hostClosed) {
        try {
          this.#host.unmount();
          this.#hostClosed = true;
        } catch (cause: unknown) {
          this.#error ??= adapterError("unmount", cause);
        }
      }
    } finally {
      this.#releaseOwnedActions();
      this.#listeners.forEach((entry) => {
        entry.active = false;
      });
      this.#listeners.length = 0;
    }
  }

  private currentElement(): UIElement {
    if (this.#status === "failed") throw this.#error ?? adapterError("read", null);
    if (this.#status === "disposed") throw this.disposedError("read");
    return this.#element;
  }

  #commit(): void {
    if (this.#status !== "active") return;
    try {
      const revision = this.#revision + 1n;
      const callbacks = new Map<object, string>();
      const element = this.#host.toElement((owner, handler, disabled) => {
        if (disabled !== undefined) {
          if (this.#status !== "active" || this.#revision !== revision) {
            return callbacks.get(owner) ?? "retired";
          }
          const existing = this.#callbackCommands.get(owner);
          if (disabled) {
            if (existing !== undefined) {
              this.#ownedActions.get(existing)?.lease?.release();
              this.#ownedActions.delete(existing);
              this.#callbackCommands.delete(owner);
            }
            callbacks.delete(owner);
            return "retired";
          }
          const commandId =
            existing ?? callbacks.get(owner) ?? `@sytui/react/${nextCallbackGeneration++}`;
          const registered = this.registerAction(commandId, handler);
          if (!registered.ok) throw actionRegistrationError(registered.error);
          this.#callbackCommands.set(owner, commandId);
          return commandId;
        }
        const existing = this.#callbackCommands.get(owner);
        const commandId = existing ?? `@sytui/react/${nextCallbackGeneration++}`;
        if (existing !== undefined) {
          const registered = this.registerAction(commandId, handler);
          if (!registered.ok) throw actionRegistrationError(registered.error);
        }
        callbacks.set(owner, commandId);
        return commandId;
      });
      for (const [owner, commandId] of this.#callbackCommands) {
        if (callbacks.has(owner)) continue;
        this.#ownedActions.get(commandId)?.lease?.release();
        this.#ownedActions.delete(commandId);
        this.#callbackCommands.delete(owner);
      }
      this.#element = element;
      this.#revision += 1n;
      // The frame being rendered lowers this commit; waking the host for it
      // would only publish the same frame again.
      this.#notify(false, this.#frameFlushing);
    } catch (cause: unknown) {
      this.fail("commit", cause);
    }
  }

  /**
   * Render the work React holds for a host frame. Wakes the work raises while
   * the frame renders are served by the frame itself: waking the host for them
   * would only publish an identical frame again.
   */
  #renderFrame(context: RenderContext | undefined): void {
    if (this.#status !== "active") {
      if (context !== undefined) this.#context.update(context);
      return;
    }
    this.#frameFlushing = true;
    try {
      if (context !== undefined) this.#context.update(context);
      for (let pass = 0; pass < MAX_FRAME_FLUSH_PASSES; pass += 1) {
        this.#frameWake = false;
        this.#context.runRender("frame", () => this.flush());
        if (!this.#frameWake) return;
      }
    } finally {
      this.#frameFlushing = false;
    }
    // Work that outlasted the passes renders in a frame of its own.
    if (this.#frameWake) this.#requestFrame();
  }

  #frameGated(): boolean {
    return this.#status === "active" && this.#listeners.some((entry) => entry.host);
  }

  /** Wake the host: React holds work that renders only inside the next frame. */
  #requestFrame(): void {
    if (this.#status !== "active") return;
    if (this.#frameFlushing) this.#frameWake = true;
    else this.#notify(true);
  }

  #notify(hostOnly: boolean, skipHost = false): void {
    const snapshot = this.snapshot;
    for (const entry of this.#listeners.slice()) {
      if (!entry.active || (hostOnly && !entry.host) || (skipHost && entry.host)) continue;
      let result: void | Promise<void>;
      try {
        result = entry.listener(snapshot);
      } catch (cause: unknown) {
        this.#quarantineListener(entry, cause);
        continue;
      }
      if (isThenable(result)) {
        void Promise.resolve(result)
          .then(undefined, (cause: unknown) => this.#quarantineListener(entry, cause))
          .catch(() => undefined);
      }
    }
  }

  #captureFailure(cause: unknown): void {
    if (this.#status !== "active") return;
    this.#status = "failed";
    this.#error = adapterError("render", cause);
    this.#releaseOwnedActions();
    this.#listeners.forEach((entry) => {
      entry.active = false;
    });
    this.#listeners.length = 0;
    this.#scheduleFailedHostCleanup();
  }

  private fail(operation: string, cause: unknown): ReactAdapterError {
    const error = cause instanceof ReactAdapterError ? cause : adapterError(operation, cause);
    this.#status = "failed";
    this.#error = error;
    this.#releaseOwnedActions();
    this.#listeners.forEach((entry) => {
      entry.active = false;
    });
    this.#listeners.length = 0;
    this.#scheduleFailedHostCleanup();
    return error;
  }

  #scheduleFailedHostCleanup(): void {
    if (this.#hostClosed || this.#failureCleanupAttempts > 0) return;
    queueMicrotask(() => this.#closeFailedHost());
  }

  #closeFailedHost(): void {
    if (this.#hostClosed || this.#status === "active") return;
    this.#failureCleanupAttempts += 1;
    try {
      this.#host.unmount();
      this.#hostClosed = true;
    } catch {
      if (this.#failureCleanupAttempts < 2) queueMicrotask(() => this.#closeFailedHost());
    }
  }

  #quarantineListener(entry: ListenerEntry, cause: unknown): void {
    if (!entry.active) return;
    entry.active = false;
    const index = this.#listeners.indexOf(entry);
    if (index >= 0) this.#listeners.splice(index, 1);
    if (this.#status === "active") this.#error ??= listenerError(cause);
  }

  #releaseOwnedActions(): void {
    for (const owned of this.#ownedActions.values()) owned.lease?.release();
    this.#ownedActions.clear();
    this.#callbackCommands.clear();
  }

  private assertActive(operation: string): void {
    if (this.#status === "failed") throw this.#error ?? adapterError(operation, null);
    if (this.#status === "disposed") throw this.disposedError(operation);
  }

  private disposedError(operation: string): ReactAdapterError {
    return new ReactAdapterError(
      "react-adapter-disposed",
      `${operation} is unavailable after root teardown`,
      "create a new React root before rendering",
    );
  }
}

function checkedListenerLimit(value: number | undefined): number {
  if (value === undefined) return MAX_LISTENERS;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_LISTENERS) {
    throw new ReactAdapterError(
      "react-adapter-invalid-input",
      "maxListeners must be a positive bounded integer",
      `set maxListeners between 1 and ${String(MAX_LISTENERS)}`,
    );
  }
  return value;
}

function checkedActionEntries(
  actions: Readonly<Record<string, UIActionHandler>> | undefined,
): readonly (readonly [string, UIActionHandler])[] {
  const entries = Object.entries(actions ?? {});
  for (const [commandId, handler] of entries) {
    if (!isValidAction(commandId, handler)) {
      throw new ReactAdapterError(
        "react-adapter-invalid-input",
        `invalid action registration ${describeInput(commandId)}`,
        "register bounded command IDs with function handlers",
      );
    }
  }
  return entries;
}

function isValidAction(commandId: unknown, handler: unknown): commandId is string {
  return (
    typeof commandId === "string" &&
    COMMAND_PATTERN.test(commandId) &&
    typeof handler === "function"
  );
}

function invalidActionRegistration(commandId: unknown, handler: unknown): UIActionResult<null> {
  return failure({
    code: "action-invalid-input",
    operation: "action.register",
    expected: Object.freeze(["a bounded command ID and function handler"]),
    received: Object.freeze([describeInput(commandId), typeof handler]),
    remedy: "register one bounded handler for the command ID used by a scene binding",
    redacted: true,
  });
}

function inactiveActionRegistration(status: ReactRootStatus): UIActionResult<null> {
  return failure({
    code: "action-invalid-input",
    operation: "action.register",
    expected: Object.freeze(["an active React root"]),
    received: Object.freeze([status]),
    remedy: "create a new React root before registering actions",
    redacted: true,
  });
}

function actionRegistrationError(error: UIActionError): ReactAdapterError {
  return new ReactAdapterError("react-adapter-invalid-input", error.code, error.remedy);
}

function adapterError(operation: string, cause: unknown): ReactAdapterError {
  return withFailureStack(
    new ReactAdapterError(
      "react-adapter-render-failed",
      `${operation} rejected a React tree: ${failureMessage(cause)}`,
      "render only supported SyTUI primitives with terminal-safe props",
    ),
    cause,
  );
}

function listenerError(cause: unknown): ReactAdapterError {
  return withFailureStack(
    new ReactAdapterError(
      "react-adapter-listener-failed",
      `a root listener failed: ${failureMessage(cause)}`,
      "repair or remove the listener before subscribing again",
    ),
    cause,
  );
}

function failureMessage(cause: unknown): string {
  try {
    if (cause instanceof Error) return sanitizeSytuiReceiptText(cause.message, 256);
  } catch {
    return "unreadable error";
  }
  return safeErrorName(cause);
}

function withFailureStack(error: ReactAdapterError, cause: unknown): ReactAdapterError {
  try {
    if (cause instanceof Error) {
      error.stack = `${error.stack ?? error.message}\nCaused by: ${sanitizeSytuiReceiptText(cause.stack ?? cause.message, 65_536)}`;
    }
  } catch {
    error.stack = error.message;
  }
  return error;
}

function describeInput(value: unknown): string {
  if (typeof value === "string") return value.length > MAX_ERROR_NAME_LENGTH ? "<string>" : value;
  if (value === null) return "<null>";
  return `<${typeof value}>`;
}

function safeErrorName(cause: unknown): string {
  if (cause === null) return "null";
  const kind = typeof cause;
  if (kind !== "object" && kind !== "function") return kind;
  let current: object | null = cause as object;
  for (let depth = 0; depth < 8 && current !== null; depth += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(current, "name");
    } catch {
      return "Error";
    }
    if (descriptor !== undefined) {
      if ("value" in descriptor && typeof descriptor.value === "string") {
        return boundedErrorName(descriptor.value);
      }
      if (descriptor.get !== undefined || descriptor.set !== undefined) return "Error";
    }
    try {
      const prototype = Object.getPrototypeOf(current) as object | null | undefined;
      current = prototype ?? null;
    } catch {
      return "Error";
    }
  }
  return "Error";
}

function boundedErrorName(value: string): string {
  if (value.length === 0 || value.length > MAX_ERROR_NAME_LENGTH) return "Error";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const asciiWord =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2e ||
      code === 0x2d ||
      code === 0x5f;
    if (!asciiWord) return "Error";
  }
  return value;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  try {
    const candidate = value as { readonly then?: unknown };
    return typeof candidate.then === "function";
  } catch {
    return true;
  }
}

function success<Value>(value: Value): UIActionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: UIActionError): UIActionResult<Value> {
  return Object.freeze({ ok: false as const, error: Object.freeze(error) });
}

/**
 * Provide the render context to `element`. A StrictMode root stays the root,
 * so React keeps applying its development checks to the whole tree.
 */
function withRenderContext(
  store: RenderContextStore,
  actions: ReactActionScope,
  app: AppServices | null,
  element: ReactNode,
): ReactNode {
  if (
    React.isValidElement<{ children?: ReactNode }>(element) &&
    element.type === React.StrictMode
  ) {
    return React.createElement(
      React.StrictMode,
      null,
      React.createElement(RenderContextProvider, { store, actions, app }, element.props.children),
    );
  }
  return React.createElement(RenderContextProvider, { store, actions, app }, element);
}
