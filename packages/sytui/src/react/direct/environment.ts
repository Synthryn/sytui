import * as React from "react";
import type { ReactNode } from "react";
import {
  createActionRegistry,
  type UIActionHandler,
  type UIActionResult,
  type UIActionRegistrationLease,
  type UIActionRegistry,
} from "../../jsx/index.ts";
import {
  RenderContextProvider,
  RenderContextStore,
  type AppServices,
  type ReactActionScope,
} from "../root-context.ts";
import type { DirectRoot } from "./reconciler.ts";
import type { HandlerErrorReporter } from "../../runtime/handler-error-reporter.ts";

export interface DirectEnvironmentOptions {
  /** Commands the application registers up front, beside the ones its components own. */
  readonly actions?: Readonly<Record<string, UIActionHandler>>;
  readonly actionRegistry?: UIActionRegistry;
  readonly app?: AppServices;
  /** Whether the host draws without colour; read at render time, since the host binds late. */
  readonly noColor?: () => boolean;
  /** Whether the host draws ASCII glyphs only; read like `noColor`. */
  readonly ascii?: () => boolean;
  /** `run`'s `openLinks`; default true. */
  readonly openLinks?: boolean;
  /** Whether the host draws in 16 colours or none; read like `noColor`. */
  readonly fewColors?: () => boolean;
  /** Where a handler called outside an event delivery reports what it threw. */
  readonly handlerError?: HandlerErrorReporter;
}

/**
 * What the hooks of a direct root read: the render context, the command registry that
 * `useAction` and `onAction` handlers register in, and the app services.
 */
export interface DirectEnvironment {
  readonly store: RenderContextStore;
  readonly actionRegistry: UIActionRegistry;
  /** Binds the root whose synchronous flush runs handlers; call once, before any dispatch. */
  attach(root: Pick<DirectRoot, "flush" | "flushSync">): void;
  /** Runs `action` and its React updates synchronously, outside any host frame. */
  flushSync(action: () => void): void;
  /** The element to render: `element` inside the providers (a StrictMode root stays the root). */
  wrap(element: ReactNode): ReactNode;
  /** Releases every command the environment registered. */
  dispose(): void;
}

interface Owned {
  handler: UIActionHandler;
  lease: UIActionRegistrationLease | null;
}

export function createDirectEnvironment(options: DirectEnvironmentOptions = {}): DirectEnvironment {
  const handlerError = options.handlerError ?? null;
  const store = new RenderContextStore();
  const actionRegistry = options.actionRegistry ?? createActionRegistry();
  const owned = new Map<string, Owned>();
  let root: Pick<DirectRoot, "flush" | "flushSync"> | null = null;
  let disposed = false;

  let flushing = false;
  // Nested calls join the outer one: React flushes at the end of every flushSync, so an inner call
  // would commit the updates of a group of handlers (a focus move's blur and focus) one by one.
  const flushSync = (action: () => void): void => {
    if (root === null) throw new TypeError("the direct environment has no root");
    if (flushing) {
      action();
      return;
    }
    const attached = root;
    flushing = true;
    try {
      store.runRender("eager", () => attached.flushSync(action));
    } finally {
      flushing = false;
    }
  };

  const register = (commandId: string, handler: UIActionHandler): void => {
    if (disposed) return;
    const existing = owned.get(commandId);
    if (existing !== undefined) {
      existing.handler = handler;
      return;
    }
    const entry: Owned = { handler, lease: null };
    const wrapper: UIActionHandler = async (context, interaction) => {
      if (disposed || owned.get(commandId) !== entry) {
        throw new TypeError("the action's component is no longer mounted");
      }
      let pending: Promise<void> = Promise.resolve();
      flushSync(() => {
        pending = Promise.resolve(entry.handler(context, interaction));
      });
      await pending;
      if (root !== null) {
        const attached = root;
        store.runRender("eager", () => attached.flush());
      }
    };
    const registered = actionRegistry.registerLease(commandId, wrapper);
    if (!registered.ok) {
      throw new TypeError(`could not register ${commandId}: ${registered.error.code}`);
    }
    entry.lease = registered.value;
    owned.set(commandId, entry);
  };

  function unregister(commandId: string): void {
    owned.get(commandId)?.lease?.release();
    owned.delete(commandId);
  }

  for (const [commandId, handler] of Object.entries(options.actions ?? {})) {
    register(commandId, handler);
  }

  const scope: ReactActionScope = {
    // A registration the registry refuses throws, which `useAction` would report the same way.
    register: (commandId, handler): UIActionResult<null> => {
      register(commandId, handler);
      return { ok: true, value: null };
    },
    unregister,
  };
  const app = options.app ?? null;
  const noColor = options.noColor ?? ((): boolean => false);
  const ascii = options.ascii ?? ((): boolean => false);
  const openLinks = options.openLinks ?? true;
  const fewColors = options.fewColors ?? ((): boolean => false);

  return {
    store,
    actionRegistry,
    attach: (next) => {
      root = next;
    },
    flushSync,
    wrap(element) {
      if (
        React.isValidElement<{ children?: ReactNode }>(element) &&
        element.type === React.StrictMode
      ) {
        return React.createElement(
          React.StrictMode,
          null,
          React.createElement(
            RenderContextProvider,
            { store, actions: scope, app, noColor, ascii, fewColors, handlerError, openLinks },
            element.props.children,
          ),
        );
      }
      return React.createElement(
        RenderContextProvider,
        { store, actions: scope, app, noColor, ascii, fewColors, handlerError, openLinks },
        element,
      );
    },
    dispose() {
      disposed = true;
      for (const entry of owned.values()) entry.lease?.release();
      owned.clear();
    },
  };
}
