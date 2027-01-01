import { listEdit } from "../runtime/list-edit.ts";
import {
  interactionAdmission,
  type InteractionAdmission,
} from "./interaction-admission-private.ts";
import { DEEP_FROZEN } from "./interaction-prepared-private.ts";
import { validateTargetReplacement } from "./interaction-reconciliation.ts";
import type { VisualLayer } from "./interaction-pointer.ts";
import {
  decimalId,
  describeUnknown,
  errorRecord,
  type InteractionResult,
  MAX_INTERACTION_DEPTH,
  MAX_INTERACTION_TARGETS,
  type KeyModifier,
  type KeyStroke,
  type NodeId,
  type PointerButton,
  type PointerGesture,
  type PointerPhase,
} from "./interaction-shared.ts";
import { success, failure } from "../runtime/result.ts";

export type InteractionEventKind = "keyboard" | "pointer" | "programmatic" | "wheel";
export type InteractionEventPhase = "capture" | "target" | "bubble";

export interface InteractionTarget {
  readonly nodeId: NodeId;
  readonly parentId: NodeId | null;
  readonly layer: VisualLayer;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly focusable: boolean;
  /** False: focusable by keyboard, but a pointer press leaves focus where it was. */
  readonly pointerFocus?: boolean;
  readonly disabled: boolean;
}

export type InteractionInput =
  | Readonly<{ readonly kind: "keyboard"; readonly sequence: readonly KeyStroke[] }>
  | Readonly<{
      readonly kind: "pointer";
      readonly pointerId: number;
      readonly phase: Exclude<PointerPhase, "wheel">;
      readonly column: number;
      /** The column of the text under the pointer, where the terminal shows it elsewhere. */
      readonly textColumn?: number;
      readonly row: number;
      readonly gesture: PointerGesture;
      readonly button: PointerButton;
      readonly modifiers?: readonly KeyModifier[];
    }>
  | Readonly<{
      readonly kind: "wheel";
      readonly pointerId: number;
      readonly column: number;
      readonly textColumn?: number;
      readonly row: number;
      readonly deltaColumn: number;
      readonly deltaRow: number;
      readonly modifiers?: readonly KeyModifier[];
    }>
  | Readonly<{ readonly kind: "programmatic"; readonly commandId: string }>;

export interface SyntheticEventSnapshot {
  readonly kind: InteractionEventKind;
  readonly targetId: NodeId;
  readonly currentTargetId: NodeId;
  readonly phase: InteractionEventPhase;
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

export class SyntheticInteractionEvent {
  readonly kind: InteractionEventKind;
  readonly targetId: NodeId;
  readonly input: InteractionInput;
  #currentTargetId: NodeId;
  #phase: InteractionEventPhase = "capture";
  #defaultPrevented = false;
  #propagationStopped = false;
  #immediatePropagationStopped = false;

  constructor(kind: InteractionEventKind, targetId: NodeId, input: InteractionInput) {
    this.kind = kind;
    this.targetId = targetId;
    this.input = input;
    this.#currentTargetId = targetId;
  }

  get currentTargetId(): NodeId {
    return this.#currentTargetId;
  }

  get phase(): InteractionEventPhase {
    return this.#phase;
  }

  get defaultPrevented(): boolean {
    return this.#defaultPrevented;
  }

  get propagationStopped(): boolean {
    return this.#propagationStopped;
  }

  get immediatePropagationStopped(): boolean {
    return this.#immediatePropagationStopped;
  }

  preventDefault(): void {
    this.#defaultPrevented = true;
  }

  stopPropagation(): void {
    this.#propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.#immediatePropagationStopped = true;
    this.#propagationStopped = true;
  }

  snapshot(): SyntheticEventSnapshot {
    return Object.freeze({
      kind: this.kind,
      targetId: this.targetId,
      currentTargetId: this.currentTargetId,
      phase: this.phase,
      defaultPrevented: this.defaultPrevented,
      propagationStopped: this.propagationStopped,
      immediatePropagationStopped: this.immediatePropagationStopped,
    });
  }

