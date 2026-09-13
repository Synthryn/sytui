import {
  HostIdentityError,
  HostIdentityReconciler,
  type HostIdentityLifecycle,
  type HostIdentityOptions,
  type HostIdentityResult,
  type HostIdentityStats,
} from "./host-identity.ts";
import { renderComponent, type UIComponentIdentity } from "./elements.ts";
import type { SliceHandle } from "./mutation-slice.ts";
import type { UIElement } from "./types.ts";
import type { MotionCompilation } from "@sytui/core";

export interface ComponentErrorContext {
  readonly phase: "render" | "reconcile";
  readonly component: UIComponentIdentity | null;
  readonly root: UIElement | null;
}

export type ComponentErrorBoundary =
  | UIElement
  | ((error: unknown, context: ComponentErrorContext) => UIElement);

export interface ComponentReconcilerOptions extends HostIdentityOptions {
  readonly errorBoundary?: ComponentErrorBoundary;
}

export interface ComponentReconciliationResult extends HostIdentityResult {
  readonly root: UIElement;
  readonly usedErrorBoundary: boolean;
  readonly error: Error | null;
}

/**
 * Coordinates component evaluation and host identity in one bounded commit.
 * Component functions and lifecycle callbacks stay in TypeScript; only the
 * resulting mutation batch crosses the host boundary.
 */
export class IncrementalComponentReconciler {
  readonly #host: HostIdentityReconciler;
  readonly #errorBoundary: ComponentErrorBoundary | undefined;
  #disposed = false;

  constructor(options: ComponentReconcilerOptions = {}) {
    this.#host = new HostIdentityReconciler(options);
    this.#errorBoundary = options.errorBoundary;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get stats(): HostIdentityStats {
    return this.#host.stats;
  }

  reconcile(
    root: UIElement,
    callbackTokens: ReadonlyMap<string, bigint> = new Map(),
  ): ComponentReconciliationResult {
    this.assertActive();
    try {
      return this.commit(root, callbackTokens, false, null);
    } catch (cause: unknown) {
      return this.recover(cause, "reconcile", null, root, callbackTokens);
    }
  }

  render(
    component: UIComponentIdentity,
    props: Readonly<object>,
    callbackTokens: ReadonlyMap<string, bigint> = new Map(),
  ): ComponentReconciliationResult {
    this.assertActive();
    let root: UIElement;
    try {
      root = renderComponent(component, props);
    } catch (cause: unknown) {
      return this.recover(cause, "render", component, null, callbackTokens);
    }
    return this.reconcile(root, callbackTokens);
  }

  dispose(): HostIdentityResult {
    if (this.#disposed) return this.#host.dispose();
    this.#disposed = true;
    return this.#host.dispose();
  }

  snapshot(): ReadonlyMap<string, SliceHandle> {
    return this.#host.snapshot();
  }

  handleFor(identity: string): SliceHandle | null {
    return this.#host.handleFor(identity);
  }

  motionFor(identity: string): MotionCompilation | null {
    return this.#host.motionFor(identity);
  }

  /** Admit a native lifecycle completion for the next source reconciliation. */
  settleLifecycleMotion(identity: string, handle: SliceHandle): boolean {
    this.assertActive();
    return this.#host.settleLifecycleMotion({ identity, handle });
  }

  private commit(
    root: UIElement,
    callbackTokens: ReadonlyMap<string, bigint>,
    usedErrorBoundary: boolean,
    error: Error | null,
  ): ComponentReconciliationResult {
    const result = this.#host.reconcile(root, callbackTokens);
    return Object.freeze({
      ...result,
      root,
      usedErrorBoundary,
      error,
    });
  }

  private recover(
    cause: unknown,
    phase: ComponentErrorContext["phase"],
    component: UIComponentIdentity | null,
    root: UIElement | null,
    callbackTokens: ReadonlyMap<string, bigint>,
  ): ComponentReconciliationResult {
    const boundary = this.#errorBoundary;
    if (boundary === undefined) throw cause;
    const context = Object.freeze({ phase, component, root });
    let fallback: UIElement;
    try {
      fallback = typeof boundary === "function" ? boundary(cause, context) : boundary;
    } catch (boundaryCause: unknown) {
      throw new HostIdentityError(
        "host-identity-invalid",
        `error boundary failed while handling ${describeCause(boundaryCause)}`,
      );
    }
    if (fallback === null || typeof fallback !== "object") {
      throw new HostIdentityError(
        "host-identity-invalid",
        "error boundary must return a UIElement",
      );
    }
    return this.commit(
      fallback,
      callbackTokens,
      true,
      cause instanceof Error ? cause : new Error(describeCause(cause)),
    );
  }

  private assertActive(): void {
    if (this.#disposed) {
      throw new HostIdentityError(
        "host-identity-disposed",
        "cannot reconcile a disposed component reconciler",
      );
    }
  }
}

export type ComponentReconciler = IncrementalComponentReconciler;

export function createComponentReconciler(
  options: ComponentReconcilerOptions = {},
): IncrementalComponentReconciler {
  return new IncrementalComponentReconciler(options);
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}:${cause.message.length}`;
  return typeof cause;
}

export type { HostIdentityLifecycle };
