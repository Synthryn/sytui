import type { NativeCommitContext, NativeStyleStateEvidence } from "./native-context.ts";
import type { NativeTargetBinding } from "./native-public-types.ts";

interface NativeCommitContextDeltaWire {
  readonly serial: string;
  readonly baseSerial?: string;
  readonly removedTargetBindings?: readonly string[];
  readonly removedStyleStates?: readonly string[];
}

export interface NativeContextTransport {
  readonly targetBindings: readonly NativeTargetBinding[] | undefined;
  readonly styleStates: readonly NativeStyleStateEvidence[] | undefined;
  readonly delta: NativeCommitContextDeltaWire;
}

interface Retained<Entry> {
  readonly list: readonly Entry[];
  /** Absent after a change that kept the keys: only a later one that moves them needs it. */
  readonly byKey: ReadonlyMap<string, Entry> | undefined;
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

export function sameNativeData(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every(
    (key) =>
      Object.hasOwn(right, key) && sameNativeData(Reflect.get(left, key), Reflect.get(right, key)),
  );
}

// Null when an entry lacks a key or two share one: the set is then sent in full for native to judge.
function diff<Entry extends object>(
  previous: Retained<Entry>,
  next: readonly Entry[],
  keyOf: (entry: Entry) => unknown,
): Diff<Entry> | null {
  if (next === previous.list) {
    return { changed: [], removed: [], retained: previous };
  }
  const same = sameEntries(previous, next, keyOf);
  if (same !== null) return same;
  const before = previous.byKey ?? retain(previous.list, keyOf)?.byKey;
  if (before === undefined) return null;
  const byKey = new Map<string, Entry>();
  const changed: Entry[] = [];
  for (const entry of next) {
    const key = keyOf(entry);
    if (typeof key !== "string" || byKey.has(key)) return null;
    byKey.set(key, entry);
    const old = before.get(key);
    if (old !== entry && !sameNativeData(old, entry)) changed.push(entry);
  }
  const removed: string[] = [];
  for (const key of before.keys()) if (!byKey.has(key)) removed.push(key);
  return { changed, removed, retained: { list: next, byKey } };
}

/** The difference when `next` holds the keys of `previous` in the same order. */
function sameEntries<Entry extends object>(
  previous: Retained<Entry>,
  next: readonly Entry[],
  keyOf: (entry: Entry) => unknown,
): Diff<Entry> | null {
  if (next.length !== previous.list.length) return null;
  const changed: Entry[] = [];
  for (let index = 0; index < next.length; index += 1) {
    const old = previous.list[index];
    const entry = next[index];
    if (old === entry) continue;
    if (old === undefined || entry === undefined || keyOf(old) !== keyOf(entry)) return null;
    if (!sameNativeData(old, entry)) changed.push(entry);
  }
  if (changed.length === 0) return { changed, removed: [], retained: previous };
  return { changed, removed: [], retained: { list: next, byKey: undefined } };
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
 * Sends each context as changes since the last admitted one. Any doubt (failed or bypassed call,
 * new generation, recovery frame) sends the sets in full.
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