  setCurrentTarget(nodeId: NodeId, phase: InteractionEventPhase): void {
    this.#currentTargetId = nodeId;
    this.#phase = phase;
    this.#immediatePropagationStopped = false;
  }
}

export type InteractionListener = (event: SyntheticInteractionEvent) => void;

interface ListenerBucket {
  readonly capture: InteractionListener[];
  readonly target: InteractionListener[];
  readonly bubble: InteractionListener[];
}

export interface EventDispatchResult {
  readonly event: SyntheticEventSnapshot;
  readonly path: readonly NodeId[];
}

export class EventDispatcher {
  readonly #targets = new Map<string, InteractionTarget>();
  readonly #listeners = new Map<string, ListenerBucket>();
  readonly #maxTargets: number;
  /** The deeply frozen array the targets were last replaced with, until anything else changes them. */
  #source: readonly InteractionTarget[] | null = null;
  /** What `#targets` holds, until a target is registered or removed on its own. */
  #checked: readonly InteractionTarget[] | null = null;

  constructor(options: Readonly<{ readonly maxTargets?: number }> = {}) {
    this.#maxTargets = Math.min(
      MAX_INTERACTION_TARGETS,
      Math.max(1, Math.floor(options.maxTargets ?? MAX_INTERACTION_TARGETS)),
    );
  }

  get limits(): Readonly<{ readonly maxTargets: number }> {
    return Object.freeze({ maxTargets: this.#maxTargets });
  }

  registerTarget(target: InteractionTarget): InteractionResult<boolean> {
    const key = decimalId(target.nodeId);
    if (target.nodeId < 0n || this.#targets.has(key)) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.register",
          ["a unique non-negative node ID"],
          [key],
          "register each semantic target once",
        ),
      );
    }
    if (this.#targets.size >= this.#maxTargets) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.target.register",
          [`at most ${this.#maxTargets} targets`],
          [String(this.#targets.size + 1)],
          "remove an inactive target before registering another",
        ),
      );
    }
    this.#targets.set(key, Object.freeze({ ...target }));
    this.#source = null;
    this.#checked = null;
    return success(true);
  }

