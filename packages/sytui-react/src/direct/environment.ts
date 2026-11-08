import * as React from "react";
import type { ReactNode } from "react";
import {
  createActionRegistry,
  type UIActionHandler,
  type UIActionResult,
  type UIActionRegistrationLease,
  type UIActionRegistry,
} from "@sytui/jsx";
import type { ReactActionResolver } from "../host-actions.ts";
import {
  RenderContextProvider,
  RenderContextStore,
  type AppServices,
  type ReactActionScope,
} from "../root-context.ts";
import type { DirectRoot } from "./reconciler.ts";

export interface DirectEnvironmentOptions {
  /** Commands the application registers up front, beside the ones its components own. */
  readonly actions?: Readonly<Record<string, UIActionHandler>>;
  readonly actionRegistry?: UIActionRegistry;
  readonly app?: AppServices;
}

/**
 * What the hooks of a direct root read: the render context, the command registry that
 * `useAction` and legacy `onAction` handlers register in, and the app services.
 */
export interface DirectEnvironment {
  readonly store: RenderContextStore;
  readonly actionRegistry: UIActionRegistry;
  /** The bridge's command source: one stable command per callback owner. */
  readonly resolveAction: ReactActionResolver;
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

let nextCommand = 0n;

export function createDirectEnvironment(options: DirectEnvironmentOptions = {}): DirectEnvironment {
  const store = new RenderContextStore();
  const actionRegistry = options.actionRegistry ?? createActionRegistry();
  const owned = new Map<string, Owned>();
  const commands = new WeakMap<object, string>();
  // A removed element's handler must not outlive it: its command is refused, as a retired one.
  const retired = new FinalizationRegistry<string>((commandId) => unregister(commandId));
  let root: Pick<DirectRoot, "flush" | "flushSync"> | null = null;
  let disposed = false;

  const flushSync = (action: () => void): void => {
    if (root === null) throw new TypeError("the direct environment has no root");
    const attached = root;
    store.runRender("eager", () => attached.flushSync(action));
  };

  const register = (commandId: string, handler: UIActionHandler): void => {
    if (disposed) return;
    const existing = owned.get(commandId);
    if (existing !== undefined) {
      existing.handler = handler;
      return;
    }
    const entry: Owned = { handler, lease: null };
    const wrapper: UIActionHandler = async (context) => {
      if (disposed || owned.get(commandId) !== entry) {
        throw new TypeError("the action's component is no longer mounted");
      }
      let pending: Promise<void> = Promise.resolve();
      flushSync(() => {
        pending = Promise.resolve(entry.handler(context));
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

  const resolveAction: ReactActionResolver = (owner, handler, disabled) => {
    const existing = commands.get(owner);
    if (disabled === true) {
      if (existing !== undefined) {
        unregister(existing);
        commands.delete(owner);
      }
      return "retired";
    }
    const commandId = existing ?? `@sytui/react/${(nextCommand++).toString(10)}`;
    if (existing === undefined) {
      commands.set(owner, commandId);
      retired.register(owner, commandId);
    }
    register(commandId, handler);
    return commandId;
  };

  return {
    store,
    actionRegistry,
    resolveAction,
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
            { store, actions: scope, app },
            element.props.children,
          ),
        );
      }
      return React.createElement(RenderContextProvider, { store, actions: scope, app }, element);
    },
    dispose() {
      disposed = true;
      for (const entry of owned.values()) entry.lease?.release();
      owned.clear();
    },
  };
}
