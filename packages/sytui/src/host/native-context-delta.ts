import type { NativeCommitContext, NativeStyleStateEvidence } from "./native-context.ts";
import type { NativeTargetBinding } from "./native-public-types.ts";
import { incrementalIndex } from "../runtime/incremental-index.ts";
import { listEdit } from "../runtime/list-edit.ts";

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

interface Admitted {
  readonly sessionGeneration: string;
  readonly serial: number;
  readonly targets: readonly NativeTargetBinding[];
  readonly styles: readonly NativeStyleStateEvidence[];
}

interface Diff<Entry> {
  readonly changed: Entry[];
  readonly removed: string[];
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

/** One of the two sets: how its entries are named, and the index that finds a name given twice. */
interface KeyedSet<Entry> {
  readonly keyOf: (entry: Entry) => unknown;
  readonly index: (list: readonly Entry[]) => { readonly size: number };
}

const keyedSet = <Entry extends object>(keyOf: (entry: Entry) => unknown): KeyedSet<Entry> => ({
  keyOf,
  index: incrementalIndex(keyOf, keyOf, true),
});

const TARGETS = keyedSet((binding: NativeTargetBinding) => binding.publicNode);
const STYLES = keyedSet((state: NativeStyleStateEvidence) => state.node);

/** Whether each of `entries` of `list` has a key, and no two entries of it share one. */
function isKeyed<Entry>(
  list: readonly Entry[],
  { keyOf, index }: KeyedSet<Entry>,
  entries: readonly Entry[] = list,
): boolean {
  return (
    entries.every((entry) => typeof keyOf(entry) === "string") && index(list).size === list.length
  );
}

// Null when an entry lacks a key or two share one: the set is then sent in full for native to judge.
function diff<Entry extends object>(
  previous: readonly Entry[],
  next: readonly Entry[],
  set: KeyedSet<Entry>,
): Diff<Entry> | null {
  if (next === previous) return { changed: [], removed: [] };
  const edit = listEdit(next, previous);
  const gone = edit?.gone.flatMap((position) => previous[position] ?? []) ?? previous;
  const fresh = edit?.fresh.flatMap((position) => next[position] ?? []) ?? next;
  if (!isKeyed(next, set, fresh)) return null;
  const before = new Map(gone.map((entry) => [String(set.keyOf(entry)), entry]));
  const changed: Entry[] = [];
  for (const entry of fresh) {
    const key = String(set.keyOf(entry));
    const old = before.get(key);
    before.delete(key);
    if (old === undefined || !sameNativeData(old, entry)) changed.push(entry);
  }
  return { changed, removed: [...before.keys()] };
}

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
    const changedTargets = previous === null ? null : diff(previous.targets, targets, TARGETS);
    const changedStyles = previous === null ? null : diff(previous.styles, styles, STYLES);
    if (previous === null || changedTargets === null || changedStyles === null) {
      this.#planned =
        isKeyed(targets, TARGETS) && isKeyed(styles, STYLES)
          ? { sessionGeneration: context.sessionGeneration, serial, targets, styles }
          : null;
      return {
        targetBindings: context.targetBindings,
        styleStates: context.styleStates,
        delta: { serial: String(serial) },
      };
    }
    this.#planned = {
      sessionGeneration: context.sessionGeneration,
      serial,
      targets,
      styles,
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