  unregisterTarget(nodeId: NodeId): InteractionResult<boolean> {
    const deleted = this.#targets.delete(decimalId(nodeId));
    if (!deleted) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.unregister",
          ["an existing target"],
          [decimalId(nodeId)],
          "inspect registered targets before removing one",
        ),
      );
    }
    this.#listeners.delete(decimalId(nodeId));
    this.#source = null;
    this.#checked = null;
    return success(true);
  }

  /** All or nothing. Listeners on surviving node IDs are kept. */
  replaceTargets(targets: readonly InteractionTarget[]): InteractionResult<boolean> {
    if (targets === this.#source) return success(true);
    const checked = validateTargetReplacement(targets, this.#maxTargets);
    if (!checked.ok) return checked;
    const edit = this.#checked === null ? undefined : listEdit(checked.value, this.#checked);
    if (edit === undefined || this.#checked === null) {
      this.#targets.clear();
    } else {
      for (const position of edit.gone) {
        const gone = this.#checked[position];
        if (gone !== undefined) this.#targets.delete(decimalId(gone.nodeId));
      }
    }
    const fresh = edit?.fresh.flatMap((position) => checked.value[position] ?? []);
    for (const target of fresh ?? checked.value) {
      this.#targets.set(decimalId(target.nodeId), target);
    }
    for (const key of this.#listeners.keys()) {
      if (!this.#targets.has(key)) this.#listeners.delete(key);
    }
    this.#checked = checked.value;
    this.#source = DEEP_FROZEN.has(targets) ? targets : null;
    return success(true);
  }

  addListener(
    nodeId: NodeId,
    phase: InteractionEventPhase,
    listener: InteractionListener,
  ): InteractionResult<() => void> {
    if (!this.#targets.has(decimalId(nodeId))) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.listener.add",
          ["a registered target"],
          [decimalId(nodeId)],
          "register the target before adding listeners",
        ),
      );
    }
    const key = decimalId(nodeId);
    const bucket = this.#listeners.get(key) ?? { capture: [], target: [], bubble: [] };
    bucket[phase].push(listener);
    this.#listeners.set(key, bucket);
    return success((): void => {
      const index = bucket[phase].indexOf(listener);
      if (index >= 0) bucket[phase].splice(index, 1);
    });
  }

  dispatch(targetId: NodeId, input: InteractionInput): InteractionResult<EventDispatchResult> {
    const admission = interactionAdmission(input);
    const targetKey = decimalId(targetId);
    if (!this.#targets.has(targetKey)) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.event.dispatch",
          ["a registered event target"],
          [targetKey],
          "hit-test or focus a visible registered target",
        ),
      );
    }
    const path: NodeId[] = [];
    const seen = new Set<string>();
    let current: NodeId | null = targetId;
    while (current !== null) {
      const key = decimalId(current);
      if (seen.has(key) || path.length >= MAX_INTERACTION_DEPTH) {
        return failure(
          errorRecord(
            "interaction-limit-exceeded",
            "interaction.event.dispatch",
            [`an acyclic target path of at most ${MAX_INTERACTION_DEPTH} nodes`],
            [key],
            "repair the semantic parent chain before dispatch",
          ),
        );
      }
      const target = this.#targets.get(key);
      if (target === undefined) {
        return failure(
          errorRecord(
            "interaction-target-invalid",
            "interaction.event.dispatch",
            ["every parent in the target path to be registered"],
            [key],
            "admit the complete target ancestry before dispatch",
          ),
        );
      }
      seen.add(key);
      path.push(current);
      current = target.parentId;
    }
    const event = new SyntheticInteractionEvent(input.kind, targetId, input);
    for (const nodeId of path.toReversed()) {
      if (nodeId === targetId) break;
      const invoked = this.invoke(nodeId, "capture", event, admission);
      if (!invoked.ok) return invoked;
      if (!invoked.value || event.propagationStopped) break;
    }
    if (!event.propagationStopped) {
      const invoked = this.invoke(targetId, "target", event, admission);
      if (!invoked.ok) return invoked;
    }
    if (!event.propagationStopped) {
      for (const nodeId of path.slice(1)) {
        const invoked = this.invoke(nodeId, "bubble", event, admission);
        if (!invoked.ok) return invoked;
        if (!invoked.value || event.propagationStopped) break;
      }
    }
    return success(Object.freeze({ event: event.snapshot(), path: Object.freeze(path) }));
  }

  getTarget(nodeId: NodeId): InteractionTarget | undefined {
    return this.#targets.get(decimalId(nodeId));
  }

  private invoke(
    nodeId: NodeId,
    phase: InteractionEventPhase,
    event: SyntheticInteractionEvent,
    admission?: InteractionAdmission,
  ): InteractionResult<boolean> {
    const bucket = this.#listeners.get(decimalId(nodeId));
    if (bucket === undefined) return success(true);
    event.setCurrentTarget(nodeId, phase);
    for (const listener of bucket[phase]) {
      const allowed = admission?.();
      if (allowed !== undefined && !allowed.ok) {
        event.stopImmediatePropagation();
        return failure(allowed.error);
      }
      try {
        listener(event);
      } catch (cause: unknown) {
        event.stopImmediatePropagation();
        return failure(
          errorRecord(
            "interaction-event-failed",
            "interaction.event.listener",
            ["a listener that completes without throwing"],
            [describeUnknown(cause)],
            "repair the listener before dispatching this event again",
          ),
        );
      }
      if (event.immediatePropagationStopped) return success(false);
    }
    return success(true);
  }
}
