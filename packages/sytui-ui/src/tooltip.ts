import {
  copyElementLifecycleMetadata,
  elementLifecycleMetadataFor,
  retainElementLifecycle,
  type UIElement,
  type UIElementLifecycleMetadata,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import {
  type Controller,
  type ControllerDispatch,
  type ControllerError,
  type ControllerInput,
  type ControllerResult,
  defaultInteractionScheduler,
  interactionDelay,
  resolveInteractionTimingPolicy,
  type InteractionEnvironment,
  type InteractionScheduler,
  type InteractionTimer,
  type InteractionTimingPolicy,
} from "@sytui/controllers";

/** Timer boundary used by delayed tooltip discovery. */
export type TooltipTimer = InteractionTimer;
export type TooltipScheduler = InteractionScheduler;

export const DEFAULT_TOOLTIP_OPEN_DELAY_MS = 500;
export const DEFAULT_TOOLTIP_CLOSE_DELAY_MS = 100;
export const MAX_TOOLTIP_DELAY_MS = 60_000;

export type TooltipPendingTransition = "open" | "close" | null;

/** Observable trigger state for one tooltip. */
export interface TooltipTimingSnapshot {
  readonly kind: "tooltip-timing";
  readonly revision: bigint;
  readonly status: "active";
  readonly open: boolean;
  readonly focused: boolean;
  readonly hovered: boolean;
  readonly pending: TooltipPendingTransition;
}

/** Typed trigger callbacks used by a host to bridge focus and pointer entry. */
export interface TooltipTriggerBridge {
  readonly onFocus: () => TooltipTimingSnapshot;
  readonly onBlur: () => TooltipTimingSnapshot;
  readonly onPointerEnter: () => TooltipTimingSnapshot;
  readonly onPointerLeave: () => TooltipTimingSnapshot;
}

export interface TooltipTimingOptions {
  /** Initial controlled visibility. It remains visible until `close`/`dismiss`. */
  readonly open?: boolean;
  /** Delay before focus or hover reveals the tooltip. */
  readonly openDelayMs?: number;
  /** Delay before the tooltip closes after both triggers leave. */
  readonly closeDelayMs?: number;
  /** Reduced-motion users get immediate discovery and dismissal. */
  readonly reducedMotion?: boolean;
  /** Route and motion evidence used to derive tooltip timing. */
  readonly environment?: InteractionEnvironment;
  /** Route identity used to invalidate stale delayed discovery. */
  readonly routeGeneration?: string;
  /** Inject a deterministic timer boundary instead of relying on global timers. */
  readonly scheduler?: TooltipScheduler;
}

export type TooltipTimingListener = (snapshot: TooltipTimingSnapshot) => void;

/**
 * Coordinates focus and pointer discovery without owning rendering or focus.
 * A tooltip is opened by either trigger, and closes only after both triggers
 * leave. `dismiss` suppresses rediscovery until the trigger is exited.
 */
export class TooltipTimingController implements Controller<TooltipTimingSnapshot> {
  readonly #scheduler: TooltipScheduler;
  readonly #openDelayMs: number;
  readonly #closeDelayMs: number;
  readonly #timingPolicy: InteractionTimingPolicy;
  readonly #listeners = new Set<TooltipTimingListener>();
  #timer: TooltipTimer | null = null;
  #timerToken: object | null = null;
  #dismissed = false;
  #disposed = false;
  #listenerFailure: ControllerError | null = null;
  #routeGeneration: string | undefined;
  readonly #trigger: TooltipTriggerBridge;
  readonly #triggerLifecycleMetadata: UIElementLifecycleMetadata;
  #triggerElement: UIElement | null = null;
  #snapshot: TooltipTimingSnapshot;

  constructor(options: TooltipTimingOptions = {}) {
    this.#scheduler = options.scheduler ?? defaultInteractionScheduler;
    this.#openDelayMs = normalizeDelay(options.openDelayMs, DEFAULT_TOOLTIP_OPEN_DELAY_MS);
    this.#closeDelayMs = normalizeDelay(options.closeDelayMs, DEFAULT_TOOLTIP_CLOSE_DELAY_MS);
    this.#timingPolicy = resolveInteractionTimingPolicy({
      ...options.environment,
      ...(options.reducedMotion === undefined ? {} : { reducedMotion: options.reducedMotion }),
    });
    this.#routeGeneration = options.routeGeneration;
    this.#snapshot = freezeSnapshot({
      kind: "tooltip-timing",
      revision: 0n,
      status: "active",
      open: options.open === true,
      focused: false,
      hovered: false,
      pending: null,
    });
    this.#trigger = createTooltipTriggerBridge(this);
    this.#triggerLifecycleMetadata = Object.freeze({
      onBlur: () => {
        this.#trigger.onBlur();
      },
      onFocus: () => {
        this.#trigger.onFocus();
      },
      onPointerEnter: () => {
        this.#trigger.onPointerEnter();
      },
      onPointerLeave: () => {
        this.#trigger.onPointerLeave();
      },
      subscribe: (listener: () => void) => this.subscribe(() => listener()),
      dispose: () => {
        this.detach();
      },
    });
  }

  get snapshot(): TooltipTimingSnapshot {
    return this.#snapshot;
  }

  get listenerFailure(): ControllerError | null {
    return this.#listenerFailure;
  }

  /** Return the four callbacks a rendered trigger needs for discovery. */
  get trigger(): TooltipTriggerBridge {
    return this.#trigger;
  }

  /** Host-neutral metadata retained beside a rendered trigger. */
  get triggerLifecycleMetadata(): UIElementLifecycleMetadata {
    return this.#triggerLifecycleMetadata;
  }

  /** Preserve one lifecycle record while a host rerenders this tooltip. */
  attachTriggerElement(element: UIElement): UIElement {
    const previous = this.#triggerElement;
    if (previous !== null && elementLifecycleMetadataFor(previous) !== undefined) {
      copyElementLifecycleMetadata(previous, element);
    } else {
      retainElementLifecycle(element, this.#triggerLifecycleMetadata);
    }
    this.#triggerElement = element;
    return element;
  }

  subscribe(listener: TooltipTimingListener): () => void {
    if (this.#disposed) return () => undefined;
    if (typeof listener !== "function") throw new TypeError("tooltip listener must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  focus(): TooltipTimingSnapshot {
    return this.setTrigger("focused", true);
  }

  blur(): TooltipTimingSnapshot {
    return this.setTrigger("focused", false);
  }

  /** Pointer-enter discovery; focus remains an independent no-pointer path. */
  hover(): TooltipTimingSnapshot {
    return this.setTrigger("hovered", true);
  }

  /** Pointer-leave discovery. The tooltip remains while focus is retained. */
  leave(): TooltipTimingSnapshot {
    return this.setTrigger("hovered", false);
  }

  /** Detach a rendered trigger without permanently disposing this controller. */
  detach(): TooltipTimingSnapshot {
    if (this.#disposed) return this.#snapshot;
    this.cancelTimer();
    this.#dismissed = false;
    return this.commit({ open: false, focused: false, hovered: false, pending: null });
  }

  /** Immediate programmatic opening, independent of either trigger. */
  open(): TooltipTimingSnapshot {
    if (this.#disposed) return this.#snapshot;
    this.#dismissed = false;
    this.cancelTimer();
    return this.commit({ open: true, pending: null });
  }

  /** Immediate programmatic closing. */
  close(): TooltipTimingSnapshot {
    if (this.#disposed) return this.#snapshot;
    this.cancelTimer();
    return this.commit({ open: false, pending: null });
  }

  /**
   * Dismissal used by Escape and secondary-click. An active trigger must leave
   * before it can discover the tooltip again, preventing immediate reopen.
   */
  dismiss(): TooltipTimingSnapshot {
    if (this.#disposed) return this.#snapshot;
    this.cancelTimer();
    this.#dismissed = this.#snapshot.focused || this.#snapshot.hovered;
    return this.commit({ open: false, pending: null });
  }

  dispose(): ControllerResult<null> {
    if (this.#disposed) return { ok: true, value: null };
    this.#disposed = true;
    this.cancelTimer();
    this.#listeners.clear();
    return { ok: true, value: null };
  }

  /** Route the rendered tooltip's shared keyboard/pointer commands. */
  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TooltipTimingSnapshot>> {
    if (this.#disposed) return tooltipControllerFailure("tooltip.dispatch", "disposed");
    const before = this.#snapshot.revision;
    const commandId = tooltipCommandForInput(input, this.#snapshot.open);
    if (commandId === null) {
      return tooltipControllerFailure(
        "tooltip.dispatch",
        input.kind,
        "tooltip.open/tooltip.close or focus/pointer discovery input",
      );
    }
    switch (commandId) {
      case "tooltip.open":
        this.open();
        break;
      case "tooltip.close":
        if (tooltipDismisses(input)) this.dismiss();
        else this.close();
        break;
      case "tooltip.focus":
        this.focus();
        break;
      case "tooltip.blur":
        this.blur();
        break;
      case "tooltip.hover":
        this.hover();
        break;
      case "tooltip.leave":
        this.leave();
        break;
    }
    return {
      ok: true,
      value: Object.freeze({
        activated: false,
        changed: before !== this.#snapshot.revision,
        commandId,
        snapshot: this.#snapshot,
      }),
    };
  }

  /** Cancel discovery when a route changes; stale callbacks cannot reopen it. */
  routeChanged(routeGeneration?: string): TooltipTimingSnapshot {
    if (this.#disposed) return this.#snapshot;
    if (routeGeneration !== undefined && routeGeneration === this.#routeGeneration) {
      return this.#snapshot;
    }
    this.#routeGeneration = routeGeneration;
    this.#dismissed = false;
    this.cancelTimer();
    return this.commit({ open: false, focused: false, hovered: false, pending: null });
  }

  private setTrigger(trigger: "focused" | "hovered", active: boolean): TooltipTimingSnapshot {
    if (this.#disposed) return this.#snapshot;
    const next = { [trigger]: active } as Partial<TooltipTimingSnapshot>;
    const focused = trigger === "focused" ? active : this.#snapshot.focused;
    const hovered = trigger === "hovered" ? active : this.#snapshot.hovered;
    if (!focused && !hovered) this.#dismissed = false;

    const snapshot = this.commit(next);
    if (this.#dismissed) return snapshot;
    if (focused || hovered) {
      if (this.#snapshot.open) {
        this.cancelTimer();
        return this.commit({ pending: null });
      }
      this.schedule("open", this.effectiveDelay(this.#openDelayMs));
      return this.#snapshot;
    }
    if (!this.#snapshot.open) {
      this.cancelTimer();
      return this.commit({ pending: null });
    }
    this.schedule("close", this.effectiveDelay(this.#closeDelayMs));
    return this.#snapshot;
  }

  private schedule(kind: Exclude<TooltipPendingTransition, null>, delayMs: number): void {
    if (this.#snapshot.pending === kind && this.#timer !== null) return;
    this.cancelTimer();
    const token = {};
    this.#timerToken = token;
    this.commit({ pending: kind });
    const finish = (): void => {
      if (this.#timerToken !== token) return;
      this.#timerToken = null;
      this.#timer = null;
      if (kind === "open") {
        if (this.#dismissed || (!this.#snapshot.focused && !this.#snapshot.hovered)) {
          this.commit({ pending: null });
          return;
        }
        this.commit({ open: true, pending: null });
        return;
      }
      if (!this.#snapshot.focused && !this.#snapshot.hovered) {
        this.commit({ open: false, pending: null });
      } else {
        this.commit({ pending: null });
      }
    };
    if (delayMs === 0) {
      finish();
      return;
    }
    let timer: TooltipTimer | undefined;
    this.#timer = {
      cancel: () => timer?.cancel(),
    };
    timer = this.#scheduler.schedule(finish, delayMs);
    // A synchronous scheduler may run the callback before schedule returns.
    if (this.#timerToken !== token) timer.cancel();
  }

  private cancelTimer(): void {
    this.#timer?.cancel();
    this.#timer = null;
    this.#timerToken = null;
  }

  private effectiveDelay(delayMs: number): number {
    return interactionDelay(delayMs, this.#timingPolicy);
  }

  private commit(patch: Partial<TooltipTimingSnapshot>): TooltipTimingSnapshot {
    const next = freezeSnapshot({ ...this.#snapshot, ...patch });
    if (sameSnapshot(this.#snapshot, next)) return this.#snapshot;
    this.#snapshot = freezeSnapshot({ ...next, revision: this.#snapshot.revision + 1n });
    for (const listener of this.#listeners) {
      try {
        listener(this.#snapshot);
      } catch (cause: unknown) {
        this.#listenerFailure ??= tooltipListenerFailure(cause);
        this.#listeners.delete(listener);
      }
    }
    return this.#snapshot;
  }
}

/** Build a stable, typed bridge for a tooltip trigger's host event hooks. */
export function createTooltipTriggerBridge(
  controller: TooltipTimingController,
): TooltipTriggerBridge {
  if (!(controller instanceof TooltipTimingController)) {
    throw new TypeError("tooltip trigger bridge requires a TooltipTimingController");
  }
  return Object.freeze({
    onBlur: () => controller.blur(),
    onFocus: () => controller.focus(),
    onPointerEnter: () => controller.hover(),
    onPointerLeave: () => controller.leave(),
  });
}

/** Retain trigger callbacks without placing executable values in scene props. */
export function attachTooltipTriggerBridge(
  element: UIElement,
  controller: TooltipTimingController | undefined,
): UIElement {
  return controller === undefined ? element : controller.attachTriggerElement(element);
}

type TooltipCommandId =
  | "tooltip.blur"
  | "tooltip.close"
  | "tooltip.focus"
  | "tooltip.hover"
  | "tooltip.leave"
  | "tooltip.open";

function tooltipCommandForInput(input: ControllerInput, open: boolean): TooltipCommandId | null {
  if (input.kind === "command") return tooltipCommandId(input.commandId);
  if (input.kind === "pointer") {
    if (input.commandId !== undefined) return tooltipCommandId(input.commandId);
    if (input.gesture === "context") return "tooltip.close";
    if (input.gesture === "activate") return open ? "tooltip.close" : "tooltip.open";
    return null;
  }
  if (input.kind === "keyboard") {
    if (input.key === "Escape" || input.key === "Esc") return "tooltip.close";
    if (input.key === "Enter" || input.key === " ") return open ? "tooltip.close" : "tooltip.open";
  }
  return null;
}

function tooltipCommandId(commandId: string): TooltipCommandId | null {
  return commandId === "tooltip.open" ||
    commandId === "tooltip.close" ||
    commandId === "tooltip.focus" ||
    commandId === "tooltip.blur" ||
    commandId === "tooltip.hover" ||
    commandId === "tooltip.leave"
    ? commandId
    : null;
}

function tooltipDismisses(input: ControllerInput): boolean {
  return (
    (input.kind === "keyboard" && (input.key === "Escape" || input.key === "Esc")) ||
    (input.kind === "pointer" && input.gesture === "context")
  );
}

function tooltipControllerFailure(
  operation: string,
  received: string,
  expected = "a supported tooltip input",
): ControllerResult<never> {
  return {
    ok: false,
    error: Object.freeze({
      code: "controller-invalid-input",
      operation,
      expected: Object.freeze([expected]),
      received: Object.freeze([received]),
      remedy: "dispatch a tooltip command or trigger event supported by the rendered tooltip",
      redacted: true,
    }),
  };
}

function tooltipListenerFailure(cause: unknown): ControllerError {
  return Object.freeze({
    code: "controller-listener-failed",
    operation: "tooltip.listener",
    expected: Object.freeze(["a listener that completes without throwing"]),
    received: Object.freeze([cause instanceof Error ? cause.name : typeof cause]),
    remedy: "repair the tooltip listener before subscribing it again",
    redacted: true,
  });
}

export interface TooltipTriggerSemanticsOptions {
  readonly label: string;
  readonly contentId?: UIKey;
  readonly open: boolean;
  readonly semantics?: Omit<UISemantics, "role">;
}

export interface TooltipContentSemanticsOptions {
  readonly label: string;
  readonly content: string;
  readonly triggerId?: UIKey;
  readonly reducedMotion?: boolean;
  readonly semantics?: Omit<UISemantics, "role">;
}

/** Stable dismissal wording shared by the trigger and live content surface. */
export const TOOLTIP_DISMISSAL_DESCRIPTION = "Press Escape or secondary-click to dismiss.";

/** Associate the focusable trigger with its optional status surface. */
export function tooltipTriggerSemantics(options: TooltipTriggerSemanticsOptions): UISemantics {
  const relationships = relationshipList(options.semantics?.relationships, options.contentId);
  return {
    ...options.semantics,
    role: "button",
    name: options.semantics?.name ?? options.label,
    description: options.semantics?.description ?? TOOLTIP_DISMISSAL_DESCRIPTION,
    state: { ...options.semantics?.state, expanded: options.open },
    ...(relationships === undefined ? {} : { relationships }),
  };
}

/** Expose full text as both the rendered value and an assistive status. */
export function tooltipContentSemantics(options: TooltipContentSemanticsOptions): UISemantics {
  const relationships = relationshipList(options.semantics?.relationships, options.triggerId);
  return {
    ...options.semantics,
    role: "status",
    name: options.semantics?.name ?? `${options.label} details`,
    value: options.content,
    description: options.semantics?.description ?? TOOLTIP_DISMISSAL_DESCRIPTION,
    live: options.semantics?.live ?? "polite",
    ...(relationships === undefined ? {} : { relationships }),
  };
}

function relationshipList(
  source: readonly UIKey[] | undefined,
  target: UIKey | undefined,
): readonly UIKey[] | undefined {
  if (target === undefined) return source;
  const relationships = [...(source ?? [])];
  if (!relationships.some((candidate) => String(candidate) === String(target))) {
    relationships.push(target);
  }
  return Object.freeze(relationships);
}

function normalizeDelay(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0)
    throw new TypeError("tooltip delay must be non-negative");
  return Math.min(MAX_TOOLTIP_DELAY_MS, Math.floor(value));
}

function freezeSnapshot(snapshot: TooltipTimingSnapshot): TooltipTimingSnapshot {
  return Object.freeze({ ...snapshot });
}

function sameSnapshot(left: TooltipTimingSnapshot, right: TooltipTimingSnapshot): boolean {
  return (
    left.open === right.open &&
    left.focused === right.focused &&
    left.hovered === right.hovered &&
    left.pending === right.pending
  );
}
