import type { NativeCommitContext, NativeStyleStateEvidence } from "./native-context.ts";
import type { NativeTargetBinding } from "./native-public-types.ts";

/** The `delta` argument of the native commit call: native merges the carried entries into its base. */
export interface NativeCommitContextDeltaWire {
  readonly serial: string;
  readonly baseSerial?: string;
  readonly removedTargetBindings?: readonly string[];
  readonly removedStyleStates?: readonly string[];
}

/** The target-binding and style-state arguments plus `delta` for one native commit call. */
export interface NativeContextTransport {
  readonly targetBindings: readonly NativeTargetBinding[] | undefined;
  readonly styleStates: readonly NativeStyleStateEvidence[] | undefined;
  readonly delta: NativeCommitContextDeltaWire;
}

interface Retained<Entry> {
  readonly list: readonly Entry[];
  readonly byKey: ReadonlyMap<string, Entry>;
}

interface Admitted {
  readonly sessionGeneration: string;
  readonly serial: number;
  readonly targets: Retained<NativeTargetBinding>;
  readonly styles: Retained<NativeStyleStateEvidence>;
}

interface Diff<Entry> {
  readonly changed: Entry[];
  readonly removed: string[];
  readonly retained: Retained<Entry>;
}

const EMPTY: readonly never[] = Object.freeze([]);

/** Structural equality of plain transport data: scalars, arrays and plain records. */
export function sameNativeData(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  const rightRecord = right as Readonly<Record<string, unknown>>;
  const leftRecord = left as Readonly<Record<string, unknown>>;
  return leftKeys.every(
    (key) => Object.hasOwn(rightRecord, key) && sameNativeData(leftRecord[key], rightRecord[key]),
  );
}

/**
 * Entries of `next` against the retained ones. `null` means the diff cannot be trusted (an entry
 * lacks its key or two entries share one), so the caller sends the set in full and native judges it.
 */
function diff<Entry extends object>(
  previous: Retained<Entry>,
  next: readonly Entry[],
  keyOf: (entry: Entry) => unknown,
): Diff<Entry> | null {
  if (next === previous.list) {
    return { changed: [], removed: [], retained: previous };
  }
  const byKey = new Map<string, Entry>();
  const changed: Entry[] = [];
  for (const entry of next) {
    const key = keyOf(entry);
    if (typeof key !== "string" || byKey.has(key)) return null;
    byKey.set(key, entry);
    const old = previous.byKey.get(key);
    if (old !== entry && !sameNativeData(old, entry)) changed.push(entry);
  }
  const removed: string[] = [];
  for (const key of previous.byKey.keys()) if (!byKey.has(key)) removed.push(key);
  return { changed, removed, retained: { list: next, byKey } };
}

function retain<Entry extends object>(
  list: readonly Entry[],
  keyOf: (entry: Entry) => unknown,
): Retained<Entry> | null {
  const byKey = new Map<string, Entry>();
  for (const entry of list) {
    const key = keyOf(entry);
    if (typeof key !== "string" || byKey.has(key)) return null;
    byKey.set(key, entry);
  }
  return { list, byKey };
}

const targetKey = (binding: NativeTargetBinding): unknown => binding.publicNode;
const styleKey = (state: NativeStyleStateEvidence): unknown => state.node;

/**
 * Remembers what native holds of the target bindings and style states the last admitted context
 * carried, so each later context travels as the changes since. Any doubt (a failed call, another
 * generation, a recovery frame, a call that bypassed the tracker) sends the sets in full again.
 */
export class NativeContextDeltaTracker {
  #admitted: Admitted | null = null;
  #serial = 0;
  #planned: Admitted | null = null;

  /** The next call changed native's base without telling the tracker, or failed: resend in full. */
  reset(): void {
    this.#admitted = null;
    this.#planned = null;
  }

  /** What to pass natively for `context`; follow with `admitted` once native accepted it. */
  plan(context: NativeCommitContext): NativeContextTransport {
    const targets = context.targetBindings ?? EMPTY;
    const styles = context.styleStates ?? EMPTY;
    const serial = (this.#serial += 1);
    const admitted = this.#admitted;
    const previous =
      admitted === null ||
      admitted.sessionGeneration !== context.sessionGeneration ||
      context.fullFrame === true ||
      context.recoveryOfTransaction !== undefined
        ? null
        : admitted;
    const changedTargets = previous === null ? null : diff(previous.targets, targets, targetKey);
    const changedStyles = previous === null ? null : diff(previous.styles, styles, styleKey);
    if (previous === null || changedTargets === null || changedStyles === null) {
      const retainedTargets = retain(targets, targetKey);
      const retainedStyles = retain(styles, styleKey);
      this.#planned =
        retainedTargets === null || retainedStyles === null
          ? null
          : {
              sessionGeneration: context.sessionGeneration,
              serial,
              targets: retainedTargets,
              styles: retainedStyles,
            };
      return {
        targetBindings: context.targetBindings,
        styleStates: context.styleStates,
        delta: { serial: String(serial) },
      };
    }
    this.#planned = {
      sessionGeneration: context.sessionGeneration,
      serial,
      targets: changedTargets.retained,
      styles: changedStyles.retained,
    };
    return {
      targetBindings: changedTargets.changed,
      styleStates: changedStyles.changed,
      delta: {
        serial: String(serial),
        baseSerial: String(previous.serial),
        ...(changedTargets.removed.length === 0
          ? {}
          : { removedTargetBindings: changedTargets.removed }),
        ...(changedStyles.removed.length === 0
          ? {}
          : { removedStyleStates: changedStyles.removed }),
      },
    };
  }

  /** Native admitted the planned context: later deltas are relative to it. */
  admitted(): void {
    this.#admitted = this.#planned;
    this.#planned = null;
  }
}
